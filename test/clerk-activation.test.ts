import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { clerkRuntime } from './helpers/clerk-session';

const cutoff = '2026-11-20T12:00:00Z';
const signingKey = Buffer.alloc(32, 7);
const accounts = new Map<string, Record<string, unknown>>();
let fixture: Awaited<ReturnType<typeof clerkRuntime>>;
let handshakeCookies: string[] = [];
let beforeD1Write: (() => Promise<void>) | undefined;
let readBack: ((id: string) => Promise<Response | undefined>) | undefined;

function account(id: string, email: string, options = {}) {
  accounts.set(id, {
    id, object: 'user', banned: false, locked: false, created_at: Date.parse(cutoff),
    primary_email_address_id: 'email_primary',
    email_addresses: [{ id: 'email_primary', object: 'email_address', linked_to: [], email_address: email, verification: { status: 'verified' } }],
    ...options,
  });
}

beforeAll(async () => {
  fixture = await clerkRuntime(async request => {
    const { hostname, pathname: path } = new URL(request.url);
    if (hostname === 'd1-barrier.invalid' && beforeD1Write) {
      await beforeD1Write();
      return new Response(null, { status: 204 });
    }
    if (path === '/v1/clients/handshake_payload') return Response.json({ directives: handshakeCookies });
    if (!path.startsWith('/v1/users/')) throw new Error('Unexpected request');
    const id = path.split('/').at(-1)!;
    return (await readBack?.(id)) ?? (accounts.has(id) ? Response.json(accounts.get(id)) : Response.json({ errors: [{ code: 'resource_not_found' }] }, { status: 404 }));
  }, {
    CLERK_AUTO_ACTIVATION_FROM: cutoff,
    ADMIN_EMAILS: 'operator@example.test,reconciler@example.test',
    CLERK_WEBHOOK_SIGNING_SECRET: 'whsec_' + signingKey.toString('base64'),
  });
});
afterAll(async () => { await fixture?.runtime.dispose(); });

function webhook(userId: string, type = 'user.created', key = signingKey, extraHeaders = {}, target = fixture) {
  const body = JSON.stringify({ type, object: 'event', data: { id: userId, email_addresses: [{ email_address: 'untrusted@example.test' }] } });
  const id = 'msg_fixture';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', key).update(id + '.' + timestamp + '.' + body).digest('base64');
  return target.fetch('/webhooks/clerk', {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': 'v1,' + signature, ...extraHeaders },
  });
}

function rows(email: string) {
  return fixture.db.prepare('SELECT id, status, clerk_user_id, invite_pending_at FROM users WHERE email = ?').bind(email).all();
}

it('activates a direct Clerk registration from signed deliveries, using current Backend API data and one D1 identity', async () => {
  const id = 'user_direct', email = 'direct@example.test';
  account(id, 'Direct@Example.test');
  const { cookie } = await fixture.session(id);
  expect((await fixture.fetch('/connections/data', { headers: { cookie } })).status).toBe(403);
  expect((await webhook(id, 'user.created', Buffer.alloc(32, 8))).status).toBe(400);
  expect((await rows(email)).results).toEqual([]);
  const deliveries = await Promise.all([webhook(id, 'user.updated'), webhook(id)]);
  expect(deliveries.map(response => response.status)).toEqual([204, 204]);
  const { results } = await rows(email);
  expect(results).toEqual([{ id: expect.any(String), clerk_user_id: id, status: 'active', invite_pending_at: null }]);
  expect((await fixture.fetch('/connections/data', { headers: { cookie } })).status).toBe(200);
  expect((await fixture.fetch('/mcp', { method: 'POST', headers: { cookie } })).status).toBe(401);
});

async function firstAccessHeaders(id: string, page = '/connections') {
  const { cookie } = await fixture.session(id);
  const response = await fixture.fetch(page, { headers: { cookie, accept: 'text/html' }, redirect: 'manual' });
  expect(response.status).toBe(403);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const csrf = response.headers.getSetCookie().find(value => value.startsWith('__Host-wapilot_csrf='))?.split(';')[0];
  expect(csrf).toMatch(/^__Host-wapilot_csrf=[A-Za-z0-9_-]{43}$/);
  expect(await response.text()).toContain('"mode":"first-access"');
  return { cookie: cookie + '; ' + csrf, origin: 'https://mcp.invalid', 'x-wapilot-csrf': csrf!.split('=')[1] };
}

