/**
 * Agent HTTP routes.
 *
 * Thin: validate the body, resolve the conversation, call the turn service.
 * The web panel and the channels both go through `runTurn`, so there is one
 * place where a turn happens.
 *
 * A turn runs in the background: the route stores the user message, marks the
 * thread `running`, hands the work to the Worker's `waitUntil`, and answers at
 * once. The client polls the thread and renders the reply when it lands, so a
 * turn finishes even if the tab is closed or the user switches away.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { transcribeAudio, readTextFile, UnsupportedFileError } from '@monarch/engine';
import { db } from '../db.js';
import type { AppEnv } from '../middleware.js';
import { liveStore, type AgentStore } from './store.js';
import { turnDeps } from './deps.js';
import { runTurn, confirmAction } from './service.js';

export const agentRoutes = new Hono<AppEnv>();

/** Run `work` in the background when the runtime allows it, else inline. */
function runInBackground(c: { executionCtx?: unknown }, work: Promise<unknown>): void {
  let ctx: { waitUntil?: (p: Promise<unknown>) => void } | null = null;
  try {
    ctx = (c.executionCtx as { waitUntil?: (p: Promise<unknown>) => void } | undefined) ?? null;
  } catch {
    ctx = null;
  }
  const settled = work.catch((error) => {
    console.warn('agent:turn_failed', error instanceof Error ? error.message : error);
  });
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(settled);
  else void settled;
}

/** Create a fresh conversation — the console's "new chat". */
agentRoutes.post('/conversations', async (c) => {
  const store = liveStore(c.env, c.get('orgId'));
  const conversation = await store.createConversation(c.get('orgId'), c.get('userId'));
  return c.json({ conversation }, 201);
});

agentRoutes.get('/conversations', async (c) => {
  const store = liveStore(c.env, c.get('orgId'));
  const conversations = await store.listConversations(c.get('orgId'), c.get('userId'), 100);
  return c.json({ conversations });
});

agentRoutes.get('/conversations/:id', async (c) => {
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
  const id = c.req.param('id');
  const conv = await sql`
    select id, title, status, turn_state, turn_error, last_message_at
    from agent_conversations where id = ${id} and org_id = ${orgId} limit 1`;
  if (!conv[0]) return c.json({ error: 'not_found' }, 404);
  const messages = await sql`
    select id, role, content, tool_calls, tool_name, pending_action_id, created_at
    from agent_messages where conversation_id = ${id} order by created_at limit 200`;
  const pending = await sql`
    select id, tool, args, summary, document_id, findings, status, created_at
    from agent_pending_actions where conversation_id = ${id} and status = 'pending' limit 1`;
  return c.json({ conversation: conv[0], messages, pendingAction: pending[0] ?? null });
});

