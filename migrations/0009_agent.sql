-- Monarch M9: the agent — conversations, messages, and pending actions.
--
-- The assistant is turn-based: one user message is one HTTP request, and the
-- loop runs inside it. Everything durable lives here, so a turn survives a
-- deploy and both front doors (web panel, messaging channels) share one store.
--
-- A gated action (send, delete) is not executed inside the loop. The loop
-- writes a pending action and ends the turn awaiting confirmation; the owner
-- approves on a later turn, from a button or a chat reply. At most one action
-- can be open per conversation, so the approval is always unambiguous.
--
-- Additive and idempotent, like every migration here.

create table if not exists agent_conversations (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs(id) on delete cascade,
  -- Null for a channel conversation: nobody is logged in behind a WhatsApp thread.
  created_by      uuid references users(id) on delete set null,
  channel         text not null default 'web' check (channel in ('web','whatsapp','telegram')),
  -- External thread id (phone number, chat id). Null for web.
  channel_ref     text,
  title           text,
  status          text not null default 'active' check (status in ('active','archived')),
  -- Turn lease. Workers + neon over HTTP have no session, so a session advisory
  -- lock is not available; a short lease on the row serialises turns instead.
  lock_until      timestamptz,
  last_message_at timestamptz not null default now(),
  created_at      timestamptz not null default now()
);
create index if not exists agent_conversations_org_idx
  on agent_conversations(org_id, last_message_at desc);
-- For a database that already ran an earlier draft of this migration.
alter table agent_conversations add column if not exists lock_until timestamptz;
-- A channel conversation is identified by its external thread.
create unique index if not exists agent_conversations_channel_key
  on agent_conversations(org_id, channel, channel_ref) where channel_ref is not null;
-- Web has no channel_ref, and NULLs are distinct in a unique index, so web
-- threads are deduped by a partial index on the owning user instead.
create unique index if not exists agent_conversations_web_key
  on agent_conversations(org_id, created_by) where channel = 'web' and status = 'active';

create table if not exists agent_messages (
  id                uuid primary key default gen_random_uuid(),
  conversation_id   uuid not null references agent_conversations(id) on delete cascade,
  role              text not null check (role in ('user','assistant','tool','system')),
  content           text not null default '',
  -- An assistant turn may emit several tool calls; the transcript replays to
  -- the provider exactly as it arrived, so calls are stored provider-shaped.
  tool_calls        jsonb,
  tool_call_id      text,
  tool_name         text,
  tool_result       jsonb,
  pending_action_id uuid,
  created_at        timestamptz not null default now()
);
create index if not exists agent_messages_conversation_idx
  on agent_messages(conversation_id, created_at);

create table if not exists agent_pending_actions (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references agent_conversations(id) on delete cascade,
  org_id          uuid not null references orgs(id) on delete cascade,
  tool            text not null,
  args            jsonb not null default '{}'::jsonb,
  summary         text not null,
  document_id     uuid references documents(id) on delete set null,
  findings        jsonb,
  status          text not null default 'pending' check (status in ('pending','approved','rejected','expired')),
  decided_by      uuid references users(id) on delete set null,
  decided_at      timestamptz,
  result          jsonb,
  created_at      timestamptz not null default now()
);
create index if not exists agent_pending_actions_org_idx
  on agent_pending_actions(org_id, status);
-- At most one open action per conversation: the card and the confirm route are
-- therefore always unambiguous, and a second gated proposal is refused.
create unique index if not exists agent_pending_actions_open_key
  on agent_pending_actions(conversation_id) where status = 'pending';

-- The channel door (rollout step 4) needs Telegram to be a valid channel type
-- and gated by plan; adding it now means wiring, not a schema change later.
alter table channels drop constraint if exists channels_type_check;
alter table channels add constraint channels_type_check
  check (type in ('webhook','whatsapp','mcp','telegram'));
alter table plans add column if not exists telegram_enabled boolean not null default false;
