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
}

export interface AgentStore {
  /** Find the caller's active web conversation, or create it. */
  getOrCreateConversation(orgId: string, userId: string | null, channel?: string, channelRef?: string | null): Promise<ConversationRow>;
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
        const existing = await sql`
          select id, org_id, created_by, channel, channel_ref, title, status
          from agent_conversations
          where org_id = ${orgId} and channel = 'web' and created_by = ${userId} and status = 'active'
          limit 1`;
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
