import { createHmac, randomBytes } from 'node:crypto';
import { Webhook, WebhookVerificationError } from 'standardwebhooks';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { decryptToken } from '../src/lib/crypto';
import { eventRuntime } from './helpers/mcp-events-runtime';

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

async function subscription(runtime = fixture) {
  const owner = await runtime.issue({ email: crypto.randomUUID() + '@example.test' });
  const connectionId = owner.connections[0];
  const hook = await runtime.webhook(connectionId);
  const url = 'https://' + host + '/automations/webhook/' + crypto.randomUUID();
  return {
    owner,
    async subscribe(keys: { signingKey?: string | null; senderKey?: string | null } = {}, ttlMs: number | null = null) {
      const { body } = await runtime.rpc(owner.accessToken, 'tools/call', {
        name, arguments: { operation: 'subscribe', url, filter: { connectionId, conversationId }, ttlMs, ...keys },
      }, { 'Mcp-Name': name });
      return body.result;
    },
    async emit() {
      const id = crypto.randomUUID();
      const result = await runtime.fetch(hook.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        jsonapi: { version: '1.1' }, meta: { event: 'Message', instanceId: hook.instanceId },
        data: { type: 'message', id, attributes: { at: Date.now() + 100, encodingFormat: 'text/plain', body: { text: 'Unicode callback 東京' } },
          relationships: { author: { data: { type: 'chat', id: conversationId } } }, meta: { chat: conversationId, fromMe: false } },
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

it('honors Retry-After within the deadline and preserves bytes across a retry', async () => {
  const watch = await subscription();
  const id: string = (await watch.subscribe()).structuredContent.data.subscriptionId;
  try {
    const [job] = await watch.emit();
    await fixture.db.prepare('UPDATE webhook_destinations SET retry_safe = 1 WHERE id = (SELECT destination_id FROM event_subscriptions WHERE id = ?)')
      .bind(id).run();
    response = { status: 503, retryAfterMs: 120_000 };
    const start = Date.now();
    expect((await fixture.queue([job])).retryMessages).toHaveLength(1);
    const first = requests.at(-1) as DeliveryRequest;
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

it('keeps an excluded legacy watch unchanged and converts it in place when canary access is enabled', async () => {
  const bindings = { WEBHOOK_ROUTINE_HOST: host, WEBHOOK_MANAGED_CANARY_GRANT_ID: 'different-grant' };
  const delivered: unknown[] = [];
  const runtime = await eventRuntime(async request => {
    delivered.push(await request.json());
    return Response.json({ status: 200, body: '' });
  }, '9999', bindings);
  try {
    const watch = await subscription(runtime);
    const initial = await watch.subscribe({ senderKey });
    expect(initial.isError).toBeFalsy();
    const id: string = initial.structuredContent.data.subscriptionId;
    const activation = () => runtime.db.prepare('SELECT activated_at FROM event_subscriptions WHERE id = ?').bind(id).first('activated_at');
    const firstActivated = await activation();
    await runtime.queue(await watch.emit());
    expect(delivered).toEqual([{ kind: 'bearer', url: expect.any(String), body: expect.any(String), key: senderKey }]);

    bindings.WEBHOOK_MANAGED_CANARY_GRANT_ID = watch.owner.grantId;
    await runtime.restart();
    expect((await watch.subscribe()).structuredContent.data.subscriptionId).toBe(id);
    expect(await activation()).toBe(firstActivated);
    await runtime.queue(await watch.emit());
    expect(delivered.at(-1)).toMatchObject({
      kind: 'managed', key: senderKey, headers: { 'webhook-signature': expect.stringMatching(/^v1,/) },
    });
  } finally {
    await runtime.runtime.dispose();
  }
});
