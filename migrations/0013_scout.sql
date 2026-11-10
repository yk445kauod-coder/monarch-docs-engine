-- Scout: crawling a website into a structured model of the business.
--
-- Additive and idempotent, like every other migration here. Four new tables
-- carry the crawl; price_items and plans gain the columns the import and the
-- quota need. Raw HTML is never stored — only the cleaned text and its hash.

create table if not exists scout_jobs (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  seed_urls    jsonb not null default '[]'::jsonb,
  status       text not null default 'queued',
  budget       jsonb not null default '{}'::jsonb,
  pages_done   integer not null default 0,
  pages_ai     integer not null default 0,
  error        text,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create index if not exists scout_jobs_org_idx on scout_jobs(org_id);

create table if not exists site_pages (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  job_id      uuid not null references scout_jobs(id) on delete cascade,
  url         text not null,
  role        text not null default 'other',
  title       text,
  language    text,
  text        text,
  text_hash   text,
  fetched_at  timestamptz not null default now()
);
create index if not exists site_pages_job_idx on site_pages(job_id);
create index if not exists site_pages_org_idx on site_pages(org_id);

create table if not exists site_entities (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  job_id      uuid not null references scout_jobs(id) on delete cascade,
  type        text not null,
  name        text not null,
  attributes  jsonb not null default '{}'::jsonb,
  source_url  text not null,
  confidence  numeric(4,3) not null default 1
);
create index if not exists site_entities_job_idx on site_entities(job_id);

create table if not exists site_relations (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  job_id      uuid not null references scout_jobs(id) on delete cascade,
  from_entity text not null,
  to_entity   text not null,
  kind        text not null,
  source_url  text not null
);
create index if not exists site_relations_job_idx on site_relations(job_id);

-- Provenance for a price that came from a crawl rather than a human.
alter table price_items add column if not exists source_url text;
alter table price_items add column if not exists source_job_id uuid;

-- Crawl budget per plan. null = unlimited.
alter table plans add column if not exists scout_pages_per_month integer;

-- Crawled pages are counted in the same monthly counter as everything else.
alter table usage_counters add column if not exists scout_pages integer not null default 0;

update plans set scout_pages_per_month = 300  where id = 'free';
update plans set scout_pages_per_month = 5000 where id = 'pro';
update plans set scout_pages_per_month = null where id = 'agency';

-- Row-level security, matching 0010 but guarded so this file is safe on a
-- database that has not adopted 0010 yet (same pattern as 0011_templates.sql).
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_proc where proname = 'app_current_org')
     or not exists (select 1 from pg_roles where rolname = 'monarch_app') then
    return;
  end if;
  foreach t in array array['scout_jobs','site_pages','site_entities','site_relations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format(
      'create policy tenant_isolation on %I using (org_id = app_current_org()) with check (org_id = app_current_org())',
      t);
    execute format('grant select, insert, update, delete on %I to monarch_app', t);
  end loop;
end $$;
