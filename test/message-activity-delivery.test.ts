import { afterAll, beforeAll, expect, it } from 'vitest';
import { eventRuntime } from './helpers/mcp-events-runtime';

const routineHost = 'activity-routine.example.test';
const group = '5511999999999-1234@g.us';
const phone = '5511888888888';
const directChat = '539012345678@lid';
const author = '537012345678@lid';
const mentionedPhone = '5511777777777';
const secret = 'whsec_' + Buffer.alloc(32, 17).toString('base64');
const tool = 'manage_webhook_subscription';
type Callback = { url: string; body: string; headers: Record<string, string> };
type ActivityArguments = {
  connectionId: string;
  conversationIds: string[] | 'all';
  keywords?: string[];
  mentions?: string[];
  events?: ('message.received' | 'message.sent')[];
};

const callbacks: Callback[] = [];
let fixture: Awaited<ReturnType<typeof eventRuntime>>;

beforeAll(async () => {
  fixture = await eventRuntime(async request => {
    const input = await request.json<Callback>();
    const event = JSON.parse(input.body);
    if (event.type !== 'verification') callbacks.push(input);
    return Response.json({
      status: 202,
      body: event.type === 'verification' ? JSON.stringify({ challenge: event.challenge }) : '',
    });
  }, '9999', { WEBHOOK_ROUTINE_HOST: routineHost });
});

afterAll(async () => {
  await fixture?.runtime.dispose();
});

function subscription(path: string, filter: ActivityArguments) {
  return {
    name: 'message.activity',
    arguments: filter,
    delivery: { mode: 'webhook', url: 'https://native-activity.example.test/' + path, secret },
  };
}

async function emit(
  hook: Awaited<ReturnType<typeof fixture.webhook>>,
  id: string,
  options: {
    event?: 'Message' | 'SendMessage';
    chat?: string;
    fromMe?: boolean;
    at?: number;
    text?: string;
    format?: string;
    attachment?: Record<string, unknown>;
    attachments?: Record<string, unknown>[];
    mentions?: string[];
    quotedMentions?: string[];
    senderAlt?: string;
    recipientAlt?: string;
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
          at: options.at ?? Date.now(),
          encodingFormat: options.format ?? 'text/plain',
          body: { text: options.text ?? 'Olá', media: options.attachment, medias: options.attachments },
        },
        relationships: {
          author: { data: { type: 'chat', id: author } },
          quoted: options.quotedMentions && { data: { type: 'message', id: 'quoted', meta: { mentions: options.quotedMentions } } },
        },
        meta: {
          chat: options.chat ?? group,
          fromMe: options.fromMe ?? false,
          mentions: options.mentions,
          senderAlt: options.senderAlt,
          recipientAlt: options.recipientAlt,
        },
      },
    }),
  });
  expect(response.status, id).toBe(202);
}

async function drain() {
  await fixture.queue(fixture.published.splice(0));
}

function eventsAt(url: string) {
  return callbacks.filter(callback => callback.url === url).map(callback => JSON.parse(callback.body));
}

