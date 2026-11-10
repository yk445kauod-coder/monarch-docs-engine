/**
 * Agent HTTP routes.
 *
 * Thin: validate the body, resolve the conversation, call the turn service.
 * The web panel and (later) the channels both go through `runTurn`, so there
 * is one place where a turn happens.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { chainAgentProvider, defaultAgentProviders, transcribeAudio } from '@monarch/engine';
import { db, type Env } from '../db.js';
import type { AppEnv } from '../middleware.js';
import { agentServices } from './tools.js';
import { liveStore } from './store.js';
import { runTurn, confirmAction, type TurnDeps } from './service.js';

function deps(env: Env, orgId: string): TurnDeps {
  const providers = defaultAgentProviders(env);
  const provider = providers.length
    ? chainAgentProvider(providers, (name, error) => console.warn('agent:fallback', name, String(error)))
    : {
        name: 'none',
        async chat() {
          return { text: 'المساعد غير مهيّأ (لا يوجد مفتاح نموذج).', toolCalls: [] };
        },
      };
  return { provider, store: liveStore(env, orgId), services: agentServices(env, orgId) };
}

export const agentRoutes = new Hono<AppEnv>();

/** Create (or fetch) the caller's active web conversation. */
agentRoutes.post('/conversations', async (c) => {
  const store = liveStore(c.env, c.get('orgId'));
  const conversation = await store.getOrCreateConversation(c.get('orgId'), c.get('userId'), 'web');
  return c.json({ conversation }, 201);
});

agentRoutes.get('/conversations', async (c) => {
  const sql = db(c.env, c.get('orgId'));
  const rows = await sql`
    select id, title, status, last_message_at, created_at
    from agent_conversations
    where org_id = ${c.get('orgId')} and channel = 'web' and status = 'active'
    order by last_message_at desc limit 50`;
  return c.json({ conversations: rows });
});

agentRoutes.get('/conversations/:id', async (c) => {
  const orgId = c.get('orgId');
  const sql = db(c.env, orgId);
  const id = c.req.param('id');
  const conv = await sql`select id, title, status from agent_conversations where id = ${id} and org_id = ${orgId} limit 1`;
  if (!conv[0]) return c.json({ error: 'not_found' }, 404);
  const messages = await sql`
    select id, role, content, tool_calls, tool_name, pending_action_id, created_at
    from agent_messages where conversation_id = ${id} order by created_at limit 200`;
  const pending = await sql`
    select id, tool, args, summary, document_id, findings, status, created_at
    from agent_pending_actions where conversation_id = ${id} and status = 'pending' limit 1`;
  return c.json({ conversation: conv[0], messages, pendingAction: pending[0] ?? null });
});

agentRoutes.post('/conversations/:id/messages', async (c) => {
  const body = z.object({ message: z.string().min(1) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: 'invalid_input', details: body.error.issues }, 400);
  const out = await runTurn(c.env, c.get('orgId'), c.get('userId'), c.req.param('id'), body.data.message, deps(c.env, c.get('orgId')));
  return c.json(out, out.status === 'error' ? 409 : 200);
});

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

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
  const out = await confirmAction(c.env, c.get('orgId'), c.get('userId'), c.req.param('id'), body.data.decision, deps(c.env, c.get('orgId')));
  return c.json(out, out.status === 'error' ? 409 : 200);
});