it('completes first access before webhook delivery, using only the session identity and a safe return', async () => {
  const id = 'user_firstaccess', email = 'first-access@example.test';
  account(id, email);
  account('user_impostor', 'impostor@example.test');
  const headers = await firstAccessHeaders(id, '/connections?refresh=1&__clerk_ticket=private');
  expect((await fixture.fetch('/auth/first-access', { headers })).status).toBe(404);
  expect((await rows(email)).results).toEqual([]);

  const response = await fixture.fetch('/auth/first-access?returnTo=https://attacker.invalid', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ clerkUserId: 'user_impostor', email: 'impostor@example.test' }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ returnTo: '/connections' });
  expect((await rows('impostor@example.test')).results).toEqual([]);
  const created = (await rows(email)).results;
  expect(created).toEqual([{ id: expect.any(String), clerk_user_id: id, status: 'active', invite_pending_at: null }]);
  expect((await webhook(id)).status).toBe(204);
  expect((await rows(email)).results).toEqual(created);
});

it('keeps an invitation reservation pending until the primary email is verified, then activates its original UUID', async () => {
  const id = 'user_reserved', email = 'reserved@example.test', uuid = '81ed0621-9a72-40fa-ad22-dd9d616a0b99';
  await fixture.db.prepare("INSERT INTO users (id, email, status, invite_pending_at) VALUES (?, ?, 'disabled', '2026-11-20')").bind(uuid, email).run();
  account(id, email, {
    email_addresses: [
      { id: 'email_primary', email_address: email, verification: { status: 'unverified' }, linked_to: [] },
      { id: 'email_other', email_address: 'secondary@example.test', verification: { status: 'verified' }, linked_to: [] },
    ],
  });
  expect((await webhook(id)).status).toBe(503);
  const headers = await firstAccessHeaders(id);
  const pending = await fixture.fetch('/auth/first-access', { method: 'POST', headers });
  expect(pending.status).toBe(403);
  expect(await pending.text()).toContain('Verifique seu e-mail principal');
  expect((await rows(email)).results).toEqual([{ id: uuid, clerk_user_id: null, status: 'disabled', invite_pending_at: '2026-11-20' }]);

  account(id, email);
  const [event, post] = await Promise.all([
    webhook(id, 'user.updated'),
    fixture.fetch('/auth/first-access?returnTo=%2Fconnections%3Frefresh%3D1', { method: 'POST', headers }),
  ]);
  expect(event.status).toBe(204);
  expect(post.status).toBe(200);
  expect(await post.json()).toEqual({ returnTo: '/connections?refresh=1' });
  expect((await webhook(id)).status).toBe(204);
  expect((await rows(email)).results).toEqual([{ id: uuid, clerk_user_id: id, status: 'active', invite_pending_at: null }]);
});

it('activates an accepted Clerk invitation without a WaPilot reservation', async () => {
  const id = 'user_clerkinvite', email = 'clerk-invite@example.test';
  // Account created when an invitation sent from Clerk is accepted.
  account(id, email);
  expect((await webhook(id)).status).toBe(204);
  const { cookie } = await fixture.session(id);
  expect((await fixture.fetch('/connections/data', { headers: { cookie } })).status).toBe(200);
  expect((await rows(email)).results).toHaveLength(1);
});

it.each(['pending', 'active'])('lets D1 cancellation or deactivation win over a %s account read-back in flight', async state => {
  const id = 'user_race' + state, email = 'race-' + state + '@example.test';
  await fixture.db.prepare('INSERT INTO users (id, email, status, invite_pending_at, clerk_user_id) VALUES (?, ?, ?, ?, ?)')
    .bind(id, email, state === 'pending' ? 'disabled' : 'active', state === 'pending' ? '2026-11-20' : null, state === 'active' ? id : null).run();
  account(id, email);
  const session = await fixture.session(id);
  const csrf = 'a'.repeat(43);
  const headers = { cookie: session.cookie + '; __Host-wapilot_csrf=' + csrf, origin: 'https://mcp.invalid', 'x-wapilot-csrf': csrf };
  let reached!: () => void, release!: () => void;
  const reachedReadBack = new Promise<void>(resolve => { reached = resolve; });
  const resumeReadBack = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  readBack = async caller => {
    if (caller !== id) return;
    if (++calls === 2) reached();
    await resumeReadBack;
    return undefined;
  };
  try {
    const event = webhook(id);
    const firstAccess = fixture.fetch('/auth/first-access', { method: 'POST', headers });
    await reachedReadBack;
    await fixture.db.prepare("UPDATE users SET status = 'disabled', invite_pending_at = NULL WHERE id = ?").bind(id).run();
    release();
    expect((await event).status).toBe(204);
    expect((await firstAccess).status).toBe(403);
    expect((await webhook(id, 'user.updated')).status).toBe(204);
    expect((await rows(email)).results).toEqual([{ id, clerk_user_id: state === 'active' ? id : null, status: 'disabled', invite_pending_at: null }]);
  } finally {
    release();
    readBack = undefined;
  }
});

