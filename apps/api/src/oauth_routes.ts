/**
 * OAuth routes for the MCP endpoint: discovery documents, dynamic client
 * registration, the browser consent page, and the token endpoint.
 *
 * Mounted at the root, so the paths are exactly the ones the MCP authorization
 * spec names. The consent page is server-rendered HTML rather than part of the
 * SPA because the browser is sent here directly by the MCP client, not by the
 * app, and must work with no JavaScript bundle loaded.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { adminDb, type Env } from './db.js';
import { sha256Hex, verifyPassword } from './auth.js';
import {
  appOrigin,
  authorizationServerMetadata,
  exchangeCode,
  getClient,
  issueCode,
  protectedResourceMetadata,
  redirectUriAllowed,
  refreshTokens,
  registerClient,
} from './oauth.js';
import { clientIp, rateLimit } from './ratelimit.js';

type OAuthEnv = { Bindings: Env };

export const oauthRoutes = new Hono<OAuthEnv>();

// ------------------------------------------------------------- discovery

oauthRoutes.get('/.well-known/oauth-protected-resource', (c) =>
  c.json(protectedResourceMetadata(c)),
);
oauthRoutes.get('/.well-known/oauth-protected-resource/mcp', (c) =>
  c.json(protectedResourceMetadata(c)),
);
oauthRoutes.get('/.well-known/oauth-authorization-server', (c) =>
  c.json(authorizationServerMetadata(c)),
);
oauthRoutes.get('/.well-known/oauth-authorization-server/mcp', (c) =>
  c.json(authorizationServerMetadata(c)),
);

// ------------------------------------------------------- registration

oauthRoutes.post('/oauth/register', async (c) => {
  const limited = rateLimit(`oauth:register:${clientIp(c.req.raw.headers)}`, 30, 60_000);
  if (!limited.ok) return c.json({ error: 'too_many_requests' }, 429);
  const body = await c.req.json().catch(() => ({}));
  const result = await registerClient(c.env, body);
  return c.json(result.body, result.status as 200 | 400 | 201);
});

// ---------------------------------------------------------- authorize

const authorizeParams = z.object({
  response_type: z.literal('code').default('code'),
  client_id: z.string().min(1),
  redirect_uri: z.string().url(),
  state: z.string().optional(),
  code_challenge: z.string().min(1),
  code_challenge_method: z.string().default('S256'),
  scope: z.string().default('mcp'),
});

oauthRoutes.get('/oauth/authorize', async (c) => {
  const parsed = authorizeParams.safeParse({
    response_type: c.req.query('response_type') ?? 'code',
    client_id: c.req.query('client_id'),
    redirect_uri: c.req.query('redirect_uri'),
    state: c.req.query('state'),
    code_challenge: c.req.query('code_challenge'),
    code_challenge_method: c.req.query('code_challenge_method') ?? 'S256',
    scope: c.req.query('scope') ?? 'mcp',
  });
  if (!parsed.success) {
    return c.html(errorPage('طلب غير صالح', 'بارامترات الطلب ناقصة أو غير صحيحة.'), 400);
  }
  const client = await getClient(c.env, parsed.data.client_id);
  if (!client) return c.html(errorPage('عميل غير معروف', 'تطبيق العميل ده مش مسجّل.'), 400);
  if (!redirectUriAllowed(client, parsed.data.redirect_uri)) {
    return c.html(errorPage('عنوان إرجاع غير مسموح', 'عنوان الإرجاع مش مطابق للي اتسجّل.'), 400);
  }
  return c.html(consentPage(c, client.client_name as string, parsed.data));
});

const decisionSchema = z.object({
  approve: z.boolean(),
  session_token: z.string().min(1),
  client_id: z.string().min(1),
  redirect_uri: z.string().url(),
  // `null` when the client sent no `state`; the page passes the parsed query
  // through as-is, so null has to be accepted alongside a string.
  state: z.string().nullish(),
  code_challenge: z.string().min(1),
  code_challenge_method: z.string().default('S256'),
  scope: z.string().default('mcp'),
});

/**
 * The consent page's submit target. The page holds the session token in a
 * closure and posts it here; we resolve it to a user, then either mint a code
 * or bounce back with `access_denied`.
 */