it('renews all-conversation subscriptions with the same identity when sent is explicit or omitted', async () => {
  const owner = await fixture.issue({ email: 'all-renewal@example.test' });
  const filter = { connectionId: owner.connections[0], conversationIds: 'all' as const };
  const native = subscription('all-renewal', filter);
  const fallbackUrl = 'https://' + routineHost + '/automations/webhook/all-renewal';
  const fallback = (filter: ActivityArguments) => fixture.rpc(owner.accessToken, 'tools/call', {
    name: tool, arguments: { operation: 'subscribe', url: fallbackUrl, filter },
  }, { 'Mcp-Name': tool });
  const firstNative = await fixture.rpc(owner.accessToken, 'events/subscribe', native);
  expect(firstNative.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  const firstFallback = await fallback(filter);
  expect(firstFallback.body).toMatchObject({ result: { structuredContent: { data: {
    subscriptionId: expect.stringMatching(/^sub_/),
    filter: { ...filter, events: ['message.sent'] },
  } } } });
  const explicit: ActivityArguments = { ...filter, events: ['message.sent'] };
  const renewedNative = await fixture.rpc(owner.accessToken, 'events/subscribe', { ...native, arguments: explicit });
  expect(renewedNative.body.result.id).toBe(firstNative.body.result.id);
  const renewedFallback = await fallback(explicit);
  expect(renewedFallback.body.result.structuredContent.data.subscriptionId)
    .toBe(firstFallback.body.result.structuredContent.data.subscriptionId);
});

it('starts fallback coverage when the subscription is activated and keeps it across an active renewal', async () => {
  const owner = await fixture.issue({ email: 'all-activation@example.test' });
  const connectionId = owner.connections[0];
  const hook = await fixture.webhook(connectionId);
  const url = 'https://' + routineHost + '/automations/webhook/all-activation';
  const subscribe = () => fixture.rpc(owner.accessToken, 'tools/call', {
    name: tool, arguments: { operation: 'subscribe', url, filter: { connectionId, conversationIds: 'all' } },
  }, { 'Mcp-Name': tool });

  // A delayed observation may have occurred after the application clock was sampled
  // but before storage made the subscription active.
  const beforeActivation = Date.now() - 1;
  await fixture.clock(beforeActivation - 1_000);
  try {
    const created = await subscribe();
    expect(created.body.result.structuredContent.data.subscriptionId).toMatch(/^sub_/);
    const duringCoverage = Date.now();
    await fixture.clock(duringCoverage + 1_000);
    const renewed = await subscribe();
    expect(renewed.body.result.structuredContent.data.subscriptionId)
      .toBe(created.body.result.structuredContent.data.subscriptionId);

    await emit(hook, 'before-fallback-activation', { fromMe: true, at: beforeActivation });
    await emit(hook, 'before-fallback-renewal', { fromMe: true, at: duringCoverage });
    await drain();

    expect(eventsAt(url).map(event => event.data.messageId)).toEqual(['before-fallback-renewal']);
  } finally {
    await fixture.clock();
  }
});

it('delivers only new outgoing individual and group messages that match the content filters', async () => {
  const owner = await fixture.issue();
  const other = await fixture.issue({ email: 'all-coverage-other@example.test' });
  const [connectionId, secondConnectionId] = owner.connections;
  const hook = await fixture.webhook(connectionId);
  const filter = { connectionId, conversationIds: 'all' as const, keywords: ['invoice'], mentions: [mentionedPhone] };
  const native = subscription('all-coverage', filter);
  const fallbackUrl = 'https://' + routineHost + '/automations/webhook/all-coverage';
  const nativeResult = await fixture.rpc(owner.accessToken, 'events/subscribe', native);
  expect(nativeResult.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  const fallback = await fixture.rpc(owner.accessToken, 'tools/call', {
    name: tool, arguments: { operation: 'subscribe', url: fallbackUrl, filter },
  }, { 'Mcp-Name': tool });
  expect(fallback.body).toMatchObject({ result: { structuredContent: { data: {
    filter: { ...filter, events: ['message.sent'] },
  } } } });

  const outgoing = { fromMe: true, text: 'Invoice 42', mentions: [mentionedPhone + ':2@s.whatsapp.net'] };
  const eligible = [
    { id: 'new-number', chat: phone },
    { id: 'phone-jid', chat: phone + ':3@s.whatsapp.net' },
    { id: 'lid', chat: directChat },
    { id: 'group', chat: group },
  ];
  for (const { id, chat } of eligible) {
    await emit(hook, id, { ...outgoing, chat, ...(id === 'lid' && { event: 'SendMessage' }) });
  }
  for (const chat of ['status@broadcast', '12345@broadcast', '12345@newsletter', '12345@lid.invalid', '12345@g.us\n', 'all']) {
    await emit(hook, 'excluded-' + chat.trim(), { ...outgoing, chat, recipientAlt: phone + '@s.whatsapp.net' });
  }
  await emit(hook, 'incoming', { ...outgoing, fromMe: false });
  await emit(hook, 'old', { ...outgoing, at: Date.now() - 60_000 });
  await emit(hook, 'wrong-keyword', { ...outgoing, text: 'receipt' });
  await emit(hook, 'typed-mention', { ...outgoing, text: 'Invoice @' + mentionedPhone, mentions: undefined });
  await emit(await fixture.webhook(secondConnectionId), 'other-owned-connection', outgoing);
  await emit(await fixture.webhook(other.connections[0]), 'foreign-connection', outgoing);
  await drain();

  const nativeEvents = eventsAt(native.delivery.url);
  const fallbackEvents = eventsAt(fallbackUrl);
  const expectedIds = eligible.map(({ id }) => id).sort();
  expect(nativeEvents.map(event => event.data.messageId).sort()).toEqual(expectedIds);
  expect(fallbackEvents.map(event => event.data.messageId).sort()).toEqual(expectedIds);
  for (const { id, chat } of eligible) {
    const event = nativeEvents.find(event => event.data.messageId === id);
    expect(event).toMatchObject({
      name: 'message.activity',
      data: { connectionId, conversationId: chat, direction: 'outbound', event: 'message.sent', text: outgoing.text },
    });
    const { event: type, ...data } = event.data;
    expect(fallbackEvents.find(event => event.data.messageId === id)).toEqual({
      name: event.name, type, data, eventId: event.eventId, timestamp: event.timestamp, cursor: null,
    });
  }
});

it.each(['MCP Events', 'managed webhook'])('keeps overlapping %s subscriptions independent at the same URL', async mode => {
  const owner = await fixture.issue();
  const connectionId = owner.connections[1];
  const filter = { connectionId, conversationIds: 'all' as const };
  const native = subscription('all-overlap', filter);
  const isNative = mode === 'MCP Events';
  const url = isNative ? native.delivery.url : 'https://' + routineHost + '/automations/webhook/all-overlap';
  async function register(filter: ActivityArguments) {
    if (isNative) {
      const { body } = await fixture.rpc(owner.accessToken, 'events/subscribe', { ...native, arguments: filter });
      return body.result?.id as string | undefined;
    }
    const { body } = await fixture.rpc(owner.accessToken, 'tools/call', {
      name: tool, arguments: { operation: 'subscribe', url, filter },
    }, { 'Mcp-Name': tool });
    return body.result?.structuredContent?.data.subscriptionId as string | undefined;
  }
  const allId = await register(filter);
  const listId = await register({ connectionId, conversationIds: [group] });
  expect(allId).toMatch(/^sub_/);
  expect(listId).toMatch(/^sub_/);
  expect(allId).not.toBe(listId);

  const hook = await fixture.webhook(connectionId);
  const sharedId = 'shared-send-' + mode;
  await emit(hook, sharedId, { fromMe: true, event: 'SendMessage' });
  await emit(hook, sharedId, { fromMe: true });
  await drain();
  const shared = callbacks.filter(callback => callback.url === url);
  expect(shared.map(callback => new Headers(callback.headers).get('X-MCP-Subscription-Id')).sort())
    .toEqual([allId, listId].sort());
  const sharedEvents = eventsAt(url);
  expect(sharedEvents.map(event => event.data.messageId)).toEqual([sharedId, sharedId]);
  expect(sharedEvents[0].eventId).toBe(sharedEvents[1].eventId);

  const panelPath = '/connections/api/connections/' + connectionId + '/subscriptions';
  expect(await (await fixture.fetch(panelPath + '/' + allId)).json()).toMatchObject({
    subscription: { id: allId, state: 'active', conversationIds: 'all' },
  });
  expect((await fixture.fetch(panelPath + '/' + allId, { method: 'DELETE' })).status).toBe(200);
  expect(await register({ ...filter, events: ['message.sent'] })).toBeUndefined();
  expect(await (await fixture.fetch(panelPath + '/' + allId)).json()).toMatchObject({
    subscription: { id: allId, conversationIds: 'all', state: 'cancelled' },
  });

  const nextId = 'after-stop-' + mode;
  await emit(hook, nextId, { fromMe: true });
  await drain();
  const afterStop = callbacks.filter(callback => callback.url === url).slice(2);
  expect(afterStop.map(callback => [new Headers(callback.headers).get('X-MCP-Subscription-Id'), JSON.parse(callback.body).data.messageId]))
    .toEqual([[listId, nextId]]);
  expect((await fixture.fetch(panelPath + '/' + listId, { method: 'DELETE' })).status).toBe(200);
});

it('rechecks authorization and expiry on pending all-conversation deliveries', async () => {
  const email = 'all-lifecycle@example.test';
  const owner = await fixture.issue({ email });
  const revokedOwner = await fixture.issue({ email, clientId: owner.clientId });
  const connectionId = owner.connections[0];
  const filter = { connectionId, conversationIds: 'all' as const };
  const native = subscription('all-expired', filter);
  const fallbackUrl = 'https://' + routineHost + '/automations/webhook/all-revoked';
  const start = Date.now() + 1_000;
  try {
    await fixture.clock(start);
    const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', { ...native, ttlMs: 60_000 });
    expect(registered.body.result).toMatchObject({ id: expect.stringMatching(/^sub_/) });
    const fallback = await fixture.rpc(revokedOwner.accessToken, 'tools/call', {
      name: tool, arguments: { operation: 'subscribe', url: fallbackUrl, filter },
    }, { 'Mcp-Name': tool });
    expect(fallback.body.result.structuredContent.data.subscriptionId).toMatch(/^sub_/);
    const hook = await fixture.webhook(connectionId);
    await emit(hook, 'all-awaiting-delivery', { fromMe: true, at: start });
    expect(fixture.published).toHaveLength(2);

    await fixture.clock(start + 60_001);
    const revoked = await fixture.fetch('/fixture/revoke?' + new URLSearchParams({
      grantId: revokedOwner.grantId, providerUserId: encodeURIComponent(email),
    }));
    expect(revoked.status).toBe(200);
    await drain();
    expect(eventsAt(native.delivery.url)).toEqual([]);
    expect(eventsAt(fallbackUrl)).toEqual([]);

    await emit(hook, 'all-after-lifecycle', { fromMe: true, at: start + 60_001 });
    expect(fixture.published).toEqual([]);
  } finally {
    await fixture.clock();
  }
});

it('delivers the same full text and metadata as the webhook across groups and direct chats', async () => {
  const owner = await fixture.issue({ email: 'activity-parity@example.test' });
  const connectionId = owner.connections[0];
  const hook = await fixture.webhook(connectionId);
  const filter = {
    connectionId,
    conversationIds: [group, phone + '@s.whatsapp.net'],
    keywords: ['invoice', 'café+'],
    mentions: [author, mentionedPhone],
  };
  const native = subscription('parity', filter);
  const fallbackUrl = 'https://' + routineHost + '/automations/webhook/activity-parity';
  const fallback = await fixture.rpc(owner.accessToken, 'tools/call', {
    name: tool,
    arguments: { operation: 'subscribe', url: fallbackUrl, filter },
  }, { 'Mcp-Name': tool });
  expect(fallback.body).toMatchObject({ result: { structuredContent: { data: { subscriptionId: expect.stringMatching(/^sub_/) } } } });
  const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', native);
  expect(registered.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });

  await emit(hook, 'wrong-group', { chat: '1234@g.us', senderAlt: phone + '@s.whatsapp.net', text: 'Invoice', mentions: [author] });
  await emit(hook, 'wrong-accent', { text: 'CAFE+', mentions: [author] });
  await emit(hook, 'missing-literal-plus', { text: 'CAFE\u0301', mentions: [author] });
  await emit(hook, 'typed-mention', { text: 'Invoice @' + mentionedPhone });
  await emit(hook, 'quoted-mention', { text: 'Invoice', quotedMentions: [author] });
  await emit(hook, 'wrong-mention', { text: 'Invoice', mentions: ['999999@lid'] });
  await emit(hook, 'wrong-direction-for-api', { event: 'SendMessage', text: 'Invoice', mentions: [author] });

  const caption = '🌱'.repeat(2000) + '🌵 CAFE\u0301+';
  const captionAt = Date.now();
  await emit(hook, 'group-caption', {
    text: caption,
    at: captionAt,
    format: 'application/zip',
    attachments: [
      { fileName: 'fixture.zip', fileSize: 20, url: 'https://files.example.test/private' },
      { encodingFormat: 'image/jpeg', fileName: 'foto.jpg', fileSize: 10, content: 'private bytes' },
    ],
    mentions: [mentionedPhone + ':2@s.whatsapp.net'],
    quotedMentions: [author],
  });
  await emit(hook, 'direct-incoming', {
    chat: directChat, text: 'INVOICE', mentions: [author], senderAlt: phone + ':3@s.whatsapp.net',
    attachment: { fileName: 'invoice.txt', fileSize: 7 },
  });
  await emit(hook, 'group-device-send', { text: 'Invoice', mentions: [author], fromMe: true });
  const directSend = { chat: directChat, text: 'Invoice', mentions: [author], fromMe: true, recipientAlt: phone + '@s.whatsapp.net' };
  await emit(hook, 'direct-api-send', { ...directSend, event: 'SendMessage' });
  await emit(hook, 'direct-api-send', directSend);
  await drain();

  const nativeEvents = eventsAt(native.delivery.url);
  const fallbackEvents = eventsAt(fallbackUrl);
  const expectedIds = ['direct-api-send', 'direct-incoming', 'group-caption', 'group-device-send'];
  expect(nativeEvents.map(event => event.data.messageId).sort()).toEqual(expectedIds);
  expect(fallbackEvents.map(event => event.data.messageId).sort()).toEqual(expectedIds);
  expect(nativeEvents.find(event => event.data.messageId === 'group-caption')).toEqual({
    eventId: expect.stringMatching(/^evt_/),
    name: 'message.activity',
    timestamp: new Date(captionAt).toISOString(),
    data: {
      event: 'message.received', direction: 'inbound', connectionId, conversationId: group,
      messageId: 'group-caption', author, timestamp: new Date(captionAt).toISOString(), type: 'application/zip',
      text: caption, mentions: [mentionedPhone + ':2@s.whatsapp.net'], quotedId: 'quoted',
      media: { mimeType: 'application/zip', fileName: 'fixture.zip', size: 20 },
      attachments: [
        { mimeType: 'application/zip', fileName: 'fixture.zip', size: 20 },
        { mimeType: 'image/jpeg', fileName: 'foto.jpg', size: 10 },
      ],
    },
    cursor: null,
  });
  expect(nativeEvents.find(event => event.data.messageId === 'direct-api-send')).toMatchObject({
    name: 'message.activity',
    data: { event: 'message.sent', direction: 'outbound', conversationId: directChat, text: 'Invoice',
      recipientAlt: phone + '@s.whatsapp.net', source: 'api' },
  });
  expect(nativeEvents.find(event => event.data.messageId === 'direct-incoming')).toMatchObject({
    data: { senderAlt: phone + ':3@s.whatsapp.net', media: { mimeType: 'text/plain', fileName: 'invoice.txt', size: 7 } },
  });
  for (const nativeEvent of nativeEvents) {
    const { event, ...data } = nativeEvent.data;
    expect(fallbackEvents.find(received => received.data.messageId === data.messageId)).toEqual({
      eventId: nativeEvent.eventId, name: 'message.activity', type: event, timestamp: nativeEvent.timestamp, data, cursor: null,
    });
  }
});

it('advertises the full message data contract in events/list', async () => {
  const owner = await fixture.issue({ email: 'activity-discovery@example.test' });
  const { body } = await fixture.rpc(owner.accessToken, 'events/list');
  expect(body.result.events.map((event: { name: string }) => event.name)).toEqual(['message.activity']);
  const { description, payloadSchema } = body.result.events[0];
  expect(description).toContain('256 KiB');
  expect(payloadSchema).toMatchObject({
    type: 'object',
    required: expect.arrayContaining(['event', 'direction', 'text']),
    additionalProperties: false,
    properties: {
      event: { type: 'string', enum: ['message.received', 'message.sent'] },
      direction: { type: 'string', enum: ['inbound', 'outbound'] },
      text: { type: 'string' },
      senderAlt: { type: 'string', maxLength: 200 },
      recipientAlt: { type: 'string', maxLength: 200 },
      quotedId: { type: 'string', maxLength: 200 },
      mentions: { type: 'array', items: { type: 'string', maxLength: 200 } },
      source: { type: 'string', enum: ['api'] },
      media: { type: 'object', additionalProperties: false },
      attachments: { type: 'array', minItems: 2, items: { type: 'object', additionalProperties: false } },
    },
  });
  expect(payloadSchema.properties.attachments.items).toEqual(payloadSchema.properties.media);
  expect(payloadSchema.properties.text).not.toHaveProperty('maxLength');
  expect(payloadSchema.properties).not.toHaveProperty('preview');
  expect(payloadSchema.properties).not.toHaveProperty('previewTruncated');
});

it('advertises the same message filters in both catalogs', async () => {
  const owner = await fixture.issue();
  const tools = await fixture.rpc(owner.accessToken, 'tools/list');
  const events = await fixture.rpc(owner.accessToken, 'events/list');
  const { inputSchema, description } = tools.body.result.tools.find((entry: { name: string }) => entry.name === tool);
  expect(description).toMatch(/"all".*message.sent/);
  expect(events.body.result.events[0].description).toMatch(/"all".*message.sent/);
  const subscribe = (inputSchema.oneOf ?? inputSchema.anyOf).find(
    (entry: { properties: { operation: { const: string } } }) => entry.properties.operation.const === 'subscribe',
  );
  const { $schema, ...native } = events.body.result.events[0].inputSchema;
  expect(subscribe.properties.filter).toEqual(native);
  const pattern = new RegExp(native.properties.keywords.items.pattern);
  expect(pattern.test(' ' + '🌱'.repeat(100) + ' ')).toBe(true);
  expect(pattern.test('🌱'.repeat(101))).toBe(false);
  expect(pattern.test('   ')).toBe(false);
  const [conversationList, all] = native.properties.conversationIds.anyOf;
  expect(all).toMatchObject({ type: 'string', const: 'all' });
  expect(native.allOf).toContainEqual({
    if: { properties: { conversationIds: { const: 'all' } } },
    then: { properties: { events: { const: ['message.sent'] } } },
  });
  expect(native.properties.events.description).toMatch(/"all".*omit events.*message.sent.*both directions/);
  expect(native.properties.events.description).toMatch(/bearer-only webhooks monitor incoming messages for a conversation list/);
  const conversations = new RegExp(conversationList.items.pattern);
  const mentions = new RegExp(native.properties.mentions.items.pattern);
  expect(conversations.test(' 1234@g.us ')).toBe(true);
  expect(mentions.test(' ' + '1'.repeat(200) + ' ')).toBe(true);
  expect(mentions.test('1'.repeat(201))).toBe(false);
});

it('rejects incompatible directions and requires an explicit owned connection for all', async () => {
  const owner = await fixture.issue();
  const foreign = await fixture.issue({ email: 'all-registration-other@example.test' });
  const readless = await fixture.issue({ scope: 'mcp:write' });
  const filter = { connectionId: owner.connections[0], conversationIds: 'all' as const };
  const native = subscription('all-invalid', filter);
  const fallbackUrl = 'https://' + routineHost + '/automations/webhook/all-invalid';
  for (const invalid of [
    { ...filter, events: ['message.received'] },
    { ...filter, events: ['message.sent', 'message.received'] },
    { ...filter, events: [] },
    { ...filter, events: ['message.sent', 'message.sent'] },
    { ...filter, events: ['message.send'] },
    { ...filter, conversationIds: ['all', phone] },
    { ...filter, connectionId: undefined },
    { ...filter, connectionId: foreign.connections[0] },
  ]) {
    const nativeResult = await fixture.rpc(owner.accessToken, 'events/subscribe', { ...native, arguments: invalid });
    expect(nativeResult.body.error).toMatchObject({ code: -32602 });
    const fallback = await fixture.rpc(owner.accessToken, 'tools/call', {
      name: tool, arguments: { operation: 'subscribe', url: fallbackUrl, filter: invalid },
    }, { 'Mcp-Name': tool });
    expect(fallback.body.result.isError).toBe(true);
  }
  const blocked = await fixture.rpc(readless.accessToken, 'events/subscribe', native);
  expect(blocked.body.error).toMatchObject({ code: -32003 });
  const catalog = await fixture.rpc(readless.accessToken, 'tools/list');
  expect(catalog.body.result.tools).not.toContainEqual(expect.objectContaining({ name: tool }));
});

it('delivers exactly 256 KiB and records an oversized native notification without sending it', async () => {
  const owner = await fixture.issue();
  const connectionId = owner.connections[0];
  const hook = await fixture.webhook(connectionId);
  const native = subscription('size-boundary', { connectionId, conversationIds: [group] });
  const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', native);
  expect(registered.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  const nativeCallbacks = () => callbacks.filter(callback => callback.url === native.delivery.url);

  await emit(hook, 'boundary-probe', { text: '' });
  await drain();
  expect(nativeCallbacks()).toHaveLength(1);
  const limit = 256 * 1024;
  const remaining = limit - Buffer.byteLength(nativeCallbacks()[0].body);
  // The IDs have the same length. Each emoji and escaped quote add six bytes to the serialized envelope.
  const text = '🌱"'.repeat(Math.floor(remaining / 6)) + 'x'.repeat(remaining % 6);
  await emit(hook, 'boundary-above', { text: text + 'x' });
  expect(fixture.published).toHaveLength(0);
  await drain();
  expect(nativeCallbacks()).toHaveLength(1);

  await emit(hook, 'boundary-exact', { text });
  await drain();
  expect(nativeCallbacks()).toHaveLength(2);
  const delivered = nativeCallbacks()[1].body;
  expect(Buffer.byteLength(delivered)).toBe(limit);
  expect(JSON.parse(delivered).data.text === text).toBe(true);

  const activity = await fixture.fetch(`/api/connections/${connectionId}/subscriptions/${registered.body.result.id}`);
  expect(activity.status).toBe(200);
  expect(await activity.json()).toMatchObject({
    deliveries: expect.arrayContaining([
      expect.objectContaining({ messageId: 'boundary-exact', state: 'accepted', attempts: 1 }),
      expect.objectContaining({ messageId: 'boundary-above', state: 'failed', result: 'payload_too_large', attempts: 0 }),
    ]),
  });
});

it('selects only the requested direction without requiring keywords or mentions', async () => {
  const owner = await fixture.issue({ email: 'activity-direction@example.test' });
  const hook = await fixture.webhook(owner.connections[0]);
  const receiveOnly = subscription('direction-inbound', { connectionId: owner.connections[0], conversationIds: [group], events: ['message.received'] });
  const sendOnly = subscription('direction-outbound', { connectionId: owner.connections[0], conversationIds: [group], events: ['message.sent'] });
  for (const input of [receiveOnly, sendOnly]) {
    const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', input);
    expect(registered.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  }

  await emit(hook, 'direction-inbound');
  await emit(hook, 'direction-outbound', { fromMe: true });
  await emit(hook, 'direction-wrong-conversation', { chat: '1234@g.us', fromMe: true });
  await drain();

  expect(eventsAt(receiveOnly.delivery.url).map(event => event.data)).toEqual([
    expect.objectContaining({ messageId: 'direction-inbound', event: 'message.received', direction: 'inbound' }),
  ]);
  expect(eventsAt(sendOnly.delivery.url).map(event => event.data)).toEqual([
    expect.objectContaining({ messageId: 'direction-outbound', event: 'message.sent', direction: 'outbound' }),
  ]);
});

it('starts replacement coverage at activation and excludes messages from the gap', async () => {
  const owner = await fixture.issue({ email: 'activity-gap@example.test' });
  const hook = await fixture.webhook(owner.connections[0]);
  const native = subscription('replacement', { connectionId: owner.connections[0], conversationIds: [group] });
  const original = await fixture.rpc(owner.accessToken, 'events/subscribe', native);
  expect(original.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  const cancelled = await fixture.rpc(owner.accessToken, 'events/unsubscribe', {
    name: native.name, arguments: native.arguments, delivery: { mode: 'webhook', url: native.delivery.url },
  });
  expect(cancelled.body).toMatchObject({ result: expect.any(Object) });

  const gapAt = Date.now() - 1;
  await emit(hook, 'gap-observed', { at: gapAt });
  try {
    await fixture.clock(gapAt);
    const replacement = await fixture.rpc(owner.accessToken, 'events/subscribe', native);
    expect(replacement.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });

    await emit(hook, 'gap-observed');
    await emit(hook, 'gap-delayed', { at: gapAt });
    await emit(hook, 'after-replacement');
    await drain();

    expect(eventsAt(native.delivery.url).map(event => event.data.messageId)).toEqual(['after-replacement']);
  } finally {
    await fixture.clock();
  }
});

it('publishes only the matching subscription still active when fanout is stored', async () => {
  const owner = await fixture.issue({ email: 'activity-fanout-expiry@example.test' });
  const hook = await fixture.webhook(owner.connections[0]);
  const filter = { connectionId: owner.connections[0], conversationIds: [group] };
  const expired = subscription('expired-at-fanout', filter);
  const control = subscription('active-at-fanout', filter);
  const ingressAt = Date.now() - 1_000;
  const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', expired);
  expect(registered.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  expect((await fixture.rpc(owner.accessToken, 'events/subscribe', control)).body)
    .toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  const expiresAt = Date.now();
  await fixture.db.prepare('UPDATE event_subscriptions SET expires_at = ? WHERE id = ?')
    .bind(expiresAt, registered.body.result.id).run();

  try {
    await fixture.clock(ingressAt);
    await emit(hook, 'matching-at-fanout', { at: expiresAt });
    expect(fixture.published).toHaveLength(1);
    await drain();
    expect(eventsAt(expired.delivery.url)).toEqual([]);
    expect(eventsAt(control.delivery.url).map(event => event.data.messageId)).toEqual(['matching-at-fanout']);
  } finally {
    await fixture.clock();
  }
});

it('renews and cancels equivalent keywords on both paths when case normalization expands past 100 points', async () => {
  const owner = await fixture.issue({ email: 'activity-expanded-filter@example.test' });
  const hook = await fixture.webhook(owner.connections[0]);
  const filter = { connectionId: owner.connections[0], conversationIds: [group] };
  const original = subscription('expanded-keyword', { ...filter, keywords: ['A'.repeat(99) + 'İ'] });
  const equivalent = subscription('expanded-keyword', { ...filter, keywords: ['a'.repeat(99) + 'İ'] });
  const url = 'https://' + routineHost + '/automations/webhook/expanded-keyword';
  const call = (args: Record<string, unknown>) => fixture.rpc(
    owner.accessToken, 'tools/call', { name: tool, arguments: args }, { 'Mcp-Name': tool },
  );
  const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', original);
  expect(registered.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  expect((await fixture.rpc(owner.accessToken, 'events/subscribe', equivalent)).body)
    .toMatchObject({ result: { id: registered.body.result.id } });

  const webhooks = await Promise.all([original, equivalent].map(({ arguments: filter }) => call({
    operation: 'subscribe', url, filter,
  })));
  const subscriptionIds = webhooks.map(({ body }) => body.result.structuredContent.data.subscriptionId);
  expect(subscriptionIds).toEqual([expect.stringMatching(/^sub_/), subscriptionIds[0]]);

  const text = 'a'.repeat(99) + 'i\u0307';
  await emit(hook, 'expanded-filter-match', { text });
  await drain();
  const cancelled = await fixture.rpc(owner.accessToken, 'events/unsubscribe', {
    name: equivalent.name,
    arguments: equivalent.arguments,
    delivery: { mode: 'webhook', url: equivalent.delivery.url },
  });
  expect(cancelled.body).toMatchObject({ result: expect.any(Object) });
  expect((await call({ operation: 'unsubscribe', subscriptionId: subscriptionIds[0] })).body).toMatchObject({
    result: { structuredContent: { data: { state: 'cancelled' } } },
  });
  await emit(hook, 'expanded-filter-after-cancellation', { text });
  await drain();
  expect(eventsAt(original.delivery.url).map(event => event.data.messageId)).toEqual(['expanded-filter-match']);
  expect(eventsAt(url).map(event => event.data.messageId)).toEqual(['expanded-filter-match']);
});