agentRoutes.patch('/conversations/:id', async (c) => {
  const body = z.object({ title: z.string().min(1).max(80) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const store = liveStore(c.env, c.get('orgId'));
  const conversation = await store.renameConversation(c.get('orgId'), c.req.param('id'), body.data.title.trim());
  if (!conversation) return c.json({ error: 'not_found' }, 404);
  return c.json({ conversation });
});

agentRoutes.delete('/conversations/:id', async (c) => {
  const store = liveStore(c.env, c.get('orgId'));
  const ok = await store.archiveConversation(c.get('orgId'), c.req.param('id'));
  return c.json({ ok }, ok ? 200 : 404);
});

agentRoutes.post('/conversations/:id/messages', async (c) => {
  const body = z.object({ message: z.string().min(1) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const orgId = c.get('orgId');
  const conversationId = c.req.param('id');
  const store = liveStore(c.env, orgId);

  const conv = await store.getConversation(orgId, conversationId);
  if (!conv) return c.json({ error: 'not_found' }, 404);
  if (conv.status === 'archived') return c.json({ error: 'archived' }, 409);

  await store.titleFromFirstMessage(conversationId, body.data.message);
  await store.beginTurn(conversationId);

  const deps = turnDeps(c.env, orgId);
  const work = runTurn(c.env, orgId, c.get('userId'), conversationId, body.data.message, deps)
    .then((out) => store.endTurn(conversationId, out.status === 'error' ? out.reply : null))
    .catch((error) => store.endTurn(conversationId, error instanceof Error ? error.message : 'turn failed'));
  runInBackground(c, work);

  // 202: the turn is accepted and running; the client polls for the reply.
  return c.json({ status: 'running', conversationId }, 202);
});

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Cap the text a single attachment can add to a turn, to bound the prompt. */
const MAX_FILE_CHARS = 40_000;

/**
 * Attach a requirements file to a thread. The file is decoded to text in code
 * and submitted as an ordinary user message, so it travels the same turn path as
 * a typed brief — no second pipeline, and the extractor still sees plain text.
 */
agentRoutes.post('/conversations/:id/attachments', async (c) => {
  const orgId = c.get('orgId');
  const conversationId = c.req.param('id');
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'invalid_input' }, 400);
  const file = form.get('file') as File | null;
  if (!file || typeof file.arrayBuffer !== 'function' || file.size === 0) {
    return c.json({ error: 'file_required' }, 400);
  }
  if (file.size > MAX_FILE_BYTES) return c.json({ error: 'file_too_large' }, 413);

  let text: string;
  try {
    text = readTextFile(file.name || 'requirements.txt', file.type || '', new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    const code = error instanceof UnsupportedFileError ? 'unsupported_file' : 'read_failed';
    return c.json({ error: code }, 415);
  }
  if (!text.trim()) return c.json({ error: 'empty_file' }, 400);

  const store = liveStore(c.env, orgId);
  const conv = await store.getConversation(orgId, conversationId);
  if (!conv) return c.json({ error: 'not_found' }, 404);
  if (conv.status === 'archived') return c.json({ error: 'archived' }, 409);

  // Name the thread after the file when it is still unnamed, so the session list
  // reads sensibly before the agent has replied.
  await store.titleFromFirstMessage(conversationId, `📎 ${file.name}`);
  await store.beginTurn(conversationId);
  const deps = turnDeps(c.env, orgId);
  const message = `محتوى ملف المتطلبات "${file.name}":\n\n${text.slice(0, MAX_FILE_CHARS)}`;
  const work = runTurn(c.env, orgId, c.get('userId'), conversationId, message, deps)
    .then((out) => store.endTurn(conversationId, out.status === 'error' ? out.reply : null))
    .catch((error) => store.endTurn(conversationId, error instanceof Error ? error.message : 'turn failed'));
  runInBackground(c, work);

  return c.json({ status: 'running', conversationId }, 202);
});

/** Turn a voice note into text so it can travel the ordinary message path. */
agentRoutes.post('/transcribe', async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'invalid_input' }, 400);
  const clip = form.get('audio') as File | null;
  if (!clip || typeof clip.arrayBuffer !== 'function' || clip.size === 0) return c.json({ error: 'audio_required' }, 400);
  if (clip.size > MAX_AUDIO_BYTES) return c.json({ error: 'audio_too_large' }, 413);
  try {
    const text = await transcribeAudio(
      { data: new Uint8Array(await clip.arrayBuffer()), mimeType: clip.type || 'audio/webm' },
      { geminiApiKey: c.env.GEMINI_API_KEY, groqApiKey: c.env.GROQ_API_KEY },
    );
    return c.json({ text });
  } catch (error) {
    console.warn('agent:transcribe_failed', error instanceof Error ? error.message : error);
    return c.json({ error: 'transcribe_failed' }, 502);
  }
});

agentRoutes.post('/conversations/:id/confirm', async (c) => {
  const body = z
    .object({ decision: z.enum(['approve', 'reject']) })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input' }, 400);
  const orgId = c.get('orgId');
  const conversationId = c.req.param('id');
  const store = liveStore(c.env, orgId);
  await store.beginTurn(conversationId);
  const deps = turnDeps(c.env, orgId);
  const work = confirmAction(c.env, orgId, c.get('userId'), conversationId, body.data.decision, deps)
    .then((out) => store.endTurn(conversationId, out.status === 'error' ? out.reply : null))
    .catch((error) => store.endTurn(conversationId, error instanceof Error ? error.message : 'confirm failed'));
  runInBackground(c, work);
  return c.json({ status: 'running', conversationId }, 202);
});

/** Exported for tests that want the store shape without the HTTP layer. */
export type { AgentStore };