oauthRoutes.post('/oauth/authorize/decision', async (c) => {
  const parsed = decisionSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
  const p = parsed.data;

  const client = await getClient(c.env, p.client_id);
  if (!client) return c.json({ error: 'invalid_client' }, 400);
  if (!redirectUriAllowed(client, p.redirect_uri)) return c.json({ error: 'invalid_request' }, 400);

  const rows = await adminDb(c.env)`
    select u.id as user_id, u.org_id, s.expires_at
    from sessions s join users u on u.id = s.user_id
    where s.token_hash = ${await sha256Hex(p.session_token)} limit 1`;
  const session = rows[0];
  if (!session || new Date(session.expires_at as string).getTime() < Date.now()) {
    return c.json({ error: 'unauthorized' }, 401);
  }

  const redirect = new URL(p.redirect_uri);
  if (p.state) redirect.searchParams.set('state', p.state);
  if (!p.approve) {
    redirect.searchParams.set('error', 'access_denied');
    return c.json({ redirect: redirect.toString() });
  }
  const code = await issueCode(c.env, {
    clientId: p.client_id,
    orgId: session.org_id as string,
    userId: session.user_id as string,
    redirectUri: p.redirect_uri,
    codeChallenge: p.code_challenge,
    codeChallengeMethod: p.code_challenge_method,
    scope: p.scope,
  });
  redirect.searchParams.set('code', code);
  return c.json({ redirect: redirect.toString() });
});

// --------------------------------------------------------------- token

