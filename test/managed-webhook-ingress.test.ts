import { afterAll, beforeAll, expect, it } from 'vitest';
import { listEventSubscriptionDeliveries } from '../src/lib/event-subscriptions';
import { eventRuntime } from './helpers/mcp-events-runtime';

const host = 'managed-ingress.example.test';
const group = '5511999999999-1234@g.us';
const participant = '539012345678@lid';
const senderAlt = '5511888888888@s.whatsapp.net';
const nativeSecret = 'whsec_' + Buffer.alloc(32, 17).toString('base64');
const tool = 'manage_webhook_subscription';
let fixture: Awaited<ReturnType<typeof eventRuntime>>;
const callbacks: { body: string; kind?: string }[] = [];

beforeAll(async () => {
  fixture = await eventRuntime(async request => {
    const input = await request.json<{ body: string; kind?: string }>();
    const body = JSON.parse(input.body);
    if (body.type !== 'verification') callbacks.push(input);
    return Response.json({
      status: 202,
      body: body.type === 'verification' ? JSON.stringify({ challenge: body.challenge }) : '',
    });
  }, '9999', { WEBHOOK_ROUTINE_HOST: host });
});

afterAll(async () => {
  await fixture?.runtime.dispose();
});

type Filter = { conversationIds: string[]; keywords?: string[]; mentions?: string[] };

async function watch(scope: string | Filter, includeNative = false,
  keys: { signingKey: string | null; senderKey: string | null } = { signingKey: null, senderKey: null }) {
  const filter = typeof scope === 'string' ? { conversationIds: [scope] } : scope;
  const email = `managed-ingress-${crypto.randomUUID()}@example.test`;
  const owner = await fixture.issue({ email });
  const connectionId = owner.connections[0];
  const hook = await fixture.webhook(connectionId);
  const registration = await fixture.rpc(owner.accessToken, 'tools/call', {
    name: tool,
    arguments: {
      operation: 'subscribe',
      url: `https://${host}/automations/webhook/${crypto.randomUUID()}`,
      ...keys,
      filter: { connectionId, ...filter },
    },
  }, { 'Mcp-Name': tool });
  expect(registration.body).toMatchObject({
    result: { structuredContent: { data: { subscriptionId: expect.stringMatching(/^sub_/) } } },
  });
  const managedId: string = registration.body.result.structuredContent.data.subscriptionId;
  let nativeId: string | undefined;
  if (includeNative) {
    const native = await fixture.rpc(owner.accessToken, 'events/subscribe', {
      name: 'message.received',
      arguments: { connectionId, conversationId: filter.conversationIds[0] },
      delivery: { mode: 'webhook', url: 'https://native-ingress.example.test/events', secret: nativeSecret },
    });
    expect(native.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
    nativeId = native.body.result.id;
  }
  return { hook, connectionId, otherConnectionId: owner.connections[1], managedId, nativeId, userId: owner.userId, grantId: owner.grantId, email };
}

async function receive(
  hook: Awaited<ReturnType<typeof fixture.webhook>>,
  id: string,
  options: {
    event?: 'Message' | 'SendMessage';
    chat?: string;
    fromMe?: boolean;
    content?: Record<string, unknown>;
    format?: string;
    meta?: Record<string, unknown>;
    expectedStatus?: number;
  } = {},
) {
  const response = await fixture.fetch(hook.path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonapi: { version: '1.1' },
      meta: { event: options.event ?? 'Message', instanceId: hook.instanceId },
      data: {
        id,
        type: 'message',
        attributes: {
          at: Date.now() + 10,
          encodingFormat: options.format ?? 'text/plain',
          body: options.content ?? { text: 'Olá 👋' },
        },
        relationships: { author: { data: { type: 'chat', id: participant } } },
        meta: { chat: options.chat ?? group, fromMe: options.fromMe ?? false, senderAlt, ...options.meta },
      },
    }),
  });
  expect(response.status).toBe(options.expectedStatus ?? 202);
  return fixture.published.splice(0);
}

