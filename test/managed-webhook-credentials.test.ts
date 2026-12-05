import { createHash, createHmac, randomBytes } from 'node:crypto';
import { Webhook, WebhookVerificationError } from 'standardwebhooks';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decryptToken, encryptToken } from '../src/lib/crypto';
import { eventRuntime } from './helpers/mcp-events-runtime';
import { seedLegacyMcpEventSubscription } from './helpers/legacy-mcp-events';

const name = 'manage_webhook_subscription';
const host = 'routines.example.test';
const conversationId = '5511999999999';
const signingKey = 'whsec_' + Buffer.alloc(32, 23).toString('base64');
const senderKey = 'synthetic-configured-sender';
let fixture: Awaited<ReturnType<typeof eventRuntime>>;
const requests: unknown[] = [];
let response: { status: number; retryAfterMs?: number } = { status: 204 };
let beforeResponse: (() => Promise<void>) | undefined;

beforeAll(async () => {
  fixture = await eventRuntime(async request => {
    requests.push(await request.json());
    const outgoing = response;
    await beforeResponse?.();
    return Response.json({ ...outgoing, body: '' });
  }, '9999', { WEBHOOK_ROUTINE_HOST: host });
});
afterAll(async () => { await fixture?.runtime.dispose(); });

async function subscription(runtime = fixture, email = crypto.randomUUID() + '@example.test',
  conversationIds: string[] | 'all' = [conversationId]) {
  const owner = await runtime.issue({ email });
  const connectionId = owner.connections[0];
  const hook = await runtime.webhook(connectionId);
  const url = 'https://' + host + '/automations/webhook/' + crypto.randomUUID();
  return {
    owner, email, url, connectionId,
    async subscribe(keys: { signingKey?: string | null; senderKey?: string | null } = {}, ttlMs: number | null = null,
      events?: ('message.received' | 'message.sent')[], keywords?: string[]) {
      const { body } = await runtime.rpc(owner.accessToken, 'tools/call', {
        name, arguments: { operation: 'subscribe', url, filter: { connectionId, conversationIds, events, keywords }, ttlMs, ...keys },
      }, { 'Mcp-Name': name });
      return body.result;
    },
    async emit(fromMe = false, {
      id = crypto.randomUUID(), at = Date.now() + 100, event = 'Message',
      encodingFormat = 'text/plain', content = { text: 'Unicode callback 東京' },
    }: { id?: string; at?: number; event?: string; encodingFormat?: string; content?: Record<string, unknown> } = {}) {
      const result = await runtime.fetch(hook.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        jsonapi: { version: '1.1' }, meta: { event, instanceId: hook.instanceId },
        data: { type: 'message', id, attributes: { at, encodingFormat, body: content },
          relationships: { author: { data: { type: 'chat', id: conversationId } } }, meta: { chat: conversationId, fromMe } },
      }) });
      expect(result.status).toBe(202);
      return runtime.published.splice(0);
    },
  };
}

it('delivers with neither credential when both inputs are explicitly null', async () => {
  const watch = await subscription();
  expect(await watch.subscribe({ signingKey: null, senderKey: null })).toMatchObject({
    structuredContent: { data: { subscriptionId: expect.stringMatching(/^sub_/), refreshBefore: null } },
  });
  await fixture.queue(await watch.emit());
  expect(requests.at(-1)).toEqual({ kind: 'managed', url: expect.any(String), body: expect.any(String) });
});

it('signs exact callback bytes with the supplied key and attaches the configured bearer', async () => {
  const watch = await subscription();
  const registered = await watch.subscribe({ signingKey, senderKey });
  expect(registered.isError).toBeFalsy();
  await fixture.queue(await watch.emit());
  const request = requests.at(-1) as { key: string; body: string; headers: Record<string, string> };
  expect(request.key).toBe(senderKey);
  const verifier = new Webhook(signingKey);
  expect(verifier.verify(request.body, request.headers)).toMatchObject({ data: { text: 'Unicode callback 東京' } });
  expect(() => verifier.verify(request.body.replace('東京', '京都'), request.headers)).toThrow(WebhookVerificationError);
  const stale = new Date(Date.now() - 600_000);
  expect(() => verifier.verify(request.body, {
    ...request.headers,
    'webhook-timestamp': String(Math.floor(stale.getTime() / 1000)),
    'webhook-signature': verifier.sign(request.headers['webhook-id'], stale, request.body),
  })).toThrow(WebhookVerificationError);
});

const encryptionKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
type DeliveryRequest = { key?: string; body: string; headers?: Record<string, string> };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

it('migrates preexisting destination filters in place and renews the old singleton ID', async () => {
  const through = '0017_product_feedback.sql';
  const migration = '0018_managed_webhook_filters.sql';
  const sent: DeliveryRequest[] = [];
  const runtime = await eventRuntime(async request => {
    const delivery = await request.json<DeliveryRequest>();
    const body = JSON.parse(delivery.body);
    if (body.type === 'verification') {
      return Response.json({ status: 200, body: JSON.stringify({ challenge: body.challenge }) });
    }
    sent.push(delivery);
    return Response.json({ status: 200, body: '' });
  }, through, { WEBHOOK_ROUTINE_HOST: host });
  try {
    const { email, url, connectionId, owner, subscribe, emit } = await subscription(runtime);
    const oldFilter = { connectionId, conversationId };
    const newFilter = { connectionId, conversationIds: [conversationId] };
    const principal = {
      userId: owner.userId, providerUserId: encodeURIComponent(email), grantId: owner.grantId,
      clientId: owner.clientId, resource: 'https://mcp.invalid/mcp',
    };
    const principalKey = digest(principal);
    const expiresAt = Date.now() + 86_400_000;
    const activatedAt = Date.now() - 60_000;
    const encryptedBearer = await encryptToken(senderKey, encryptionKey);
    const encryptedSigningKey = await encryptToken(signingKey, encryptionKey);
    const signingHash = createHash('sha256').update(signingKey).digest('hex');
    const oldRows = [
      { url, mode: 'managed', state: 'active', bearer: encryptedBearer, signing: encryptedSigningKey, hash: signingHash },
      { url: `${url}-old-stop`, mode: 'legacy', state: 'cancelled', bearer: null, signing: null, hash: null },
    ];
    const seededIds: string[] = [];
    for (const row of oldRows) {
      const fingerprint = digest([principalKey, 'bearer', row.url, 'message.received', oldFilter]);
      const id = 'sub_' + fingerprint;
      const destinationId = 'mcp_' + fingerprint;
      const enabled = row.state === 'active' ? 1 : 0;
      await runtime.db.batch([
        runtime.db.prepare(`INSERT INTO webhook_destinations
          (id, user_id, connection_id, grant_id, label, url, hostname, conversation_ids,
            encrypted_key, delivery_mode, delivery_enabled, bearer_enabled, signing_key_hash, encrypted_signing_key)
          VALUES (?, ?, ?, ?, 'Webhook', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(destinationId, owner.userId, connectionId, owner.grantId, row.url, host,
            JSON.stringify([conversationId]), row.bearer, row.mode, enabled, enabled, row.hash, row.signing),
        runtime.db.prepare(`INSERT INTO event_subscriptions
          (id, user_id, provider_user_id, grant_id, client_id, resource, principal_key, connection_id, event_name,
            arguments_json, conversation_id, callback_url, state, expires_at, activated_at, destination_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'message.received', ?, ?, '', ?, ?, ?, ?)`)
          .bind(id, owner.userId, principal.providerUserId, owner.grantId, owner.clientId, principal.resource,
            principalKey, connectionId, JSON.stringify(oldFilter), conversationId, row.state, expiresAt, activatedAt, destinationId),
      ]);
      seededIds.push(id);
    }
    const nativeId = await seedLegacyMcpEventSubscription(runtime, owner, {
      ...oldFilter, email, url: 'https://native-filter-migration.example.test/events', secret: signingKey,
    });
    expect(nativeId).toMatch(/^sub_/);
    const subscriptions = async () => (await runtime.db.prepare('SELECT * FROM event_subscriptions ORDER BY id')
      .all<{ destination_id: string | null; arguments_json: string }>()).results
      .map(row => ({ ...row, arguments_json: JSON.parse(row.arguments_json) }));
    const destinations = async () => (await runtime.db.prepare('SELECT * FROM webhook_destinations ORDER BY id').all()).results;
    const before = await subscriptions();
    const beforeDestinations = await destinations();
    const migrated = before.map(row => row.destination_id == null ? row : { ...row, arguments_json: newFilter });

    for (let attempt = 0; attempt < 2; attempt++) {
      await runtime.migrate(through, migration);
      expect(await subscriptions()).toEqual(migrated);
      expect(await destinations()).toEqual(beforeDestinations);
    }

    const jobs = await emit();
    expect(jobs).toHaveLength(2);
    await runtime.queue(jobs);
    expect(sent).toHaveLength(2);
    const managed = sent.find(request => request.key === senderKey);
    expect(managed).toBeDefined();
    expect(new Webhook(signingKey).verify(managed!.body, managed!.headers!)).toMatchObject({
      name: 'message.activity', type: 'message.received', data: { text: 'Unicode callback 東京' },
    });

    expect((await subscribe()).structuredContent.data).toMatchObject({ subscriptionId: seededIds[0], filter: newFilter });
    expect(await runtime.db.prepare('SELECT count(*) AS total FROM event_subscriptions').first('total')).toBe(3);

    const malformed = '{"conversationIds":[';
    await runtime.db.prepare('UPDATE event_subscriptions SET arguments_json = ? WHERE id = ?')
      .bind(malformed, seededIds[1]).run();
    await runtime.migrate(through, migration);
    expect(await runtime.db.prepare('SELECT arguments_json FROM event_subscriptions WHERE id = ?')
      .bind(seededIds[1]).first('arguments_json')).toBe(malformed);
  } finally {
    await runtime.runtime.dispose();
  }
}, 20_000);

it.each([
  { lifetime: 'finite', ttlMs: 120_000, keywords: undefined },
  { lifetime: 'no expiry', ttlMs: null, keywords: ['callback'] },
])('keeps the pre-upgrade $lifetime subscription, credentials and identity at cutover', async ({ ttlMs, keywords }) => {
  const { owner, email, url, connectionId, emit } = await subscription();
  const conversationIds = [conversationId];
  const filter = { connectionId, conversationIds, ...(keywords && { keywords }) };
  const principal = {
    userId: owner.userId, providerUserId: encodeURIComponent(email), grantId: owner.grantId,
    clientId: owner.clientId, resource: 'https://mcp.invalid/mcp',
  };
  const principalKey = digest(principal);
  const identity = digest([principalKey, 'bearer', url, 'message.received', keywords ? filter : { connectionId, conversationId }]);
  const subscriptionId = 'sub_' + identity;
  const destinationId = 'mcp_' + identity;
  const priorSigningKey = 'whsec_' + randomBytes(32).toString('base64');
  const now = Date.now();
  const expiresAt = ttlMs === null ? Number.MAX_SAFE_INTEGER : now + ttlMs;
  await fixture.db.batch([
    fixture.db.prepare(`INSERT INTO webhook_destinations
      (id, user_id, connection_id, grant_id, label, url, hostname, conversation_ids,
        encrypted_key, delivery_mode, delivery_enabled, bearer_enabled, signing_key_hash, encrypted_signing_key)
      VALUES (?, ?, ?, ?, 'Webhook', ?, ?, ?, ?, 'managed', 1, 1, ?, ?)`)
      .bind(destinationId, owner.userId, connectionId, owner.grantId, url, host,
        JSON.stringify(conversationIds), await encryptToken(senderKey, encryptionKey),
        createHash('sha256').update(priorSigningKey).digest('hex'), await encryptToken(priorSigningKey, encryptionKey)),
    fixture.db.prepare(`INSERT INTO event_subscriptions
      (id, user_id, provider_user_id, grant_id, client_id, resource, principal_key, connection_id, event_name,
        arguments_json, conversation_id, callback_url, state, expires_at, activated_at, destination_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'message.received', ?, ?, '', 'active', ?, ?, ?)`)
      .bind(subscriptionId, owner.userId, principal.providerUserId, owner.grantId, owner.clientId, principal.resource,
        principalKey, connectionId, JSON.stringify(filter), conversationId, expiresAt, now - 1_000, destinationId),
  ]);

  const call = async (args: Record<string, unknown>) => {
    const { body } = await fixture.rpc(owner.accessToken, 'tools/call', { name, arguments: args }, { 'Mcp-Name': name });
    return body.result.structuredContent.data;
  };
  const verifyBothDirections = async () => {
    const first = requests.length;
    const inbound = await emit();
    const outbound = await emit(true);
    expect(inbound).toHaveLength(1);
    expect(outbound).toHaveLength(1);
    await fixture.queue([...inbound, ...outbound]);
    const sent = requests.slice(first) as DeliveryRequest[];
    expect(sent).toHaveLength(2);
    const bodies = sent.map(request => {
      expect(request).toMatchObject({ url, key: senderKey, headers: { 'X-MCP-Subscription-Id': subscriptionId } });
      return new Webhook(priorSigningKey).verify(request.body, request.headers!);
    });
    expect(bodies).toEqual([
      expect.objectContaining({ name: 'message.activity', type: 'message.received', data: expect.objectContaining({ direction: 'inbound' }) }),
      expect.objectContaining({ name: 'message.activity', type: 'message.sent', data: expect.objectContaining({ direction: 'outbound' }) }),
    ]);
  };

  await verifyBothDirections();
  expect(await fixture.db.prepare('SELECT expires_at FROM event_subscriptions WHERE id = ?')
    .bind(subscriptionId).first('expires_at')).toBe(expiresAt);
  const bothEvents = ['message.received', 'message.sent'];
  for (const events of [['message.sent', 'message.received'], bothEvents, undefined]) {
    expect(await call({ operation: 'subscribe', url, ttlMs, filter: { ...filter, ...(events && { events }) } })).toEqual({
      subscriptionId, filter: { ...filter, events: bothEvents }, refreshBefore: ttlMs === null ? null : expect.any(String),
    });
  }
  await verifyBothDirections();
  expect(await call({ operation: 'unsubscribe', subscriptionId })).toEqual({ subscriptionId, state: 'cancelled' });
  expect(await emit()).toEqual([]);
  expect(await emit(true)).toEqual([]);
});

function expectedSignature(request: DeliveryRequest, key: string) {
  const input = [request.headers?.['webhook-id'], request.headers?.['webhook-timestamp'], request.body].join('.');
  return 'v1,' + createHmac('sha256', Buffer.from(key.slice(6), 'base64')).update(input).digest('base64');
}

async function storedCredentials(subscriptionId: string) {
  return fixture.db.prepare(`SELECT d.encrypted_key AS sender, d.encrypted_signing_key AS signing,
    d.encrypted_previous_signing_key AS previous, d.delivery_enabled AS enabled
    FROM webhook_destinations d JOIN event_subscriptions s ON s.destination_id = d.id WHERE s.id = ?`)
    .bind(subscriptionId).first<{ sender: string | null; signing: string | null; previous: string | null; enabled: number }>();
}

const states = ['omitted', 'provided', 'null'] as const;
it.each(states.flatMap(signing => states.map(sender => [signing, sender] as const)))(
  'handles %s signing and %s bearer inputs, including concurrent credential-free renewal',
  async (signing, sender) => {
    const watch = await subscription();
    const provided = 'whsec_' + randomBytes(32).toString('base64');
    const keys = {
      ...(signing === 'omitted' ? {} : { signingKey: signing === 'null' ? null : provided }),
      ...(sender === 'omitted' ? {} : { senderKey: sender === 'null' ? null : senderKey }),
    };
    const registered = await watch.subscribe(keys);
    expect(registered.isError).toBeFalsy();
    const id: string = registered.structuredContent.data.subscriptionId;
    const stored = await storedCredentials(id);
    const count = requests.length;
    await fixture.queue(await watch.emit());
    expect(requests).toHaveLength(count + 1);
    const sent = requests.at(-1) as DeliveryRequest;
    if (signing === 'null') {
      expect(sent.headers).toBeUndefined();
      expect(stored?.signing).toBeNull();
    } else {
      const key = await decryptToken(stored!.signing!, encryptionKey);
      expect(sent.headers?.['webhook-signature']).toBe(expectedSignature(sent, key));
      if (signing === 'provided') expect(key).toBe(provided);
    }
    if (sender === 'null') {
      expect(sent.key).toBeUndefined();
      expect(stored?.sender).toBeNull();
    } else if (sender === 'provided') {
      expect(sent.key).toBe(senderKey);
    } else {
      expect(sent.key).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    }
    if (signing === 'omitted' && sender === 'omitted') {
      const renewed = await Promise.all([watch.subscribe(), watch.subscribe()]);
      for (const result of renewed) expect(result.structuredContent.data.subscriptionId).toBe(id);
      expect(await storedCredentials(id)).toEqual(stored);
    }
  },
);

it('rejects signing key reuse across destinations and removes both signing slots on explicit null', async () => {
  const current = 'whsec_' + randomBytes(32).toString('base64');
  const replacement = 'whsec_' + randomBytes(32).toString('base64');
  const watch = await subscription();
  const other = await subscription();
  const first = await watch.subscribe({ signingKey: current, senderKey: null });
  expect((await other.subscribe({ signingKey: current })).isError).toBe(true);
  const rotated = await watch.subscribe({ signingKey: replacement });
  expect(rotated.structuredContent.data.subscriptionId).toBe(first.structuredContent.data.subscriptionId);
  expect((await other.subscribe({ signingKey: current })).isError).toBe(true);
  await fixture.queue(await watch.emit());
  const sent = requests.at(-1) as DeliveryRequest;
  expect(sent.headers?.['webhook-signature']).toBe(expectedSignature(sent, replacement) + ' ' + expectedSignature(sent, current));
  expect((await watch.subscribe({ signingKey: null, senderKey: null })).isError).toBeFalsy();
  await fixture.queue(await watch.emit());
  expect(requests.at(-1)).toEqual({ kind: 'managed', url: expect.any(String), body: expect.any(String) });
  expect((await other.subscribe({ signingKey: current })).isError).toBeFalsy();
  expect((await watch.subscribe()).isError).toBeFalsy();
  await fixture.queue(await watch.emit());
  expect((requests.at(-1) as DeliveryRequest).headers?.['webhook-signature']).toMatch(/^v1,[^ ]+$/);
  expect((requests.at(-1) as DeliveryRequest).key).toEqual(expect.any(String));
});

it('honors Retry-After and preserves a pre-cutover body and webhook ID across a retry', async () => {
  const watch = await subscription();
  const id: string = (await watch.subscribe()).structuredContent.data.subscriptionId;
  try {
    const [job] = await watch.emit();
    // Model persisted bytes from the old Worker, including its concrete event name.
    const body = await fixture.db.prepare('SELECT body FROM event_deliveries WHERE id = ?').bind(job).first<string>('body');
    const preCutoverBody = JSON.stringify({ ...JSON.parse(body!), name: 'message.received' }, null, 2);
    await fixture.db.prepare('UPDATE event_deliveries SET body = ? WHERE id = ?').bind(preCutoverBody, job).run();
    await fixture.db.prepare('UPDATE webhook_destinations SET retry_safe = 1 WHERE id = (SELECT destination_id FROM event_subscriptions WHERE id = ?)')
      .bind(id).run();
    response = { status: 503, retryAfterMs: 120_000 };
    const start = Date.now();
    expect((await fixture.queue([job])).retryMessages).toHaveLength(1);
    const first = requests.at(-1) as DeliveryRequest;
    expect(first.body).toBe(preCutoverBody);
    const scheduled = await fixture.db.prepare('SELECT next_attempt_at FROM event_deliveries WHERE id = ?').bind(job).first<number>('next_attempt_at');
    expect(scheduled).toBeGreaterThanOrEqual(start + 120_000);
    await fixture.clock(scheduled ?? undefined);
    response = { status: 202 };
    await fixture.queue([job]);
    const second = requests.at(-1) as DeliveryRequest;
    expect(second.body).toBe(first.body);
    expect(second.headers?.['webhook-id']).toBe(first.headers?.['webhook-id']);
    expect(second.headers?.['webhook-timestamp']).not.toBe(first.headers?.['webhook-timestamp']);
    expect(await fixture.db.prepare('SELECT state FROM event_deliveries WHERE id = ?').bind(job).first('state')).toBe('accepted');
  } finally {
    await fixture.clock();
    response = { status: 204 };
  }
});

it('expires an excessive Retry-After and stops the destination after a 410', async () => {
  const watch = await subscription();
  const id: string = (await watch.subscribe()).structuredContent.data.subscriptionId;
  try {
    const [late] = await watch.emit();
    response = { status: 429, retryAfterMs: 3_600_000 };
    expect((await fixture.queue([late])).retryMessages).toHaveLength(0);
    expect(await fixture.db.prepare('SELECT state FROM event_deliveries WHERE id = ?').bind(late).first('state')).toBe('expired');
    const [gone] = await watch.emit();
    const [pending] = await watch.emit();
    response = { status: 410 };
    await fixture.queue([gone]);
    expect(await fixture.db.prepare('SELECT result_code FROM event_deliveries WHERE id = ?').bind(gone).first('result_code')).toBe('http_410');
    expect(await fixture.db.prepare('SELECT state, body FROM event_deliveries WHERE id = ?').bind(pending).first()).toEqual({ state: 'cancelled', body: null });
    expect(await storedCredentials(id)).toEqual({ sender: null, signing: null, previous: null, enabled: 0 });
    expect(await watch.emit()).toEqual([]);
  } finally {
    response = { status: 204 };
  }
});

it('ignores a 410 from a superseded destination version', async () => {
  const watch = await subscription();
  const id: string = (await watch.subscribe()).structuredContent.data.subscriptionId;
  const [job] = await watch.emit();
  let started!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  response = { status: 410 };
  beforeResponse = async () => { started(); await held; };
  const attempt = fixture.queue([job]);
  try {
    await waiting;
    expect((await watch.subscribe({ senderKey })).isError).toBeFalsy();
    release();
    await attempt;
    expect(await storedCredentials(id)).toMatchObject({ enabled: 1 });
    expect(await watch.emit()).toHaveLength(1);
  } finally {
    beforeResponse = undefined;
    response = { status: 204 };
    release();
    await attempt;
  }
});

it('keeps an unverified destination failure from replaying a potentially started routine', async () => {
  const watch = await subscription();
  await watch.subscribe();
  try {
    response = { status: 503, retryAfterMs: 120_000 };
    const [job] = await watch.emit();
    expect((await fixture.queue([job])).retryMessages).toHaveLength(0);
    expect(await fixture.db.prepare('SELECT result_code FROM event_deliveries WHERE id = ?').bind(job).first('result_code')).toBe('delivery_unknown');
  } finally {
    response = { status: 204 };
  }
});

it('renews the retained historical webhook and respects its owner stop after cleanup', async () => {
  const { owner, email, url, connectionId, subscribe, emit } = await subscription(fixture, 'fixture-a@example.test');
  const principal = {
    userId: owner.userId, providerUserId: encodeURIComponent(email), grantId: owner.grantId,
    clientId: owner.clientId, resource: 'https://mcp.invalid/mcp',
  };
  const principalKey = digest(principal);
  const equivalentKeyword = 'a'.repeat(99) + 'İ';
  async function seedWebhook(keyword: string) {
    const filter = { connectionId, conversationIds: [conversationId], keywords: [keyword] };
    const fingerprint = digest([principalKey, 'bearer', url, 'message.received', filter]);
    const id = 'sub_' + fingerprint;
    const destinationId = 'mcp_' + fingerprint;
    await fixture.db.batch([
      fixture.db.prepare(`INSERT INTO webhook_destinations
        (id, user_id, connection_id, grant_id, label, url, hostname, conversation_ids, delivery_mode, bearer_enabled)
        VALUES (?, ?, ?, ?, 'Webhook', ?, ?, ?, 'managed', 0)`)
        .bind(destinationId, owner.userId, connectionId, owner.grantId, url, host, JSON.stringify([conversationId])),
      fixture.db.prepare(`INSERT INTO event_subscriptions
        (id, user_id, provider_user_id, grant_id, client_id, resource, principal_key, connection_id, event_name,
          arguments_json, conversation_id, callback_url, state, expires_at, activated_at, destination_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'message.received', ?, ?, '', 'active', ?, ?, ?)`)
        .bind(id, owner.userId, principal.providerUserId, owner.grantId, owner.clientId, principal.resource, principalKey,
          connectionId, JSON.stringify(filter), conversationId, Date.now() + 60_000, Date.now() - 60_000, destinationId),
    ]);
    return id;
  }

  const id = await seedWebhook('A'.repeat(99) + 'İ');
  expect(await subscribe({}, null, undefined, [equivalentKeyword])).toMatchObject({
    structuredContent: { data: { subscriptionId: id, refreshBefore: null } },
  });
  const jobs = await emit(false, { content: { text: 'a'.repeat(99) + 'i\u0307' } });
  expect(jobs).toHaveLength(1);
  await fixture.queue(jobs);
  expect(requests.at(-1)).toMatchObject({ url });

  const path = '/api/connections/' + connectionId + '/subscriptions/';
  const siblingId = await seedWebhook(equivalentKeyword);
  expect(await subscribe({}, null, undefined, [equivalentKeyword])).toMatchObject({
    structuredContent: { data: { subscriptionId: siblingId } },
  });
  expect((await fixture.fetch(path + siblingId, { method: 'DELETE' })).status).toBe(200);
  expect(await subscribe({}, null, undefined, [equivalentKeyword])).toMatchObject({
    structuredContent: { data: { subscriptionId: id, refreshBefore: null } },
  });
  expect((await fixture.fetch(path + id, { method: 'DELETE' })).status).toBe(200);
  expect((await fixture.scheduled(Date.now() + 86_400_100)).outcome).toBe('ok');
  expect((await fixture.fetch(path + id)).status).toBe(404);
  expect((await subscribe({}, null, undefined, [equivalentKeyword])).isError).toBe(true);
});

it('keeps the default bearer-only coverage inbound until conversion in place', async () => {
  const bindings = { WEBHOOK_ROUTINE_HOST: host, WEBHOOK_MANAGED_CANARY_GRANT_ID: 'different-grant' };
  const delivered: DeliveryRequest[] = [];
  const runtime = await eventRuntime(async request => {
    delivered.push(await request.json<DeliveryRequest>());
    return Response.json({ status: 200, body: '' });
  }, '9999', bindings);
  try {
    const watch = await subscription(runtime);
    const initial = await watch.subscribe({ senderKey });
    expect(initial.isError).toBeFalsy();
    expect(initial.structuredContent.data.filter.events).toEqual(['message.received']);
    const id: string = initial.structuredContent.data.subscriptionId;
    expect((await watch.subscribe({}, null, ['message.sent', 'message.received'])).structuredContent.data).toMatchObject({
      subscriptionId: id, filter: { events: ['message.received'] },
    });
    const activation = () => runtime.db.prepare('SELECT activated_at FROM event_subscriptions WHERE id = ?').bind(id).first('activated_at');
    const firstActivated = await activation();
    const at = Date.now() + 100;
    const inbound = await watch.emit(false, { id: 'canary-received', at });
    const outbound = await watch.emit(true, {
      id: 'canary-sent', at, event: 'SendMessage', encodingFormat: 'image/jpeg',
      content: { text: '🌱'.repeat(70_000), media: { fileName: 'image.jpg', fileSize: 42 } },
    });
    const unsupported = await watch.emit(true, {
      id: 'canary-ineligible', at, encodingFormat: 'text/markdown',
      content: { text: 'Group document', media: { fileName: 'fixture.md' } },
    });
    expect(inbound).toHaveLength(1);
    expect(outbound).toEqual([]);
    await runtime.queue([...inbound, ...outbound, ...unsupported]);
    expect(delivered).toEqual([{
      kind: 'bearer', url: watch.url, body: expect.any(String), key: senderKey,
    }]);
    const timestamp = new Date(at).toISOString();
    const envelope = { eventId: expect.stringMatching(/^evt_/), name: 'message.activity', timestamp, cursor: null };
    const data = { connectionId: watch.connectionId, conversationId, author: conversationId, timestamp };
    expect(delivered.map(request => JSON.parse(request.body))).toEqual([
      { ...envelope, type: 'message.received', data: { ...data, messageId: 'canary-received', type: 'text/plain', direction: 'inbound',
        preview: 'Unicode callback 東京', previewTruncated: false } },
    ]);

    bindings.WEBHOOK_MANAGED_CANARY_GRANT_ID = watch.owner.grantId;
    await runtime.restart();
    expect((await watch.subscribe()).structuredContent.data).toMatchObject({
      subscriptionId: id, filter: { events: ['message.received', 'message.sent'] },
    });
    expect(await activation()).toBe(firstActivated);
    await runtime.queue(await watch.emit(true, { id: 'canary-converted' }));
    expect(delivered.at(-1)).toMatchObject({
      kind: 'managed', key: senderKey, headers: { 'webhook-signature': expect.stringMatching(/^v1,/) },
    });
    expect(JSON.parse(delivered.at(-1)!.body)).toMatchObject({
      type: 'message.sent', data: { direction: 'outbound', messageId: 'canary-converted', text: 'Unicode callback 東京' },
    });
  } finally {
    await runtime.runtime.dispose();
  }
});

it.each([
  { event: 'message.received', messageId: 'canary-inbound', direction: 'inbound' },
  { event: 'message.sent', messageId: 'canary-outbound', direction: 'outbound' },
] as const)('selects and identifies only $event for a bearer-only callback', async ({ event, messageId, direction }) => {
  const delivered: DeliveryRequest[] = [];
  const runtime = await eventRuntime(async request => {
    delivered.push(await request.json<DeliveryRequest>());
    return Response.json({ status: 200, body: '' });
  }, '9999', { WEBHOOK_ROUTINE_HOST: host, WEBHOOK_MANAGED_CANARY_GRANT_ID: 'different-grant' });
  try {
    const watch = await subscription(runtime);
    expect((await watch.subscribe({ senderKey }, null, [event])).isError).toBeFalsy();
    const inbound = await watch.emit(false, { id: 'canary-inbound' });
    const outbound = await watch.emit(true, { id: 'canary-outbound' });
    await runtime.queue([...inbound, ...outbound]);
    expect(delivered.map(({ body }) => JSON.parse(body))).toEqual([
      expect.objectContaining({ name: 'message.activity', type: event, data: expect.objectContaining({ messageId, direction }) }),
    ]);
  } finally {
    await runtime.runtime.dispose();
  }
});

it('delivers only outgoing previews for all in bearer-only mode', async () => {
  const delivered: DeliveryRequest[] = [];
  const runtime = await eventRuntime(async request => {
    delivered.push(await request.json<DeliveryRequest>());
    return Response.json({ status: 200, body: '' });
  }, '9999', { WEBHOOK_ROUTINE_HOST: host, WEBHOOK_MANAGED_CANARY_GRANT_ID: 'different-grant' });
  try {
    const watch = await subscription(runtime, 'all-bearer@example.test', 'all');
    expect(await watch.subscribe({ senderKey })).toMatchObject({ structuredContent: { data: {
      filter: { connectionId: watch.connectionId, conversationIds: 'all', events: ['message.sent'] },
    } } });
    const inbound = await watch.emit(false, { id: 'all-bearer-inbound' });
    const outbound = await watch.emit(true, {
      id: 'all-bearer-outbound', content: { text: '✓'.repeat(2001) },
    });
    await runtime.queue([...inbound, ...outbound]);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].key).toBe(senderKey);
    expect(JSON.parse(delivered[0].body)).toMatchObject({
      name: 'message.activity', type: 'message.sent', data: {
        messageId: 'all-bearer-outbound', direction: 'outbound', preview: '✓'.repeat(2000), previewTruncated: true,
      },
    });
    expect(JSON.parse(delivered[0].body).data).not.toHaveProperty('text');
  } finally {
    await runtime.runtime.dispose();
  }
});
