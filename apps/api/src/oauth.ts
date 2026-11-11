/**
 * MCP OAuth 2.1 authorization server.
 *
 * MCP clients that connect to a remote server without a pre-shared key follow
 * the MCP authorization spec, which is OAuth 2.1 with two additions: a
 * Protected Resource Metadata document (RFC 9728) that points at this
 * authorization server, and Dynamic Client Registration (RFC 7591) so a client
 * like Claude Desktop can register itself with no prior arrangement.
 *
 * The flow, once wired up:
 *   1. Client POSTs /mcp with no token.
 *   2. We answer 401 with `WWW-Authenticate: Bearer resource_metadata="…"`.
 *   3. Client fetches /.well-known/oauth-protected-resource → the AS issuer.
 *   4. Client fetches /.well-known/oauth-authorization-server → our endpoints.
 *   5. Client POSTs /oauth/register → gets a client_id.
 *   6. Client opens /oauth/authorize in the browser; the user signs in and
 *      approves; we redirect back with a code (PKCE S256).
 *   7. Client POSTs /oauth/token with the code + verifier → an access token.
 *   8. Client calls /mcp with `Authorization: Bearer <token>`.
 *
 * Everything is stored by hash: a leaked `oauth_tokens` table is a list of
 * hashes, not a list of live tokens. Codes are single-use and expire in five
 * minutes; access tokens last an hour and refresh tokens a month.
 */
import type { Context } from 'hono';
import { z } from 'zod';
import { adminDb, type Env, type Row } from './db.js';
import { newSessionToken, sha256Hex } from './auth.js';
import { loadOrgPlan } from './quota.js';

const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;

/** Where the browser is sent after approval. Must be https in production. */
export function appOrigin(env: Env): string {
  const first = (env.APP_ORIGIN ?? '').split(',')[0]?.trim();
  return first && first.startsWith('http') ? first : 'https://monarchapp.pages.dev';
}

/** The issuer identifier: this Worker's own public URL. */
export function issuer(c: Context): string {
  return new URL(c.req.url).origin;
}

/**
 * Protected Resource Metadata (RFC 9728). Tells a client which authorization
 * server guards `/mcp`.
 */
export function protectedResourceMetadata(c: Context) {
  const iss = issuer(c);
  return {
    resource: `${iss}/mcp`,
    authorization_servers: [iss],
    scopes_supported: ['mcp'],
    bearer_methods_supported: ['header'],
    resource_documentation: `${iss}/health`,
  };
}

/** Authorization Server Metadata (RFC 8414). */
export function authorizationServerMetadata(c: Context) {
  const iss = issuer(c);
  return {
    issuer: iss,
    authorization_endpoint: `${iss}/oauth/authorize`,
    token_endpoint: `${iss}/oauth/token`,
    registration_endpoint: `${iss}/oauth/register`,
    scopes_supported: ['mcp'],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    // Clients are public (no secret) because desktop apps cannot keep one.
    service_documentation: `${iss}/health`,
  };
}

const registrationSchema = z.object({
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().url()).min(1),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
});

/** Dynamic Client Registration (RFC 7591). */
export async function registerClient(
  env: Env,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    return { status: 400, body: { error: 'invalid_client_metadata', details: parsed.error.issues } };
  }
  const [row] = await adminDb(env)`
    insert into oauth_clients (client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method)
    values (
      ${parsed.data.client_name ?? 'MCP client'},
      ${parsed.data.redirect_uris},
      ${parsed.data.grant_types ?? ['authorization_code', 'refresh_token']},
      ${parsed.data.response_types ?? ['code']},
      'none'
    )
    returning id, client_name, redirect_uris`;
  return {
    status: 201,
    body: {
      client_id: row!.id,
      client_name: row!.client_name,
      redirect_uris: row!.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  };
}

export async function getClient(env: Env, clientId: string): Promise<Row | null> {
  const rows = await adminDb(env)`select * from oauth_clients where id = ${clientId} limit 1`;
  return rows[0] ?? null;
}

/** True when `uri` is one the client registered, byte for byte. */
export function redirectUriAllowed(client: Row, uri: string): boolean {
  const allowed = (client.redirect_uris as string[] | null) ?? [];
  return allowed.includes(uri);
}

/** PKCE S256 check: BASE64URL(SHA256(verifier)) === challenge. */
export async function verifyPkce(verifier: string, challenge: string): Promise<boolean> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const encoded = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return encoded === challenge;
}

export interface AuthCodeInput {
  clientId: string;
  orgId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
}

