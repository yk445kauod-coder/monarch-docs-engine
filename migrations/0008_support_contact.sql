-- Monarch M8: contact channels — WhatsApp, email, and an in-platform inbox.
--
-- The InstaPay page already tells foreign customers to "contact the team". That
-- instruction is useless without the means to do it, so this adds three ways:
-- a wa.me deep link, a mailto, and a threaded inbox that lives inside the
-- product. The inbox is the only one that is two-way inside Monarch, so it is
-- the one the owner console answers.

create table if not exists support_threads (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  created_by  uuid references users(id) on delete set null,
  subject     text not null,
  topic       text not null default 'general'
    check (topic in ('general','billing','plan','technical','other')),
  status      text not null default 'open' check (status in ('open','closed')),
  last_message_at timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
create index if not exists support_threads_org_idx on support_threads(org_id, last_message_at desc);
create index if not exists support_threads_status_idx on support_threads(status, last_message_at desc);

create table if not exists support_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references support_threads(id) on delete cascade,
  author_id   uuid references users(id) on delete set null,
  author_kind text not null default 'customer' check (author_kind in ('customer','team')),
  body        text not null,
  created_at  timestamptz not null default now()
);
create index if not exists support_messages_thread_idx on support_messages(thread_id, created_at);

-- The real support number and the channels the pricing page advertises.
update platform_settings set value = '"+201277593815"'::jsonb where key = 'contact_whatsapp';
insert into platform_settings (key, value) values ('contact_whatsapp', '"+201277593815"'::jsonb)
on conflict (key) do nothing;
insert into platform_settings (key, value) values ('contact_phone', '"+201277593815"'::jsonb)
on conflict (key) do nothing;
insert into platform_settings (key, value) values ('support_hours', '"من الأحد للخميس، 10ص – 6م (توقيت القاهرة)"'::jsonb)
on conflict (key) do nothing;
