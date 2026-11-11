/**
 * The channel door: a messaging thread is a conversation.
 *
 * A WhatsApp/Telegram thread maps to one `agent_conversations` row keyed by
 * `(org_id, channel, channel_ref)`, and each inbound message is an ordinary
 * turn through `runTurn`. Two things differ from the web door:
 *
 * 1. There is no logged-in user, so the turn runs as `null`. The approval is
 *    still explicit — see the confirmation-reply interception below.
 * 2. A gated action is approved by *replying*, not by a button. When a
 *    confirmation is pending, a reply of "نعم"/"تمام"/"ok"/"yes" approves it
 *    and "لا"/"cancel"/"no" rejects it; anything else is treated as new input.
 *
 * The outbound sender is a separate concern (it needs Meta/Telegram
 * credentials), so this module stays transport-free: it returns the reply text
 * and leaves delivery to the caller.
 */
import type { Env } from '../db.js';
import type { TurnResponse, TurnDeps } from './service.js';
import { runTurn, confirmAction } from './service.js';
import type { AgentStore } from './store.js';
import { turnDeps } from './deps.js';

export type ChannelDecision = 'approve' | 'reject';

/** Words that approve or reject a pending action when typed into a chat. */
const APPROVE_WORDS = new Set([
  'نعم', 'تمام', 'موافق', 'اوافق', 'أوافق', 'موافقة', 'موافق.', 'اوك', 'أوك', 'اوكي', 'أوكي',
  'ok', 'okay', 'yes', 'y', 'sure', 'confirm', 'approve', 'go', 'done', '1',
]);
const REJECT_WORDS = new Set([
  'لا', 'الغاء', 'إلغاء', 'الغي', 'ألغي', 'كنسل', 'مش موافق', 'مرفوض',
  'no', 'n', 'cancel', 'reject', 'stop', '2',
]);

/** Strip trailing punctuation and diacritics so "تمام." and "تمام؟" both read. */
function normalizeWord(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/[.!?؟،,؛;:]+$/g, '')
    .trim();
}

/**
 * Read a bare confirmation out of a chat reply.
 *
 * Only a short message is considered: "نعم" is a decision, but a sentence that
 * merely contains "نعم" is new input, not an approval of a pending action.
 */
export function parseDecision(text: string): ChannelDecision | null {
  const word = normalizeWord(text);
  if (!word || word.length > 20) return null;
  if (APPROVE_WORDS.has(word)) return 'approve';
  if (REJECT_WORDS.has(word)) return 'reject';
  return null;
}

/**
 * Render a turn outcome as chat text.
 *
 * A pending action appends the confirmation prompt, because on a channel the
 * card is a message: the owner has to be told how to approve. A pending
 * question lists its options with their numbers.
 */
export function formatReply(out: TurnResponse): string {
  const parts: string[] = [];
  if (out.reply?.trim()) parts.push(out.reply.trim());

  if (out.pendingAction) {
    parts.push(`للتنفيذ، رد بـ "نعم". للإلغاء، رد بـ "لا".\n${out.pendingAction.summary}`);
  } else if (out.question) {
    parts.push(out.question.question);
    out.question.options.forEach((opt, i) => parts.push(`${i + 1}. ${opt.label}`));
  }
  return parts.join('\n\n');
}

export interface ChannelTurnInput {
  orgId: string;
  channel: 'whatsapp' | 'telegram';
  /** External thread id: phone number (WhatsApp) or chat id (Telegram). */
  channelRef: string;
  message: string;
}

/**
 * Run one inbound channel message and return the reply text.
 *
 * The store is passed in so the caller can build it once (and so tests can use
 * an in-memory one); everything else comes from the shared turn deps. `deps` is
 * injectable for the same reason the web routes build it once — one turn shape.
 */
export async function handleChannelTurn(
  env: Env,
  store: AgentStore,
  input: ChannelTurnInput,
  deps: TurnDeps = turnDeps(env, input.orgId),
): Promise<string> {
  const { orgId, channel, channelRef, message } = input;
  const conversation = await store.getOrCreateConversation(orgId, null, channel, channelRef);

  // A pending action turns a bare "نعم"/"لا" into an approval or a rejection
  // rather than new input. This is what makes confirmation work on a channel.
  const decision = parseDecision(message);
  if (decision) {
    const pending = await store.getOpenPending(conversation.id);
    if (pending) {
      const out = await confirmAction(env, orgId, null, conversation.id, decision, deps);
      return formatReply(out);
    }
  }

  const out = await runTurn(env, orgId, null, conversation.id, message, deps);
  return formatReply(out);
}
