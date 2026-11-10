-- Monarch M10: keep the send acknowledgement on the document itself.
--
-- A send can be allowed for two reasons: the audit was clean, or a human
-- acknowledged its warnings. That distinction is the audit trail — "what did we
-- wave through?" — so it must survive on the row, not only in a log.
--
-- Additive and idempotent, like every migration here.

alter table documents add column if not exists send_note text;

-- The provider's tool-call id for a gated proposal, so the closing turn can
-- answer that exact call. Without it an OpenAI-compatible provider rejects the
-- tool message for having no matching call id.
alter table agent_pending_actions add column if not exists tool_call_id text;
