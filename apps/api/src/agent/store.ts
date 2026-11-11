/**
 * Agent persistence.
 *
 * Everything the turn service needs to read and write, behind one interface so
 * the service can be tested without Postgres. `liveStore` is the Neon-backed
 * implementation; every query filters by `org_id`.
 */
import type { AgentMessage } from '@monarch/schema';
import { db, type Env } from '../db.js';
import type { PendingActionRow } from './service.js';

export interface ConversationRow {
  id: string;
  org_id: string;
  created_by: string | null;
  channel: 'web' | 'whatsapp' | 'telegram';
  channel_ref: string | null;
  title: string | null;
  status: string;
  last_message_at?: string;
  archived_at?: string | null;
  created_at?: string;
}

export interface AgentStore {
  /** Find the caller's active web conversation, or create it. */
  getOrCreateConversation(orgId: string, userId: string | null, channel?: string, channelRef?: string | null): Promise<ConversationRow>;
  /** Always create a fresh conversation — the console's "new chat". */
  createConversation(orgId: string, userId: string | null, title?: string | null): Promise<ConversationRow>;
  /** A user's live web threads, newest activity first. */
  listConversations(orgId: string, userId: string | null, limit: number): Promise<ConversationRow[]>;
  /** One conversation, scoped to the org, or null. */
  getConversation(orgId: string, conversationId: string): Promise<ConversationRow | null>;
  /** Rename a thread. Returns the updated row, or null when it is not the caller's. */
  renameConversation(orgId: string, conversationId: string, title: string): Promise<ConversationRow | null>;
  /** Soft-delete: hide from the list without losing the transcript. */
  archiveConversation(orgId: string, conversationId: string): Promise<boolean>;
  /** Set the title from the first user message, only while it is still unset. */
  titleFromFirstMessage(conversationId: string, message: string): Promise<void>;
  /** Mark a turn as running so the client can poll while it completes. */
  beginTurn(conversationId: string): Promise<void>;
  /** Clear the running flag after a turn finishes (ok or error). */
  endTurn(conversationId: string, error?: string | null): Promise<void>;
  loadMessages(conversationId: string, limit: number): Promise<AgentMessage[]>;
  appendMessage(conversationId: string, message: AgentMessage & { pendingActionId?: string | null }): Promise<void>;
  getOpenPending(conversationId: string): Promise<PendingActionRow | null>;
  /** The most recently decided action, so a repeat confirm can return its outcome. */
  getLastDecided(conversationId: string): Promise<PendingActionRow | null>;
  insertPending(pending: PendingActionRow): Promise<PendingActionRow>;
  /**
   * Claim an open action for execution: a conditional `pending → approved`
   * transition. Null means it was already claimed or decided, so the caller
   * must not execute. This is what makes confirmation idempotent.
   */
  claimPending(id: string, userId: string | null): Promise<PendingActionRow | null>;
  /** Record the final status/result of a claimed action (approved or rejected). */
  finishPending(id: string, status: 'approved' | 'rejected', result: unknown): Promise<void>;
  /** Short lease so two overlapping turns cannot interleave. False when busy. */
  acquireLock(conversationId: string, seconds: number): Promise<boolean>;
  releaseLock(conversationId: string): Promise<void>;
}

const toMessage = (row: Record<string, any>): AgentMessage => ({
  role: row.role,
  content: row.content ?? '',
  ...(row.tool_calls ? { toolCalls: row.tool_calls } : {}),
  ...(row.tool_call_id ? { toolCallId: row.tool_call_id } : {}),
  ...(row.tool_name ? { toolName: row.tool_name } : {}),
});