/** Mint a single-use authorization code. */
export async function issueCode(env: Env, input: AuthCodeInput): Promise<string> {
  const code = newSessionToken();
  await adminDb(env)`
    insert into oauth_codes
      (code, client_id, org_id, user_id, redirect_uri, code_challenge, code_challenge_method, scope, expires_at)
    values (
      ${code}, ${input.clientId}, ${input.orgId}, ${input.userId}, ${input.redirectUri},
      ${input.codeChallenge}, ${input.codeChallengeMethod}, ${input.scope},
      ${new Date(Date.now() + CODE_TTL_MS).toISOString()}
    )`;
  return code;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  scope: string;
  [key: string]: unknown;
}

async function mintTokens(env: Env, orgId: string, userId: string, clientId: string, scope: string): Promise<TokenPair> {
  const access = newSessionToken();
  const refresh = newSessionToken();
  await adminDb(env)`
    insert into oauth_tokens
      (org_id, user_id, client_id, access_token_hash, refresh_token_hash, scope, access_expires_at, refresh_expires_at)
    values (
      ${orgId}, ${userId}, ${clientId},
      ${await sha256Hex(access)}, ${await sha256Hex(refresh)}, ${scope},
      ${new Date(Date.now() + ACCESS_TTL_MS).toISOString()},
      ${new Date(Date.now() + REFRESH_TTL_MS).toISOString()}
    )`;
  return {
    access_token: access,
    refresh_token: refresh,
    token_type: 'Bearer',
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    scope,
  };
}

/**
 * Exchange an authorization code (authorization_code grant). The code is
 * consumed atomically: the update only matches a row that is unused and
 * unexpired, so a replayed code finds nothing.
 */
export async function exchangeCode(
  env: Env,
  params: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const sql = adminDb(env);
  const rows = await sql`
    update oauth_codes set consumed_at = now()
    where code = ${params.code} and client_id = ${params.clientId}
      and consumed_at is null and expires_at > now()
    returning org_id, user_id, redirect_uri, code_challenge, scope`;
  const code = rows[0];
  if (!code) return { status: 400, body: { error: 'invalid_grant' } };
  if (code.redirect_uri !== params.redirectUri) {
    return { status: 400, body: { error: 'invalid_grant', error_description: 'redirect_uri mismatch' } };
  }
  if (!(await verifyPkce(params.codeVerifier, code.code_challenge as string))) {
    return { status: 400, body: { error: 'invalid_grant', error_description: 'pkce verification failed' } };
  }
  const pair = await mintTokens(env, code.org_id as string, code.user_id as string, params.clientId, code.scope as string);
  return { status: 200, body: pair };
}

/** Refresh grant: rotate both tokens and revoke the presented refresh token. */
export async function refreshTokens(
  env: Env,
  params: { refreshToken: string; clientId: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const sql = adminDb(env);
  const rows = await sql`
    update oauth_tokens set revoked_at = now()
    where refresh_token_hash = ${await sha256Hex(params.refreshToken)}
      and client_id = ${params.clientId}
      and revoked_at is null and refresh_expires_at > now()
    returning org_id, user_id, scope`;
  const token = rows[0];
  if (!token) return { status: 400, body: { error: 'invalid_grant' } };
  const pair = await mintTokens(env, token.org_id as string, token.user_id as string, params.clientId, token.scope as string);
  return { status: 200, body: pair };
}

/**
 * Resolve a bearer access token to its org, but only when the plan allows MCP
 * and the token is live. Mirrors `resolveMcpOrg` for key auth.
 */
export async function resolveOAuthToken(
  env: Env,
  accessToken: string,
): Promise<{ orgId: string } | null> {
  const rows = await adminDb(env)`
    select org_id from oauth_tokens
    where access_token_hash = ${await sha256Hex(accessToken)}
      and revoked_at is null and access_expires_at > now()
    limit 1`;
  const row = rows[0];
  if (!row) return null;
  const orgId = row.org_id as string;
  const plan = await loadOrgPlan(env, orgId);
  if (!plan?.mcpEnabled) return null;
  return { orgId };
}

/** Revoke every token for a user's client, used by the consent page's "deny". */
export async function revokeClientForUser(env: Env, userId: string, clientId: string): Promise<void> {
  await adminDb(env)`
    update oauth_tokens set revoked_at = now()
    where user_id = ${userId} and client_id = ${clientId} and revoked_at is null`;
}

/** A live token for the current user, so the consent page can show "connected". */
export async function listActiveTokens(env: Env, userId: string): Promise<Row[]> {
  return adminDb(env)`
    select t.id, t.created_at, c.client_name
    from oauth_tokens t join oauth_clients c on c.id = t.client_id
    where t.user_id = ${userId} and t.revoked_at is null and t.access_expires_at > now()`;
}