function delivery(subscriptionId: string | undefined, messageId: string) {
  expect(subscriptionId).toEqual(expect.any(String));
  return fixture.db.prepare(`SELECT d.body, d.state, d.result_code FROM event_deliveries d
    JOIN event_sources s ON s.id = d.source_id
    WHERE d.subscription_id = ? AND s.message_id = ?`).bind(subscriptionId ?? null, messageId)
    .first<{ body: string | null; state: string; result_code: string | null }>();
}

it('delivers either conversation only when the supplied keyword and mention lists match', async () => {
  const phone = '5511777777777';
  const scoped = await watch({ conversationIds: [group, senderAlt], keywords: ['invoice', 'café+'], mentions: [phone, participant] });
  const matched = { content: { text: 'Your INVOICE' }, meta: { mentions: [participant] } };

  for (const fromMe of [false, true]) {
    const direction = fromMe ? 'outbound' : 'inbound';
    const cases = [
      { id: 'wrong-conversation', options: { ...matched, chat: '1234@g.us' } },
      { id: 'wrong-keyword', options: { ...matched, content: { text: 'CAFE+' } } },
      { id: 'literal-mention', options: { ...matched, content: { text: 'INVOICE @bot' }, meta: { quotedId: 'a-mention-in-a-quote' } } },
      { id: 'wrong-mention', options: { ...matched, meta: { mentions: ['999999@lid'] } } },
      { id: 'missing-punctuation', options: { ...matched, content: { text: 'café' } } },
      { id: 'textless-attachment', options: { ...matched, format: 'audio/ogg', content: { media: { fileSize: 42 } } } },
    ];
    for (const { id, options } of cases) {
      const messageId = `${direction}-${id}`;
      expect(await receive(scoped.hook, messageId, { ...options, fromMe }), messageId).toEqual([]);
      expect(await delivery(scoped.managedId, messageId), messageId).toBeNull();
    }
  }

  const caption = '🌱'.repeat(2005) + ' CAFE\u0301+';
  const first = await receive(scoped.hook, 'matching-caption', {
    format: 'application/pdf',
    content: { text: caption, media: { fileSize: 20 } },
    meta: { mentions: [`${phone}@s.whatsapp.net`] },
  });
  const api = await receive(scoped.hook, 'matching-api', {
    ...matched, event: 'SendMessage', fromMe: true, chat: participant,
    meta: { ...matched.meta, recipientAlt: senderAlt },
  });
  expect(first).toHaveLength(1);
  expect(api).toHaveLength(1);
  expect(await receive(scoped.hook, 'matching-api', {
    ...matched, fromMe: true, chat: participant, meta: { ...matched.meta, recipientAlt: senderAlt },
  })).toEqual([]);

  const foreign = await fixture.issue({ email: 'managed-ingress-filter-foreign@example.test' });
  const foreignHook = await fixture.webhook(foreign.connections[0]);
  expect(await receive(foreignHook, 'matching-other-owner', matched)).toEqual([]);
  expect(await receive(await fixture.webhook(scoped.otherConnectionId), 'matching-other-connection', matched)).toEqual([]);

  const firstCallback = callbacks.length;
  await fixture.queue([...first, ...api]);
  expect(callbacks.slice(firstCallback).map(callback => JSON.parse(callback.body))).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'message.received', data: expect.objectContaining({ messageId: 'matching-caption', text: caption }) }),
    expect.objectContaining({ name: 'message.sent', data: expect.objectContaining({ messageId: 'matching-api', direction: 'outbound' }) }),
  ]));
  expect(callbacks).toHaveLength(firstCallback + 2);
  expect(await delivery(scoped.managedId, 'matching-caption')).toMatchObject({ body: null, state: 'accepted' });
  expect(await delivery(scoped.managedId, 'matching-api')).toMatchObject({ body: null, state: 'accepted' });
});

it('keeps native delivery independent of a managed keyword filter', async () => {
  const { hook, managedId, nativeId } = await watch({ conversationIds: [group], keywords: ['@bot'] }, true);
  const jobs = await receive(hook, 'native-only');
  expect(jobs).toHaveLength(1);
  expect(await delivery(managedId, 'native-only')).toBeNull();
  expect(JSON.parse((await delivery(nativeId, 'native-only'))?.body ?? '{}')).toMatchObject({
    name: 'message.received', data: { preview: 'Olá 👋' },
  });
  expect(await receive(hook, 'managed-and-native', { content: { text: 'Olá @BOT' } })).toHaveLength(2);
  expect(await delivery(managedId, 'managed-and-native')).toMatchObject({ state: 'pending' });
});

