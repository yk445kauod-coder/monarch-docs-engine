-- Monarch M15: many web conversations per user (sessions).
--
-- `0009` deliberately allowed exactly one active web conversation per user, so
-- the console had a single thread. The console is now a session list: a user
-- can hold several conversations and switch between them, so the single-thread
-- index has to go.
--
-- Two things replace it:
--   * `archived_at` — an explicit soft-delete for a conversation the user
--     closes, so the list stays short without losing the transcript.
--   * a plain (non-unique) index on the owner, so listing a user's threads is
--     cheap without forbidding a second one.
--
-- Additive and idempotent.

-- Drop the one-thread-per-user constraint. `drop index if exists` is safe to
-- re-run; the column stays (channel_ref is NULL for web threads).
drop index if exists agent_conversations_web_key;

alter table agent_conversations add column if not exists archived_at timestamptz;

-- Listing a user's web threads is the console's hot path.
create index if not exists agent_conversations_web_owner_idx
  on agent_conversations(org_id, created_by, last_message_at desc)
  where channel = 'web' and archived_at is null;

-- Background turns. A turn no longer holds the HTTP response open: the route
-- persists the user message, marks the thread `running`, hands the work to the
-- Worker's `waitUntil`, and answers immediately. The client polls the thread
-- and picks up the assistant reply whenever it lands — so a turn completes even
-- if the tab is closed. `turn_state` is that flag; `turn_error` carries the last
-- failure so the UI can explain a stalled turn instead of spinning forever.
alter table agent_conversations add column if not exists turn_state text not null default 'idle';
alter table agent_conversations drop constraint if exists agent_conversations_turn_state_check;
alter table agent_conversations add constraint agent_conversations_turn_state_check
  check (turn_state in ('idle','running','failed'));
alter table agent_conversations add column if not exists turn_error text;
alter table agent_conversations add column if not exists turn_started_at timestamptz;
