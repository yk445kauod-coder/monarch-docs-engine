-- Monarch M7: monetisation (InstaPay + redeem codes), notifications, and the
-- platform-owner (super admin) surface.
--
-- Payment model. There is no Stripe. Egyptian customers pay by InstaPay, which
-- is a push transfer to an Instant Payment Address (IPA): the product shows the
-- IPA and a unique reference, the customer pays from their bank app, then
-- submits proof. An operator (or the platform owner) approves it, and approval
-- is what activates the plan. Everyone else is not self-serve: the pricing page
-- tells them to contact the team, and the owner activates them with a redeem
-- code or a direct plan override.
--
-- Redeem codes exist so activation can happen out-of-band: the team issues a
-- code after receiving payment, and the customer redeems it in-app.

-- ---------------------------------------------------------------- plans (EGP)

-- Plans are priced in EGP (local currency) and USD (international reference).
alter table plans add column if not exists price_monthly_egp numeric(10,2) not null default 0;
alter table plans add column if not exists tagline text;

update plans set price_monthly_egp = 0,   tagline = 'للتجربة — 10 مستندات شهرياً' where id = 'free';
update plans set price_monthly_egp = 1500, tagline = 'للفرق الصغيرة — 300 مستند شهرياً' where id = 'pro';
update plans set price_monthly_egp = 5000, tagline = 'للوكالات — بلا حدود + Webhooks و MCP' where id = 'agency';

-- Subscription state lives on the org: which plan, until when, and how it was
-- activated. `free` never expires; a paid plan carries `plan_expires_at`.
alter table orgs add column if not exists plan_started_at   timestamptz;
alter table orgs add column if not exists plan_expires_at   timestamptz;
alter table orgs add column if not exists billing_country   text;          -- 'EG' or other
alter table orgs add column if not exists billing_currency  text not null default 'EGP';
alter table orgs add column if not exists contact_email     text;

-- Platform owners are the SaaS operators. A flag on the user, not a plan, so an
-- owner keeps access regardless of which org they belong to.
alter table users add column if not exists is_platform_admin boolean not null default false;

-- ------------------------------------------------------------- payment requests

-- One row per payment claim. `reference` is the short code the customer puts in
-- the InstaPay transfer note; `proof` is whatever they upload as evidence.
create table if not exists payment_requests (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete cascade,
  requested_by   uuid references users(id) on delete set null,
  plan_id        text not null references plans(id),
  method         text not null default 'instapay' check (method in ('instapay','manual','redeem')),
  reference      text not null unique,
  amount         numeric(10,2) not null,
  currency       text not null default 'EGP',
  status         text not null default 'pending'
    check (status in ('pending','approved','rejected','cancelled')),
  payer_name     text,
  payer_ipa      text,
  paid_at        timestamptz,
  proof_key      text,                -- storage key for the uploaded screenshot
  proof_note     text,
  reviewed_by    uuid references users(id) on delete set null,
  reviewed_at    timestamptz,
  review_note    text,
  created_at     timestamptz not null default now()
);
create index if not exists payment_requests_org_idx  on payment_requests(org_id, created_at desc);
create index if not exists payment_requests_status_idx on payment_requests(status, created_at desc);

-- ------------------------------------------------------------- redeem codes

-- A redeem code is a pre-paid activation the team hands out after payment. The
-- code itself is never stored: only a hash, so a leaked database read does not
-- hand out free plans. `code_hint` is the last few characters, for support.
create table if not exists redeem_codes (
  id             uuid primary key default gen_random_uuid(),
  code_hash      text not null unique,
  code_hint      text not null,
  plan_id        text not null references plans(id),
  duration_days  integer not null default 30,
  max_uses       integer not null default 1,
  used_count     integer not null default 0,
  note           text,
  created_by     uuid references users(id) on delete set null,
  expires_at     timestamptz,          -- the code itself expires
  disabled       boolean not null default false,
  created_at     timestamptz not null default now()
);

create table if not exists redeem_redemptions (
  id          uuid primary key default gen_random_uuid(),
  code_id     uuid not null references redeem_codes(id) on delete cascade,
  org_id      uuid not null references orgs(id) on delete cascade,
  redeemed_by uuid references users(id) on delete set null,
  plan_id     text not null references plans(id),
  expires_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists redeem_redemptions_org_idx on redeem_redemptions(org_id, created_at desc);

-- ------------------------------------------------------------- notifications

-- In-app notification feed. Every org-visible event lands here; push delivery is
-- best-effort on top and never the source of truth.
create table if not exists notifications (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  user_id    uuid references users(id) on delete cascade,   -- null = whole org
  kind       text not null,
  title      text not null,
  body       text,
  data       jsonb not null default '{}'::jsonb,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_org_idx on notifications(org_id, created_at desc);
create index if not exists notifications_unread_idx on notifications(org_id) where read_at is null;

-- Device registrations for push (FCM). A device is identified by its token; a
-- token can move between users, so re-registering reassigns it.
create table if not exists device_tokens (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  user_id    uuid references users(id) on delete cascade,
  token      text not null unique,
  platform   text not null default 'web' check (platform in ('web','android','ios','desktop')),
  label      text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists device_tokens_org_idx on device_tokens(org_id);

-- ------------------------------------------------------------- platform settings

-- Key/value store for platform-wide configuration the owner can change without
-- a deploy: the InstaPay IPA, the support email, whether signup is open, etc.
create table if not exists platform_settings (
  key        text primary key,
  value      jsonb not null,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into platform_settings (key, value) values
  ('instapay_ipa',      '"egytronic@instapay"'::jsonb),
  ('support_email',     '"egytronic.official@googlemail.com"'::jsonb),
  ('contact_whatsapp',  '"+201000000000"'::jsonb),
  ('foreign_note',      '"لغير المقيمين في مصر: تواصل مع الفريق لتفعيل خطة Plus"'::jsonb)
on conflict (key) do nothing;
