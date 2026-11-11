-- 0016_mcp_oauth.sql
--
-- OAuth 2.1 for the MCP endpoint, so clients (Claude Desktop, Cursor, IDEs)
-- can connect without a pre-shared key: they discover the authorization
-- server, register themselves, open a consent page in the browser, and get a
-- bearer token. That removes the "paste an API key" step and the key-leak risk
-- that comes with it.
--
-- Three tables:
--   oauth_clients  — dynamically registered clients (RFC 7591)
--   oauth_codes    — short-lived authorization codes (PKCE, single use)
--   oauth_tokens   — issued access + refresh tokens, stored as hashes
--
-- All three are platform-level (a client registers before it knows an org), so
-- they carry no RLS policy and are only touched through `adminDb`, exactly like
-- `plans` and `redeem_codes`.

create table if not exists oauth_clients (
  id                        uuid primary key default gen_random_uuid(),
  client_name               text not null default 'MCP client',
  redirect_uris             text[] not null,
  grant_types               text[] not null default array['authorization_code', 'refresh_token'],
  response_types            text[] not null default array['code'],
  token_endpoint_auth_method text not null default 'none',
  created_at                timestamptz not null default now()
);

create table if not exists oauth_codes (
  code                  text primary key,
  client_id             uuid not null references oauth_clients(id) on delete cascade,
  org_id                uuid not null references orgs(id) on delete cascade,
  user_id               uuid not null references users(id) on delete cascade,
  redirect_uri          text not null,
  code_challenge        text not null,
  code_challenge_method text not null default 'S256',
  scope                 text not null default 'mcp',
  expires_at            timestamptz not null,
  consumed_at           timestamptz,
  created_at            timestamptz not null default now()
);
create index if not exists oauth_codes_client_idx on oauth_codes(client_id);

create table if not exists oauth_tokens (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs(id) on delete cascade,
  user_id             uuid not null references users(id) on delete cascade,
  client_id           uuid not null references oauth_clients(id) on delete cascade,
  access_token_hash   text not null unique,
  refresh_token_hash  text unique,
  scope               text not null default 'mcp',
  access_expires_at   timestamptz not null,
  refresh_expires_at  timestamptz,
  revoked_at          timestamptz,
  created_at          timestamptz not null default now()
);
create index if not exists oauth_tokens_org_idx on oauth_tokens(org_id);
create index if not exists oauth_tokens_client_idx on oauth_tokens(client_id);
