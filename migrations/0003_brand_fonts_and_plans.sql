-- Monarch M3: brand kits from websites, font choices, invoice kind, plan usage.

-- Documents now include invoices, and slide decks carry an outline.
alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check
  check (kind in ('quote','invoice','slides','sheet'));

-- Brand kit fields needed by the design-system fetch and font pickers.
alter table brands add column if not exists website       text;
alter table brands add column if not exists logo_url      text;
alter table brands add column if not exists logo_dark_url text;
alter table brands add column if not exists email         text;
alter table brands add column if not exists phone         text;
alter table brands add column if not exists address       text;
alter table brands add column if not exists tax_id        text;
alter table brands add column if not exists ink_color     text not null default '#111827';
alter table brands add column if not exists surface_color text not null default '#F8FAFC';
alter table brands add column if not exists arabic_font   text not null default 'ibm-plex-arabic';
alter table brands add column if not exists latin_font    text not null default 'inter';
alter table brands add column if not exists source        text not null default 'manual'
  check (source in ('manual','website'));
alter table brands add column if not exists fetched_at    timestamptz;

-- Files are keyed by a storage key, which may point at R2 or the DB blob table.
alter table document_files alter column r2_key drop not null;
alter table document_files add column if not exists storage_kind text not null default 'postgres'
  check (storage_kind in ('r2','postgres'));

-- One default brand per org, enforced rather than assumed.
create unique index if not exists brands_one_default_idx
  on brands(org_id) where is_default;

-- Channels: WhatsApp and webhook configuration, plus MCP endpoints.
alter table channels add column if not exists label text;
alter table channels add column if not exists last_used_at timestamptz;

-- Idempotency for channel deliveries so a retry does not double-send.
create table if not exists channel_deliveries (
  id           uuid primary key default gen_random_uuid(),
  channel_id   uuid not null references channels(id) on delete cascade,
  document_id  uuid references documents(id) on delete set null,
  dedupe_key   text not null,
  status       text not null default 'pending' check (status in ('pending','sent','failed')),
  detail       text,
  created_at   timestamptz not null default now(),
  unique (channel_id, dedupe_key)
);

-- Plan enforcement reads the org's current period usage.
alter table usage_counters add column if not exists renders_count integer not null default 0;

create index if not exists documents_kind_idx on documents(org_id, kind, created_at desc);
