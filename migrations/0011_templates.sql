-- 0011_templates.sql
--
-- Saved document templates.
--
-- A template is a stored deck plan (the same `DeckPlan` the design director
-- produces) plus the theme tokens, so a document can be re-rendered in a shape
-- the owner already approved. Templates may come from the AI, from a manual
-- edit in the design studio, or from an uploaded file the AI reverse-engineered.
--
-- Rows are tenant-scoped. The RLS policy is added only when the RLS
-- infrastructure from 0010 is present, so this migration is safe on a database
-- that has not adopted 0010 yet (application-level org filtering still applies).

create table if not exists templates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  name       text not null,
  kind       text not null default 'slides',
  -- The stored deck plan. Null means "use the brand defaults".
  plan       jsonb,
  -- Where it came from, so the UI can label it honestly.
  source     text not null default 'manual',
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists templates_org_idx on templates(org_id);

-- One default template per org.
create unique index if not exists templates_one_default_idx
  on templates(org_id) where is_default;

do $$
begin
  if exists (select 1 from pg_proc where proname = 'app_current_org')
     and exists (select 1 from pg_roles where rolname = 'monarch_app') then
    execute 'alter table templates enable row level security';
    execute 'alter table templates force row level security';
    execute 'drop policy if exists tenant_isolation on templates';
    execute 'create policy tenant_isolation on templates '
         || 'using (org_id = app_current_org()) with check (org_id = app_current_org())';
    execute 'grant select, insert, update, delete on templates to monarch_app';
  end if;
end $$;
