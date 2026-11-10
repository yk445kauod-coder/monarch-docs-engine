-- 0010_row_level_security.sql
--
-- Defence in depth for tenant isolation.
--
-- Until now every query was filtered by `org_id` in application code only. A
-- single forgotten `where org_id = ...` (or a future route that trusts a body
-- field) would leak another tenant's rows. These policies make the database
-- itself refuse to return or write rows outside the caller's org.
--
-- How the org is communicated:
--   Every tenant statement runs as `monarch_app` (NOBYPASSRLS) inside a
--   transaction that first calls
--       set local role monarch_app;
--       select set_config('app.org_id', '<uuid>', true);
--   The policies read `current_setting('app.org_id')`. When the setting is
--   absent or empty the comparison is null, so *nothing* is visible — the
--   failure mode is "deny", never "leak".
--
-- Why a separate role is required: the owner role (`neondb_owner`) has
-- BYPASSRLS, and FORCE ROW LEVEL SECURITY does not override BYPASSRLS. Running
-- as the owner would silently ignore every policy below, so tenant queries
-- must drop to `monarch_app` first.

-- ---------------------------------------------------------------------------
-- The RLS-subject role
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'monarch_app') then
    create role monarch_app nobypassrls nologin;
  end if;
end $$;

-- The connecting role must be able to SET ROLE into it.
grant monarch_app to current_user;

grant usage on schema public to monarch_app;

-- Tenant tables: full DML, still constrained by the policies below.
grant select, insert, update, delete on all tables in schema public to monarch_app;
grant usage, select on all sequences in schema public to monarch_app;

-- Future tables created by later migrations inherit the same grants.
alter default privileges in schema public
  grant select, insert, update, delete on tables to monarch_app;
alter default privileges in schema public
  grant usage, select on sequences to monarch_app;

-- ---------------------------------------------------------------------------
-- Helper: the org the current statement is scoped to (null when unscoped)
-- ---------------------------------------------------------------------------
create or replace function app_current_org() returns uuid
language sql stable as $$
  select nullif(current_setting('app.org_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Tables carrying org_id directly
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  direct text[] := array[
    'orgs','users','brands','clients','documents','price_lists','channels',
    'notifications','device_tokens','payment_requests','support_threads',
    'usage_counters','redeem_redemptions','agent_conversations',
    'agent_pending_actions'
  ];
begin
  foreach t in array direct loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
  end loop;
end $$;

-- `orgs` keys on `id`; every other direct table keys on `org_id`.
drop policy if exists tenant_isolation on orgs;
create policy tenant_isolation on orgs
  using (id = app_current_org())
  with check (id = app_current_org());

do $$
declare
  t text;
  direct text[] := array[
    'users','brands','clients','documents','price_lists','channels',
    'notifications','device_tokens','payment_requests','support_threads',
    'usage_counters','redeem_redemptions','agent_conversations',
    'agent_pending_actions'
  ];
begin
  foreach t in array direct loop
    execute format(
      'create policy tenant_isolation on %I using (org_id = app_current_org()) with check (org_id = app_current_org())',
      t);
  end loop;
end $$;

-- `sessions` has no org_id; it belongs to the org that owns its user.
alter table sessions enable row level security;
alter table sessions force row level security;
drop policy if exists tenant_isolation on sessions;
create policy tenant_isolation on sessions
  using (exists (select 1 from users u where u.id = sessions.user_id and u.org_id = app_current_org()))
  with check (exists (select 1 from users u where u.id = sessions.user_id and u.org_id = app_current_org()));

-- ---------------------------------------------------------------------------
-- Child tables that reach the org through a parent
-- ---------------------------------------------------------------------------
alter table document_files enable row level security;
alter table document_files force row level security;
drop policy if exists tenant_isolation on document_files;
create policy tenant_isolation on document_files
  using (exists (select 1 from documents d where d.id = document_files.document_id and d.org_id = app_current_org()))
  with check (exists (select 1 from documents d where d.id = document_files.document_id and d.org_id = app_current_org()));

alter table price_items enable row level security;
alter table price_items force row level security;
drop policy if exists tenant_isolation on price_items;
create policy tenant_isolation on price_items
  using (exists (select 1 from price_lists p where p.id = price_items.price_list_id and p.org_id = app_current_org()))
  with check (exists (select 1 from price_lists p where p.id = price_items.price_list_id and p.org_id = app_current_org()));

alter table channel_deliveries enable row level security;
alter table channel_deliveries force row level security;
drop policy if exists tenant_isolation on channel_deliveries;
create policy tenant_isolation on channel_deliveries
  using (exists (select 1 from channels c where c.id = channel_deliveries.channel_id and c.org_id = app_current_org()))
  with check (exists (select 1 from channels c where c.id = channel_deliveries.channel_id and c.org_id = app_current_org()));

alter table agent_messages enable row level security;
alter table agent_messages force row level security;
drop policy if exists tenant_isolation on agent_messages;
create policy tenant_isolation on agent_messages
  using (exists (select 1 from agent_conversations v where v.id = agent_messages.conversation_id and v.org_id = app_current_org()))
  with check (exists (select 1 from agent_conversations v where v.id = agent_messages.conversation_id and v.org_id = app_current_org()));

alter table support_messages enable row level security;
alter table support_messages force row level security;
drop policy if exists tenant_isolation on support_messages;
create policy tenant_isolation on support_messages
  using (exists (select 1 from support_threads s where s.id = support_messages.thread_id and s.org_id = app_current_org()))
  with check (exists (select 1 from support_threads s where s.id = support_messages.thread_id and s.org_id = app_current_org()));

-- ---------------------------------------------------------------------------
-- document_blobs: no org_id column, but keys are namespaced `orgs/<id>/...`
-- ---------------------------------------------------------------------------
alter table document_blobs enable row level security;
alter table document_blobs force row level security;
drop policy if exists tenant_isolation on document_blobs;
create policy tenant_isolation on document_blobs
  using (key like 'orgs/' || app_current_org()::text || '/%')
  with check (key like 'orgs/' || app_current_org()::text || '/%');

-- ---------------------------------------------------------------------------
-- Deliberately left without RLS (platform-level, shared across tenants):
--   plans, platform_settings, redeem_codes
-- Access is governed by grants; only `adminDb` paths write them.
-- ---------------------------------------------------------------------------
