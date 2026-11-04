-- Monarch M2: storage, plan limits, and lifecycle columns.

-- Blob storage that works without R2 (used when the R2 binding is absent).
-- Keeps the product functional on accounts where R2 is not enabled.
create table if not exists document_blobs (
  key          text primary key,
  content_type text not null,
  bytes        bytea not null,
  created_at   timestamptz not null default now()
);

alter table brands        add column if not exists updated_at timestamptz not null default now();
alter table clients       add column if not exists updated_at timestamptz not null default now();
alter table price_lists   add column if not exists updated_at timestamptz not null default now();
alter table documents     add column if not exists updated_at timestamptz not null default now();
alter table documents     add column if not exists sent_at    timestamptz;

-- Plan limits live in the DB so pricing changes do not need a deploy.
create table if not exists plans (
  id                    text primary key,
  name                  text not null,
  price_monthly_usd     numeric(10,2) not null default 0,
  documents_per_month   integer,          -- null = unlimited
  seats                 integer,          -- null = unlimited
  whatsapp_enabled      boolean not null default false,
  webhooks_enabled      boolean not null default false,
  mcp_enabled           boolean not null default false,
  sort_order            integer not null default 0
);

insert into plans (id, name, price_monthly_usd, documents_per_month, seats, whatsapp_enabled, webhooks_enabled, mcp_enabled, sort_order)
values
  ('free',   'Free',   0,    10,   1,    false, false, false, 1),
  ('pro',    'Pro',    29,   300,  5,    true,  true,  false, 2),
  ('agency', 'Agency', 99,   null, null, true,  true,  true,  3)
on conflict (id) do update set
  name = excluded.name,
  price_monthly_usd = excluded.price_monthly_usd,
  documents_per_month = excluded.documents_per_month,
  seats = excluded.seats,
  whatsapp_enabled = excluded.whatsapp_enabled,
  webhooks_enabled = excluded.webhooks_enabled,
  mcp_enabled = excluded.mcp_enabled,
  sort_order = excluded.sort_order;

-- Documents the org has actually sent, for the audit history comparison.
create index if not exists documents_sent_idx on documents(org_id, sent_at desc) where sent_at is not null;
create index if not exists clients_org_name_idx on clients(org_id, name);