it('retries transient Clerk and D1 failures without exposing private diagnostics', async () => {
  const id = 'user_retry', email = 'retry@example.test';
  account(id, email);
  readBack = async () => Response.json({ errors: [{ code: 'unavailable', message: 'private token=do-not-return' }] }, { status: 503 });
  try {
    expect((await webhook(id)).status).toBe(503);
  } finally { readBack = undefined; }
  expect((await webhook(id, 'user.created', signingKey, { 'x-fixture-db-failure': '1' })).status).toBe(503);
  expect((await rows(email)).results).toEqual([]);
  expect((await webhook(id)).status).toBe(204);
  expect((await rows(email)).results).toHaveLength(1);
  expect(fixture.logs.join(' ')).toContain('"outcome":"unavailable"');
  expect(fixture.logs.join(' ')).not.toMatch(/do-not-return|retry@example.test|user_retry/);
});

it.each([
  ['beforecutoff', { created_at: Date.parse(cutoff) - 1 }],
  ['oldunverified', { created_at: Date.parse(cutoff) - 1, primary_email_address_id: null }],
  ['missingdate', { created_at: undefined }],
  ['banned', { banned: true }],
  ['locked', { locked: true }],
  ['deprovisioned', { deprovisioned: true }],
  ['differentid', { id: 'user_different' }],
])('requires manual review or denies access when the identity is %s', async (name, options) => {
  const id = 'user_' + name, email = name + '@example.test';
  account(id, email, options);
  expect((await webhook(id)).status).toBe(204);
  const headers = await firstAccessHeaders(id);
  const response = await fixture.fetch('/auth/first-access', { method: 'POST', headers });
  expect(response.status).toBe(403);
  expect(await response.text()).toContain('conferência');
  expect((await rows(email)).results).toEqual([]);
});

it('preserves divergent links, legacy users, and an unlinked privileged reservation', async () => {
  await fixture.db.prepare(`INSERT INTO users (id, email, status, invite_pending_at, clerk_user_id) VALUES
    ('conflict-a', 'conflict-a@example.test', 'active', NULL, 'user_conflictA'),
    ('conflict-b', 'conflict-b@example.test', 'disabled', '2026-11-20', NULL),
    ('legacy-user', 'legacy@example.test', 'active', NULL, NULL),
    ('custom-admin', 'operator@example.test', 'disabled', '2026-11-20', NULL)`).run();
  account('user_conflictA', 'conflict-b@example.test');
  account('user_conflictB', 'conflict-a@example.test');
  account('user_legacy', 'legacy@example.test');
  account('user_operator', 'operator@example.test');
  account('user_unlinkedLucca', 'luccamordente@gmail.com');
  for (const id of ['user_conflictA', 'user_conflictB', 'user_legacy', 'user_operator', 'user_unlinkedLucca']) expect((await webhook(id)).status).toBe(204);
  expect((await rows('conflict-a@example.test')).results).toMatchObject([{ id: 'conflict-a', clerk_user_id: 'user_conflictA', status: 'active' }]);
  expect((await rows('conflict-b@example.test')).results).toMatchObject([{ id: 'conflict-b', clerk_user_id: null, status: 'disabled' }]);
  expect((await rows('legacy@example.test')).results).toMatchObject([{ id: 'legacy-user', clerk_user_id: null, status: 'active' }]);
  expect((await rows('operator@example.test')).results).toMatchObject([{ id: 'custom-admin', clerk_user_id: null, status: 'disabled' }]);
  expect((await rows('luccamordente@gmail.com')).results).toMatchObject([{ id: 'seed-lucca', clerk_user_id: null, status: 'active' }]);
});

