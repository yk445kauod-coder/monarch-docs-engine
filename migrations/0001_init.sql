-- Monarch M1 schema.
-- Every tenant-scoped table carries org_id and is filtered by it in the API.

create extension if not exists "pgcrypto";

create table if not exists orgs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  plan        text not null default 'free' check (plan in ('free','pro','agency')),
  created_at  timestamptz not null default now()
);

create table if not exists users (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete cascade,
  email          text not null,
  password_hash  text not null,
  role           text not null default 'owner' check (role in ('owner','member')),
  created_at     timestamptz not null default now(),
  unique (email)
);
create index if not exists users_org_idx on users(org_id);

create table if not exists sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index if not exists sessions_user_idx on sessions(user_id);

create table if not exists brands (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete cascade,
  name           text not null,
  logo_key       text,
  colors         jsonb not null default '{"primary":"#0B1B3A","accent":"#F59E0B"}'::jsonb,
  font           text not null default 'Reem Kufi',
  template_id    text not null default 'professional',
  is_default     boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists brands_org_idx on brands(org_id);

create table if not exists price_lists (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  name        text not null,
  currency    text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists price_lists_org_idx on price_lists(org_id);

create table if not exists price_items (
  id             uuid primary key default gen_random_uuid(),
  price_list_id  uuid not null references price_lists(id) on delete cascade,
  description    text not null,
  uom            text not null,
  unit_price     numeric(14,2) not null,
  sku            text
);
create index if not exists price_items_list_idx on price_items(price_list_id);

create table if not exists clients (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  name        text not null,
  address     text,
  email       text,
  phone       text,
  tax_id      text,
  created_at  timestamptz not null default now()
);
create index if not exists clients_org_idx on clients(org_id);

create table if not exists documents (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  kind        text not null check (kind in ('quote','slides','sheet')),
  serial      text,
  client_id   uuid references clients(id) on delete set null,
  status      text not null default 'review' check (status in ('blocked','review','ok','sent')),
  spec        jsonb not null,
  computed    jsonb not null,
  audit       jsonb not null,
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists documents_org_idx on documents(org_id, created_at desc);
create index if not exists documents_client_idx on documents(client_id);

create table if not exists document_files (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references documents(id) on delete cascade,
  r2_key       text not null,
  format       text not null check (format in ('docx','pdf','pptx','xlsx')),
  bytes        bigint not null default 0,
  created_at   timestamptz not null default now()
);
create index if not exists document_files_doc_idx on document_files(document_id);

create table if not exists channels (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  type         text not null check (type in ('webhook','whatsapp','mcp')),
  config       jsonb not null default '{}'::jsonb,
  secret_hash  text,
  enabled      boolean not null default true,
  created_at   timestamptz not null default now()
);
create index if not exists channels_org_idx on channels(org_id);

create table if not exists usage_counters (
  org_id              uuid not null references orgs(id) on delete cascade,
  period              text not null,
  documents_created   integer not null default 0,
  llm_tokens          bigint not null default 0,
  primary key (org_id, period)
);