it('matches mention-only subscriptions against structured mention metadata', async () => {
  const { hook, managedId } = await watch({ conversationIds: [group], mentions: [participant] });
  expect(await receive(hook, 'author-not-mention')).toEqual([]);
  expect(await delivery(managedId, 'author-not-mention')).toBeNull();
  expect(await receive(hook, 'actual-mention', { meta: { mentions: [participant] } })).toHaveLength(1);
});

it('keeps group author aliases separate and sends full text only to the managed subscription', async () => {
  const { hook, connectionId, managedId, nativeId } = await watch(group, true);
  const caption = 'Olá 👋'.repeat(600);
  const jobs = await receive(hook, 'inbound-long', {
    format: 'application/pdf',
    content: { text: caption, media: { fileName: 'fixture.pdf', fileSize: 81, url: 'https://private.example.test' } },
    meta: { quotedId: 'quoted-message', mentions: [participant] },
  });
  expect(jobs).toHaveLength(2);
  const firstCallback = callbacks.length;
  await fixture.queue(jobs);
  const sent = callbacks.slice(firstCallback);
  expect(sent).toHaveLength(2);
  const managed = JSON.parse(sent.find(callback => callback.kind === 'managed')?.body ?? '{}');
  const native = JSON.parse(sent.find(callback => callback.kind === undefined)?.body ?? '{}');
  expect(managed).toMatchObject({
    name: 'message.received',
    type: 'message.received',
    data: {
      connectionId, conversationId: group, author: participant, senderAlt,
      direction: 'inbound', text: caption, quotedId: 'quoted-message', mentions: [participant],
      media: { mimeType: 'application/pdf', fileName: 'fixture.pdf', size: 81 },
    },
  });
  expect(JSON.stringify(managed)).not.toContain('private.example.test');
  const traceLine = (kind: string) => fixture.logs.find(line => line.includes(kind) && line.includes(managed.eventId));
  await expect.poll(() => traceLine('managed_webhook_attempt')).toBeDefined();
  const selection = JSON.parse(traceLine('managed_webhook_selection') ?? '{}');
  const attempt = JSON.parse(traceLine('managed_webhook_attempt') ?? '{}');
  expect(selection).toMatchObject({ occurredAt: Date.parse(managed.timestamp), published: 2 });
  expect(selection.publicationFinishedAt).toBeGreaterThanOrEqual(selection.selectedAt);
  expect(attempt.claimedAt).toBeGreaterThanOrEqual(selection.receivedAt);
  expect(attempt.respondedAt).toBeGreaterThanOrEqual(attempt.dispatchedAt);
  expect(fixture.logs.join(' ')).not.toContain(caption);
  expect(native).toMatchObject({ name: 'message.received', data: { previewTruncated: true } });
  expect([...native.data.preview]).toHaveLength(2000);
  expect(native.data).not.toHaveProperty('text');
  expect(await receive(hook, 'other-chat', { chat: senderAlt })).toHaveLength(0);
  for (const subscriptionId of [managedId, nativeId]) {
    expect(await delivery(subscriptionId, 'inbound-long')).toMatchObject({ body: null, state: 'accepted' });
  }
});

it('delivers device and API sends only to managed subscriptions and deduplicates the API echo', async () => {
  const { hook, managedId, nativeId } = await watch(group, true);
  expect(await receive(hook, 'own-device', { fromMe: true })).toHaveLength(1);
  expect(await receive(hook, 'own-api', { event: 'SendMessage', fromMe: true })).toHaveLength(1);
  expect(await receive(hook, 'own-api', { fromMe: true })).toHaveLength(0);
  expect(await receive(hook, 'invalid-api', { event: 'SendMessage' })).toHaveLength(0);
  for (const id of ['own-device', 'own-api']) {
    const outbound = JSON.parse((await delivery(managedId, id))?.body ?? '{}');
    expect(outbound).toMatchObject({ name: 'message.sent', type: 'message.sent', data: { direction: 'outbound', text: 'Olá 👋' } });
    expect(await delivery(nativeId, id)).toBeNull();
  }
  expect(JSON.parse((await delivery(managedId, 'own-api'))?.body ?? '{}').data.source).toBe('api');
});