it('rejects first access without matching origin, CSRF and a valid Clerk session cookie', async () => {
  const id = 'user_forbidden', email = 'forbidden@example.test';
  account(id, email);
  const headers = await firstAccessHeaders(id);
  const { token } = await fixture.session(id);
  const wrongIssuer = await fixture.session(id, { iss: 'https://different.invalid' });
  const csrf = '; __Host-wapilot_csrf=' + headers['x-wapilot-csrf'];
  for (const [override, status] of [
    [{ origin: 'https://attacker.invalid' }, 403],
    [{ 'sec-fetch-site': 'cross-site' }, 403],
    [{ 'x-wapilot-csrf': 'a'.repeat(43) }, 403],
    [{ cookie: headers.cookie.split('; __Host')[0] }, 403],
    [{ cookie: csrf.slice(2), authorization: 'Bearer ' + token }, 401],
    [{ cookie: '__session=invalid; __client_uat=1' + csrf }, 401],
    [{ cookie: wrongIssuer.cookie + csrf }, 401],
  ] as const) {
    const response = await fixture.fetch('/auth/first-access', { method: 'POST', headers: { ...headers, ...override } });
    expect(response.status).toBe(status);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('content-type')).toContain('application/json');
  }
  expect((await rows(email)).results).toEqual([]);
});

it.each([undefined, '2026-11-31T12:00:00Z', '2099-01-01T00:00:00Z'])('disables both paths with cutoff %s', async value => {
  const disabled = await clerkRuntime(async () => { throw new Error('Disabled activation contacted the Backend API'); }, {
    ...(value === undefined ? {} : { CLERK_AUTO_ACTIVATION_FROM: value }),
    CLERK_WEBHOOK_SIGNING_SECRET: 'whsec_' + signingKey.toString('base64'),
  });
  try {
    const delivery = await webhook('user_disabledfeature', 'user.updated', signingKey, {}, disabled);
    expect(delivery.status).toBe(204);
    expect((await disabled.fetch('/auth/first-access', { method: 'POST' })).status).toBe(403);
    expect(disabled.logs.join(' ')).toContain('"outcome":"disabled"');
  } finally { await disabled.runtime.dispose(); }
});

it('finishes Clerk handshake on navigation and requires the resulting session cookie for first access', async () => {
  const id = 'user_afterhandshake', email = 'after-handshake@example.test';
  account(id, email);
  const session = await fixture.session(id);
  const start = await fixture.fetch('/connections', {
    redirect: 'manual', headers: { accept: 'text/html', cookie: '__session=' + session.token },
  });
  expect(start.status).toBe(307);
  expect(new URL(start.headers.get('location')!).origin).toBe('https://clerk.fixture.invalid');

  handshakeCookies = session.cookie.split('; ').map(cookie => cookie + '; Path=/; Secure');
  handshakeCookies.push('fixture=handoff; Secure; Expires=Wed, 01 Jan 2031 00:00:00 GMT');
  const page = await fixture.fetch('/connections?__clerk_handshake_nonce=synthetic&refresh=1', {
    redirect: 'manual', headers: { accept: 'text/html' },
  });
  expect(page.status).toBe(403);
  const cookies = page.headers.getSetCookie();
  expect(cookies).toEqual(expect.arrayContaining(handshakeCookies));
  const csrf = cookies.find(cookie => cookie.startsWith('__Host-wapilot_csrf='))!.split(';')[0];
  const html = await page.text();
  expect(html).toContain('"returnTo":"/connections?refresh=1"');
  expect(html).not.toContain('synthetic');
  const headers = { origin: 'https://mcp.invalid', 'x-wapilot-csrf': csrf.split('=')[1] };
  try {
    for (const [path, cookie] of [
      ['/auth/first-access?__clerk_handshake_nonce=synthetic', csrf],
      ['/auth/first-access', csrf + '; __clerk_handshake_nonce=synthetic'],
    ]) {
      const premature = await fixture.fetch(path, { method: 'POST', headers: { ...headers, cookie } });
      expect(premature.status).toBe(401);
    }
    expect((await rows(email)).results).toEqual([]);
    expect((await fixture.fetch('/auth/first-access', { method: 'POST', headers: { ...headers, cookie: session.cookie + '; ' + csrf } })).status).toBe(200);
  } finally { handshakeCookies = []; }
});