/** OAuth token requests are form-encoded; accept JSON too for convenience. */
async function tokenBody(c: { req: { header: (k: string) => string | undefined; parseBody: () => Promise<Record<string, unknown>>; json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  const contentType = c.req.header('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  }
  return (await c.req.parseBody().catch(() => ({}))) as Record<string, unknown>;
}

oauthRoutes.post('/oauth/token', async (c) => {
  const limited = rateLimit(`oauth:token:${clientIp(c.req.raw.headers)}`, 60, 60_000);
  if (!limited.ok) return c.json({ error: 'too_many_requests' }, 429);

  const body = await tokenBody(c as never);
  const grantType = String(body.grant_type ?? '');
  const clientId = String(body.client_id ?? '');

  if (grantType === 'authorization_code') {
    const result = await exchangeCode(c.env, {
      code: String(body.code ?? ''),
      clientId,
      redirectUri: String(body.redirect_uri ?? ''),
      codeVerifier: String(body.code_verifier ?? ''),
    });
    return c.json(result.body, result.status as 200 | 400);
  }
  if (grantType === 'refresh_token') {
    const result = await refreshTokens(c.env, {
      refreshToken: String(body.refresh_token ?? ''),
      clientId,
    });
    return c.json(result.body, result.status as 200 | 400);
  }
  return c.json({ error: 'unsupported_grant_type' }, 400);
});

// ----------------------------------------------------------- login helper

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

/**
 * The consent page's login form target. Separate from `/auth/login` only in
 * that it is rate-limited the same way and returns just a token, so the page
 * need not understand the app's session shape.
 */
oauthRoutes.post('/oauth/login', async (c) => {
  const limited = rateLimit(`oauth:login:${clientIp(c.req.raw.headers)}`, 8, 60_000);
  if (!limited.ok) return c.json({ error: 'too_many_requests' }, 429);
  const parsed = loginSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
  const rows = await adminDb(c.env)`
    select id, password_hash from users where email = ${parsed.data.email} limit 1`;
  const user = rows[0];
  if (!user || !(await verifyPassword(parsed.data.password, user.password_hash as string))) {
    return c.json({ error: 'invalid_credentials' }, 401);
  }
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  await adminDb(c.env)`
    insert into sessions (user_id, token_hash, expires_at)
    values (${user.id}, ${await sha256Hex(token)}, ${new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()})`;
  return c.json({ token });
});

// ------------------------------------------------------------- pages

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string,
  );

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} — Monarch</title>
<style>
  :root { --paper:#FBF9F5; --ink:#1F1B16; --muted:#6B6257; --line:#E7E0D5; --brand:#0B1B3A; --accent:#F59E0B; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--paper);
         color:var(--ink); font-family:"Segoe UI",Tahoma,system-ui,sans-serif; padding:24px; }
  .card { width:100%; max-width:420px; background:#fff; border:1px solid var(--line);
          border-radius:16px; padding:28px; box-shadow:0 1px 2px rgba(31,27,22,.04); }
  h1 { font-size:20px; margin:0 0 6px; }
  p  { color:var(--muted); line-height:1.7; margin:0 0 18px; font-size:14px; }
  .client { font-weight:700; color:var(--ink); }
  label { display:block; font-size:13px; margin:0 0 6px; color:var(--muted); }
  input { width:100%; padding:11px 13px; border:1px solid var(--line); border-radius:10px;
          font-size:15px; margin-bottom:14px; background:var(--paper); }
  button { width:100%; padding:12px; border:0; border-radius:10px; font-size:15px;
           font-weight:700; cursor:pointer; }
  .primary { background:var(--brand); color:#fff; }
  .ghost { background:transparent; color:var(--muted); border:1px solid var(--line); margin-top:8px; }
  .row { display:flex; gap:10px; }
  .err { color:#B42318; font-size:13px; margin:-6px 0 12px; min-height:18px; }
  .brand { display:flex; align-items:center; gap:10px; margin-bottom:20px; }
  .dot { width:26px; height:26px; border-radius:8px; background:var(--brand); position:relative; }
  .dot::after { content:""; position:absolute; inset:6px 6px auto 6px; height:4px; border-radius:2px; background:var(--accent); }
  .name { font-weight:800; letter-spacing:.3px; }
  .scopes { font-size:13px; color:var(--muted); background:var(--paper); border:1px solid var(--line);
            border-radius:10px; padding:12px 14px; margin-bottom:18px; line-height:1.9; }
</style>
</head>
<body>
  <div class="card">
    <div class="brand"><div class="dot"></div><div class="name">Monarch</div></div>
    ${body}
  </div>
</body>
</html>`;
}

function errorPage(title: string, message: string): string {
  return shell(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

function consentPage(
  c: { req: { url: string } },
  clientName: string,
  params: z.infer<typeof authorizeParams>,
): string {
  const payload = JSON.stringify({
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    state: params.state ?? null,
    code_challenge: params.code_challenge,
    code_challenge_method: params.code_challenge_method,
    scope: params.scope,
  });
  const name = escapeHtml(clientName);
  return shell(
    'الموافقة على الاتصال',
    `<h1>السماح بالاتصال</h1>
     <p>التطبيق <span class="client">${name}</span> عايز يوصل لحسابك في Monarch ويستخدم أدوات المستندات (عروض الأسعار، المراجعة، والتصدير).</p>
     <div class="scopes">
       • قراءة هوية الشركة وقائمة الأسعار<br />
       • إنشاء ومراجعة وتصدير المستندات<br />
       • قراءة مستندات مؤسستك فقط
     </div>
     <div id="login">
       <div class="err" id="loginErr"></div>
       <label for="email">البريد الإلكتروني</label>
       <input id="email" type="email" autocomplete="username" placeholder="you@example.com" />
       <label for="password">كلمة المرور</label>
       <input id="password" type="password" autocomplete="current-password" placeholder="••••••••" />
       <button class="primary" id="loginBtn">تسجيل الدخول والمتابعة</button>
     </div>
     <div id="consent" style="display:none">
       <button class="primary" id="allow">السماح</button>
       <button class="ghost" id="deny">رفض</button>
     </div>
     <script>
       var PARAMS = ${payload};
       var token = null;
       var loginView = document.getElementById('login');
       var consentView = document.getElementById('consent');
       var errBox = document.getElementById('loginErr');

       async function decide(approve) {
         var res = await fetch('/oauth/authorize/decision', {
           method:'POST', headers:{'Content-Type':'application/json'},
           body: JSON.stringify(Object.assign({}, PARAMS, { approve: approve, session_token: token }))
         });
         var data = {};
         try { data = await res.json(); } catch (e) {}
         if (data.redirect) { window.location.href = data.redirect; return; }
         errBox.textContent = 'تعذّر إكمال الطلب (' + res.status + (data.error ? ': ' + data.error : '') + '). جرّب تاني.';
         if (data.details) console.warn('oauth decision rejected', data.details);
       }

       document.getElementById('loginBtn').addEventListener('click', async function () {
         errBox.textContent = '';
         var res = await fetch('/oauth/login', {
           method:'POST', headers:{'Content-Type':'application/json'},
           body: JSON.stringify({
             email: document.getElementById('email').value,
             password: document.getElementById('password').value
           })
         });
         if (!res.ok) { errBox.textContent = 'البريد أو كلمة المرور غير صحيحة.'; return; }
         token = (await res.json()).token;
         loginView.style.display = 'none';
         consentView.style.display = 'block';
       });

       document.getElementById('allow').addEventListener('click', function () { decide(true); });
       document.getElementById('deny').addEventListener('click', function () { decide(false); });
       document.getElementById('password').addEventListener('keydown', function (e) {
         if (e.key === 'Enter') document.getElementById('loginBtn').click();
       });
     </script>`,
  );
}

/** Exposed so the API can point a 401 at the right app origin. */