it('retains an oversized managed failure without storing or queuing the full body', async () => {
  const { hook, managedId, nativeId, userId, connectionId } = await watch(group, true);
  expect(await receive(hook, 'oversized', { content: { text: 'é'.repeat(140_000) } })).toHaveLength(1);
  expect(await delivery(managedId, 'oversized')).toEqual({ body: null, state: 'failed', result_code: 'payload_too_large' });
  expect(await delivery(nativeId, 'oversized')).toMatchObject({ state: 'pending', body: expect.any(String) });
  const activity = await listEventSubscriptionDeliveries(fixture.db, { userId, connectionId }, managedId);
  expect(activity.deliveries).toEqual([expect.objectContaining({
    messageId: 'oversized', state: 'failed', result: 'payload_too_large', attempts: 0,
  })]);
});

it('matches the recipient alias on an own direct message without matching the sender alias', async () => {
  const { hook } = await watch(senderAlt);
  expect(await receive(hook, 'verified-inbound-sender-alias', { chat: participant })).toHaveLength(1);
  expect(await receive(hook, 'sender-alias', { chat: participant, fromMe: true })).toHaveLength(0);
  expect(await receive(hook, 'recipient-alias', {
    chat: participant,
    fromMe: true,
    meta: { recipientAlt: senderAlt },
  })).toHaveLength(1);
});

it('delivers group documents outside the native preview MIME allowlist and voice notes', async () => {
  const { hook, managedId, nativeId } = await watch(group, true);
  expect(await receive(hook, 'markdown', {
    format: 'text/markdown',
    content: { medias: [{ fileName: 'fixture.md', fileSize: 72 }], text: 'Group document' },
  })).toHaveLength(1);
  expect(await delivery(nativeId, 'markdown')).toBeNull();
  expect(JSON.parse((await delivery(managedId, 'markdown'))?.body ?? '{}')).toMatchObject({
    data: { type: 'text/markdown', text: 'Group document', media: { mimeType: 'text/markdown', fileName: 'fixture.md', size: 72 } },
  });
  expect(await receive(hook, 'voice-note', {
    format: 'audio/ogg',
    content: { media: { fileSize: 42 } },
  })).toHaveLength(2);
  expect(JSON.parse((await delivery(managedId, 'voice-note'))?.body ?? '{}')).toMatchObject({
    data: { type: 'audio/ogg', media: { mimeType: 'audio/ogg', size: 42 } },
  });
});

it('disables the destination on confirmed authorization loss and keeps it through a lookup outage', async () => {
  const { hook, managedId, grantId, email } = await watch(group, false, {
    signingKey: nativeSecret,
    senderKey: 'synthetic-managed-ingress-bearer',
  });
  const credentials = () => fixture.db.prepare(`SELECT d.delivery_enabled, d.encrypted_key, d.encrypted_signing_key
    FROM webhook_destinations d JOIN event_subscriptions s ON d.id = s.destination_id
    WHERE s.id = ?`).bind(managedId).first();
  expect(await receive(hook, 'pending-before-revoke')).toHaveLength(1);
  await fixture.fetch('/fixture/provider-failure?enabled');
  try {
    expect(await receive(hook, 'lookup-outage', { expectedStatus: 503 })).toHaveLength(0);
    expect(await credentials()).toMatchObject({
      delivery_enabled: 1, encrypted_key: expect.any(String), encrypted_signing_key: expect.any(String),
    });
  } finally {
    await fixture.fetch('/fixture/provider-failure');
  }
  const revoke = await fixture.fetch('/fixture/revoke?' + new URLSearchParams({
    grantId, providerUserId: encodeURIComponent(email),
  }));
  expect(revoke.status).toBe(200);
  expect(await receive(hook, 'after-revoke')).toHaveLength(0);
  expect(await credentials()).toEqual({ delivery_enabled: 0, encrypted_key: null, encrypted_signing_key: null });
  expect(await delivery(managedId, 'pending-before-revoke')).toMatchObject({ body: null, state: 'cancelled' });
});