export function liveStore(env: Env, orgId: string): AgentStore {
  const sql = db(env, orgId);
  return {
    async getOrCreateConversation(orgId, userId, channel = 'web', channelRef = null) {
      if (channel === 'web') {
        // Several web threads per user are allowed now, so "the" web conversation
        // is the most recently active one. Callers that want a brand-new thread
        // call `createConversation` instead.
        const existing = await sql`
          select id, org_id, created_by, channel, channel_ref, title, status
          from agent_conversations
          where org_id = ${orgId} and channel = 'web' and created_by = ${userId}
            and status = 'active' and archived_at is null
          order by last_message_at desc limit 1`;
        if (existing[0]) return existing[0] as unknown as ConversationRow;
        const [created] = await sql`
          insert into agent_conversations (org_id, created_by, channel)
          values (${orgId}, ${userId}, 'web')
          returning id, org_id, created_by, channel, channel_ref, title, status`;
        return created as unknown as ConversationRow;
      }
      const existing = await sql`
        select id, org_id, created_by, channel, channel_ref, title, status
        from agent_conversations
        where org_id = ${orgId} and channel = ${channel} and channel_ref = ${channelRef} and status = 'active'
        limit 1`;
      if (existing[0]) return existing[0] as unknown as ConversationRow;
      const [created] = await sql`
        insert into agent_conversations (org_id, channel, channel_ref)
        values (${orgId}, ${channel}, ${channelRef})
        returning id, org_id, created_by, channel, channel_ref, title, status`;
      return created as unknown as ConversationRow;
    },

    async createConversation(orgId, userId, title = null) {
      const [created] = await sql`
        insert into agent_conversations (org_id, created_by, channel, title)
        values (${orgId}, ${userId}, 'web', ${title})
        returning id, org_id, created_by, channel, channel_ref, title, status, last_message_at, created_at`;
      return created as unknown as ConversationRow;
    },

    async listConversations(orgId, userId, limit) {
      const rows = await sql`
        select id, title, status, last_message_at, created_at
        from agent_conversations
        where org_id = ${orgId} and channel = 'web' and created_by = ${userId} and archived_at is null
        order by last_message_at desc limit ${limit}`;
      return rows as unknown as ConversationRow[];
    },

    async getConversation(orgId, conversationId) {
      const rows = await sql`
        select id, org_id, created_by, channel, channel_ref, title, status, last_message_at, archived_at, created_at
        from agent_conversations
        where id = ${conversationId} and org_id = ${orgId} limit 1`;
      return (rows[0] as unknown as ConversationRow) ?? null;
    },

    async renameConversation(orgId, conversationId, title) {
      const rows = await sql`
        update agent_conversations set title = ${title}
        where id = ${conversationId} and org_id = ${orgId}
        returning id, org_id, created_by, channel, channel_ref, title, status, last_message_at, created_at`;
      return (rows[0] as unknown as ConversationRow) ?? null;
    },

    async archiveConversation(orgId, conversationId) {
      const rows = await sql`
        update agent_conversations set archived_at = now(), status = 'archived'
        where id = ${conversationId} and org_id = ${orgId} and archived_at is null
        returning id`;
      return Boolean(rows[0]);
    },

    async titleFromFirstMessage(conversationId, message) {
      // Only the first message titles a thread; `title is null` makes it a
      // one-shot write, so a later message never overwrites a chosen name.
      const title = message.replace(/\s+/g, ' ').trim().slice(0, 60);
      await sql`
        update agent_conversations set title = ${title}
        where id = ${conversationId} and title is null`;
    },

    async beginTurn(conversationId) {
      await sql`
        update agent_conversations
        set turn_state = 'running', turn_error = null, turn_started_at = now()
        where id = ${conversationId}`;
    },

    async endTurn(conversationId, error = null) {
      await sql`
        update agent_conversations
        set turn_state = ${error ? 'failed' : 'idle'}, turn_error = ${error}, turn_started_at = null
        where id = ${conversationId}`;
    },

    async loadMessages(conversationId, limit) {
      const rows = await sql`
        select role, content, tool_calls, tool_call_id, tool_name
        from agent_messages where conversation_id = ${conversationId}
        order by created_at desc limit ${limit}`;
      const messages = rows.reverse().map(toMessage);
      // The window can open mid-exchange, on a tool result whose call is older
      // than the window. Providers reject a transcript that does not begin on a
      // user turn, so drop the leading fragment and start at the first user turn.
      const start = messages.findIndex((m) => m.role === 'user');
      return start > 0 ? messages.slice(start) : messages;
    },

    async appendMessage(conversationId, message) {
      await sql`
        insert into agent_messages (conversation_id, role, content, tool_calls, tool_call_id, tool_name, pending_action_id)
        values (${conversationId}, ${message.role}, ${message.content ?? ''},
                ${message.toolCalls ? JSON.stringify(message.toolCalls) : null}::jsonb,
                ${message.toolCallId ?? null}, ${message.toolName ?? null}, ${message.pendingActionId ?? null})`;
      // The session list orders by recency, so a new message moves the thread to
      // the top. One extra statement, in the same request as the insert.
      await sql`update agent_conversations set last_message_at = now() where id = ${conversationId}`;
    },

    async getOpenPending(conversationId) {
      const rows = await sql`
        select id, conversation_id, org_id, tool, args, summary, document_id, tool_call_id, findings, status, result
        from agent_pending_actions
        where conversation_id = ${conversationId} and status = 'pending'
        order by created_at desc limit 1`;
      return (rows[0] as unknown as PendingActionRow) ?? null;
    },

    async getLastDecided(conversationId) {
      const rows = await sql`
        select id, conversation_id, org_id, tool, args, summary, document_id, tool_call_id, findings, status, result
        from agent_pending_actions
        where conversation_id = ${conversationId} and status in ('approved','rejected')
        order by decided_at desc nulls last, created_at desc limit 1`;
      return (rows[0] as unknown as PendingActionRow) ?? null;
    },

    async insertPending(pending) {
      const rows = await sql`
        insert into agent_pending_actions (conversation_id, org_id, tool, args, summary, document_id, tool_call_id, findings, status)
        values (${pending.conversation_id}, ${pending.org_id}, ${pending.tool},
                ${JSON.stringify(pending.args)}::jsonb, ${pending.summary}, ${pending.document_id ?? null},
                ${pending.tool_call_id ?? null},
                ${pending.findings ? JSON.stringify(pending.findings) : null}::jsonb, 'pending')
        returning id, conversation_id, org_id, tool, args, summary, document_id, tool_call_id, findings, status`;
      return rows[0] as unknown as PendingActionRow;
    },

    async claimPending(id, userId) {
      const rows = await sql`
        update agent_pending_actions
        set status = 'approved', decided_by = ${userId}, decided_at = now()
        where id = ${id} and status = 'pending'
        returning id, conversation_id, org_id, tool, args, summary, document_id, tool_call_id, findings, status`;
      return (rows[0] as unknown as PendingActionRow) ?? null;
    },

    async finishPending(id, status, result) {
      await sql`
        update agent_pending_actions set status = ${status}, result = ${JSON.stringify(result)}::jsonb
        where id = ${id}`;
    },

    async acquireLock(conversationId, seconds) {
      const rows = await sql`
        update agent_conversations
        set lock_until = now() + (${seconds} * interval '1 second')
        where id = ${conversationId} and (lock_until is null or lock_until < now())
        returning id`;
      return Boolean(rows[0]);
    },

    async releaseLock(conversationId) {
      await sql`update agent_conversations set lock_until = null where id = ${conversationId}`;
    },
  };
}