it('resumes an OAuth authorization after first access and still requires explicit consent', async () => {
  const id = 'user_firstoauth', email = 'first-oauth@example.test';
  account(id, email);
  const { clientId } = await fixture.issue({ codeOnly: '1' });
  const query = new URLSearchParams({
    client_id: clientId, redirect_uri: 'https://client.invalid/callback', response_type: 'code',
    scope: 'mcp:read', resource: 'https://mcp.invalid/mcp', code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256', state: 'keep-oauth-state',
  });
  const returnTo = '/authorize?' + query;
  const { cookie } = await fixture.session(id);
  const redirect = await fixture.fetch(returnTo, { headers: { accept: 'text/html' }, redirect: 'manual' });
  expect(redirect.status).toBe(302);
  expect(new URL(redirect.headers.get('location')!, 'https://mcp.invalid').searchParams.get('returnTo')).toBe(returnTo);
  const headers = await firstAccessHeaders(id, returnTo);
  expect((await rows(email)).results).toEqual([]);
  expect((await fixture.fetch('/authorize', { method: 'POST', headers })).status).toBe(403);

  const response = await fixture.fetch('/auth/first-access?' + new URLSearchParams({ returnTo }), { method: 'POST', headers });
  expect(await response.json()).toEqual({ returnTo });
  expect(await (await fixture.fetch('/fixture/grants?user=' + encodeURIComponent(encodeURIComponent(email)))).json()).toMatchObject({ items: [] });
  const consent = await fixture.fetch(returnTo, { headers: { cookie, accept: 'text/html' } });
  expect(consent.status).toBe(200);
  expect(await consent.text()).toContain('Permitir conexão');
});

it('keeps a pre-cutoff reservation for manual reconciliation and reuses its UUID', async () => {
  const id = 'user_olderinvitation', email = 'older-invitation@example.test';
  const uuid = 'c78d8506-e1b1-461e-ad30-57fc8a5e40bf';
  account(id, email, { created_at: Date.parse(cutoff) - 1 });
  await fixture.db.prepare("INSERT INTO users (id, email, status, clerk_user_id) VALUES ('bound-admin', 'reconciler@example.test', 'active', 'user_boundadmin')").run();
  await fixture.db.prepare("INSERT INTO users (id, email, status, invite_pending_at) VALUES (?, ?, 'disabled', '2026-11-20')").bind(uuid, email).run();

  expect((await webhook(id)).status).toBe(204);
  const pending = await firstAccessHeaders(id);
  expect((await fixture.fetch('/auth/first-access', { method: 'POST', headers: pending })).status).toBe(403);
  expect((await rows(email)).results).toMatchObject([{ id: uuid, clerk_user_id: null, status: 'disabled' }]);

  const session = await fixture.session('user_boundadmin');
  const csrf = 'a'.repeat(43);
  const response = await fixture.fetch('/admin/invitations/' + uuid + '/activate', {
    method: 'POST', body: JSON.stringify({ clerkUserId: id }),
    headers: { 'content-type': 'application/json', cookie: session.cookie + '; __Host-wapilot_csrf=' + csrf, origin: 'https://mcp.invalid', 'x-wapilot-csrf': csrf },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ userId: uuid, state: 'active' });
  expect((await rows(email)).results).toEqual([{ id: uuid, clerk_user_id: id, status: 'active', invite_pending_at: null }]);
});

it('uses the pending-state condition when cancellation lands between the D1 read and write', async () => {
  const id = 'user_writebarrier', email = 'write-barrier@example.test';
  const uuid = '25c4b5a8-f9da-4d53-a6bc-d2cb6e861638';
  await fixture.db.prepare("INSERT INTO users (id, email, status, invite_pending_at) VALUES (?, ?, 'disabled', '2026-11-20')").bind(uuid, email).run();
  account(id, email);
  let cancelled = false;
  beforeD1Write = async () => {
    await fixture.deactivate(uuid);
    cancelled = true;
  };
  try {
    const delivery = await webhook(id, 'user.created', signingKey, { 'x-fixture-d1-write-barrier': '1' });
    expect(delivery.status).toBe(204);
    expect(cancelled).toBe(true);
    expect((await rows(email)).results).toEqual([{ id: uuid, clerk_user_id: null, status: 'disabled', invite_pending_at: null }]);
    expect((await webhook(id, 'user.updated')).status).toBe(204);
    expect((await rows(email)).results).toMatchObject([{ status: 'disabled', clerk_user_id: null }]);
  } finally { beforeD1Write = undefined; }
});
