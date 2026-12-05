import { afterAll, beforeAll, expect, it } from 'vitest';
import { eventRuntime } from './helpers/mcp-events-runtime';

const host = 'routines.example.test';
const tool = 'manage_webhook_subscription';
let fixture: Awaited<ReturnType<typeof eventRuntime>>;
let owner: Awaited<ReturnType<typeof fixture.issue>>;
const url = 'https://'+host+'/automations/webhook/example';
const senderKey = 'synthetic-routine-sender-key';

beforeAll(async () => {
  fixture = await eventRuntime(async () => { throw new Error('Subscription activation must not call the receiver'); }, '9999', {WEBHOOK_ROUTINE_HOST:host});
  owner = await fixture.issue();
});
afterAll(async () => { await fixture?.runtime.dispose(); });

function call(token: string, args: Record<string, unknown>) {
  return fixture.rpc(token, 'tools/call', { name:tool, arguments:args }, {'Mcp-Name':tool});
}

it('advertises the new filter and rejects invalid requests without creating subscriptions', async () => {
  const account = await fixture.issue({ email: 'managed-filter-validation@example.test' });
  const connectionId = account.connections[0];
  const catalog = (await fixture.rpc(account.accessToken, 'tools/list')).body.result.tools;
  const schema = catalog.find((entry: { name: string }) => entry.name === tool).inputSchema;
  const subscribeSchema = (schema.oneOf ?? schema.anyOf).find(
    (entry: { properties?: { operation?: { const?: string } } }) => entry.properties?.operation?.const === 'subscribe',
  );
  expect(subscribeSchema.properties.filter).toMatchObject({
    properties: {
      conversationIds: { anyOf: [{ type: 'array', minItems: 1, maxItems: 25 }, { type: 'string', const: 'all' }] },
      keywords: { type: 'array', minItems: 1, maxItems: 20 },
      mentions: { type: 'array', minItems: 1, maxItems: 20 },
      events: {
        type: 'array', minItems: 1, maxItems: 2, uniqueItems: true,
        items: { enum: ['message.received', 'message.sent'] },
      },
    },
    required: ['connectionId', 'conversationIds'],
    additionalProperties: false,
  });
  expect(subscribeSchema.properties.filter.properties).not.toHaveProperty('conversationId');

  const valid = { connectionId, conversationIds: ['5511999999999'] };
  const invalidFilters = [
    { connectionId, conversationId: valid.conversationIds[0] },
    { ...valid, conversationIds: [] },
    { ...valid, conversationIds: ['*'] },
    { ...valid, conversationIds: Array.from({ length: 26 }, (_, index) => `155501000${index}`) },
    { ...valid, keywords: [] },
    { ...valid, keywords: ['   '] },
    { ...valid, keywords: ['🌱'.repeat(101)] },
    { ...valid, keywords: Array.from({ length: 21 }, (_, index) => `keyword ${index}`) },
    { ...valid, mentions: [] },
    { ...valid, mentions: ['1234@g.us'] },
    { ...valid, mentions: Array.from({ length: 21 }, (_, index) => `155501001${index}`) },
    { ...valid, events: [] },
    { ...valid, events: ['message.received', 'message.received'] },
    { ...valid, events: ['message.read'] },
    { ...valid, events: null },
    { ...valid, direction: 'outbound' },
  ];
  for (const filter of invalidFilters) {
    const { body } = await call(account.accessToken, { operation: 'subscribe', url, filter });
    expect(body.error ?? body.result?.isError).toBeTruthy();
  }
  expect(await fixture.db.prepare('SELECT count(*) AS total FROM event_subscriptions WHERE grant_id = ?')
    .bind(account.grantId).first('total')).toBe(0);
});

it('advertises both successful result shapes and preserves the structured and text results', async () => {
  const account = await fixture.issue();
  const catalog = (await fixture.rpc(account.accessToken, 'tools/list')).body.result.tools;
  const { outputSchema } = catalog.find((entry: { name: string }) => entry.name === tool);
  expect(outputSchema).toMatchObject({
    type: 'object', required: ['data'],
    properties: { data: { anyOf: [
      {
        required: ['subscriptionId', 'filter', 'refreshBefore'],
        properties: {
          subscriptionId: { type: 'string' },
          filter: {
            required: ['connectionId', 'conversationIds', 'events'],
            allOf: [{
              if: { properties: { conversationIds: { const: 'all' } } },
              then: { properties: { events: { const: ['message.sent'] } } },
            }],
            properties: {
              connectionId: { type: 'string', format: 'uuid' },
              conversationIds: { anyOf: [{ type: 'array' }, { type: 'string', const: 'all' }] },
              keywords: { type: 'array' },
              mentions: { type: 'array' },
              events: { type: 'array', uniqueItems: true, items: { enum: ['message.received', 'message.sent'] } },
            },
          },
          refreshBefore: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
        },
      },
      {
        required: ['subscriptionId', 'state'],
        properties: { subscriptionId: { type: 'string' }, state: { const: 'cancelled' } },
      },
    ] } },
  });

  const filter = { connectionId: account.connections[0], conversationIds: ['5511999999999'], keywords: ['invoice'] };
  const subscribe = { operation: 'subscribe', url, ttlMs: null, filter };
  const { result: subscribed } = (await call(account.accessToken, subscribe)).body;
  expect(subscribed.structuredContent).toEqual({
    data: { subscriptionId: expect.stringMatching(/^sub_/), filter: { ...filter, events: ['message.received', 'message.sent'] }, refreshBefore: null },
  });
  expect(JSON.parse(subscribed.content[0].text)).toEqual(subscribed.structuredContent);

  const { subscriptionId } = subscribed.structuredContent.data;
  const { result: cancelled } = (await call(account.accessToken, { operation: 'unsubscribe', subscriptionId })).body;
  expect(cancelled.structuredContent).toEqual({ data: { subscriptionId, state: 'cancelled' } });
  expect(JSON.parse(cancelled.content[0].text)).toEqual(cancelled.structuredContent);

  const { result: rejected } = (await call(account.accessToken, { ...subscribe, url: 'https://other.example/test' })).body;
  expect(rejected).toMatchObject({
    isError: true, structuredContent: { data: { code: 'invalid_subscription', message: expect.any(String) } },
  });
  expect(JSON.parse(rejected.content[0].text)).toEqual(rejected.structuredContent);
});

it('renews either ordering of both events and gives each single event its own identity', async () => {
  const account = await fixture.issue({ email: 'managed-direction-identity@example.test' });
  const filter = { connectionId: account.connections[0], conversationIds: ['5511999999999'] };
  const subscribe = async (events?: string[]) => {
    const { body } = await call(account.accessToken, {
      operation: 'subscribe', url, ttlMs: null, senderKey: null, signingKey: null,
      filter: { ...filter, ...(events && { events }) },
    });
    return body.result.structuredContent.data;
  };
  const storedFilter = async (subscriptionId: string) => {
    const json = await fixture.db.prepare('SELECT arguments_json FROM event_subscriptions WHERE id = ?')
      .bind(subscriptionId).first<string>('arguments_json');
    return JSON.parse(json ?? 'null');
  };

  const both = await subscribe(['message.sent', 'message.received']);
  expect(both).toEqual({
    subscriptionId: expect.stringMatching(/^sub_/), refreshBefore: null,
    filter: { ...filter, events: ['message.received', 'message.sent'] },
  });
  expect(await storedFilter(both.subscriptionId)).toEqual(filter);
  expect(await subscribe()).toEqual(both);
  expect(await subscribe(['message.received', 'message.sent'])).toEqual(both);
  expect(await storedFilter(both.subscriptionId)).toEqual(filter);

  const inbound = await subscribe(['message.received']);
  const outbound = await subscribe(['message.sent']);
  expect(inbound.filter.events).toEqual(['message.received']);
  expect(outbound.filter.events).toEqual(['message.sent']);
  expect(await storedFilter(inbound.subscriptionId)).toEqual(inbound.filter);
  expect(await storedFilter(outbound.subscriptionId)).toEqual(outbound.filter);
  expect(new Set([both.subscriptionId, inbound.subscriptionId, outbound.subscriptionId]).size).toBe(3);
  expect(await subscribe()).toEqual(both);
});

it('renews canonical filters and reserves a distinct signing key for a different filter', async () => {
  const account = await fixture.issue({ email: 'managed-filter-identity@example.test' });
  const connectionId = account.connections[0];
  const group = '1234-5678@g.us';
  const number = '5511999999999';
  const signingKey = 'whsec_' + Buffer.alloc(32, 77).toString('base64');
  const subscribe = { operation: 'subscribe', url, senderKey, signingKey };
  const canonical = { connectionId, conversationIds: [group, number], keywords: ['café', 'invoice'], mentions: [number] };
  const first = (await call(account.accessToken, { ...subscribe, filter: canonical })).body.result.structuredContent.data;
  expect(first).toMatchObject({ subscriptionId: expect.stringMatching(/^sub_/), filter: canonical });

  const equivalent = {
    connectionId,
    conversationIds: [number + ':2@s.whatsapp.net', group, number],
    keywords: [' INVOICE ', 'CAFE\u0301', 'invoice'],
    mentions: [number + '@s.whatsapp.net', number],
  };
  const renewed = (await call(account.accessToken, { ...subscribe, filter: equivalent })).body.result.structuredContent.data;
  expect(renewed).toMatchObject({ subscriptionId: first.subscriptionId, filter: canonical });

  const changed = { ...canonical, keywords: ['new scope'] };
  expect((await call(account.accessToken, { ...subscribe, filter: changed })).body.result.isError).toBe(true);
  const stopped = await call(account.accessToken, { operation: 'unsubscribe', subscriptionId: first.subscriptionId });
  expect(stopped.body.result.structuredContent.data.state).toBe('cancelled');
  const replacement = (await call(account.accessToken, { ...subscribe, filter: changed })).body.result.structuredContent.data;
  expect(replacement).toMatchObject({ subscriptionId: expect.stringMatching(/^sub_/), filter: changed });
  expect(replacement.subscriptionId).not.toBe(first.subscriptionId);
});

it('accepts routine credentials directly and scopes each subscription to its OAuth grant', async () => {
  const discover = () => fixture.rpc(owner.accessToken, 'tools/list');
  expect((await discover()).body.result.tools.filter((entry: {name:string}) => entry.name === tool)).toHaveLength(1);
  const subscribe = {operation:'subscribe',url,senderKey,filter:{connectionId:owner.connections[0],conversationIds:['5511999999999']}};
  const first = (await call(owner.accessToken,subscribe)).body.result.structuredContent.data;
  expect(first).toMatchObject({subscriptionId:expect.stringMatching(/^sub_/),filter:subscribe.filter,refreshBefore:expect.any(String)});

  const alias = (await call(owner.accessToken,{...subscribe,filter:{...subscribe.filter,conversationIds:['5511999999999:12@s.whatsapp.net']}})).body;
  expect(alias.result.structuredContent.data.subscriptionId).toBe(first.subscriptionId);
  const rejected = (await call(owner.accessToken,{...subscribe,filter:{...subscribe.filter,conversationIds:['*']}})).body;
  expect(rejected.error ?? rejected.result?.isError).toBeTruthy();
  const mixed = (await call(owner.accessToken,{...subscribe,operation:'unsubscribe',subscriptionId:first.subscriptionId})).body;
  expect(mixed.error ?? mixed.result?.isError).toBeTruthy();

  const other = await fixture.issue({clientId:owner.clientId});
  const otherWatch = (await call(other.accessToken,subscribe)).body.result.structuredContent.data;
  expect(otherWatch.subscriptionId).not.toBe(first.subscriptionId);
  await call(other.accessToken,{operation:'unsubscribe',subscriptionId:first.subscriptionId});
  expect(await fixture.db.prepare('SELECT state FROM event_subscriptions WHERE id = ?').bind(first.subscriptionId).first('state')).toBe('active');
  const persisted = await fixture.db.prepare('SELECT encrypted_key FROM webhook_destinations WHERE grant_id = ?').bind(owner.grantId).first('encrypted_key');
  expect(persisted).toEqual(expect.any(String));
  expect(persisted).not.toBe(senderKey);
  expect(JSON.stringify(first)).not.toContain(senderKey);
  const blocked = (await call(owner.accessToken,{...subscribe,url:'https://elsewhere.example/automations/webhook/example'})).body;
  expect(blocked.result.isError).toBe(true);

  const cancel = {operation:'unsubscribe',subscriptionId:first.subscriptionId};
  for (let i=0; i<2; i++) {
    expect((await call(owner.accessToken,cancel)).body.result.structuredContent.data.state).toBe('cancelled');
  }
  expect(await fixture.db.prepare('SELECT encrypted_key FROM webhook_destinations WHERE grant_id = ?').bind(owner.grantId).first('encrypted_key')).toBeNull();
});

it('hides the fallback from known MCP Events clients', async () => {
  await fixture.fetch('/fixture/native-clients', {method:'POST', body:JSON.stringify([owner.clientId])});
  const catalog = (await fixture.rpc(owner.accessToken, 'tools/list')).body;
  expect(catalog.result.tools.map((entry: {name:string}) => entry.name)).not.toContain(tool);
  const direct = (await call(owner.accessToken, {operation:'unsubscribe',subscriptionId:'sub_'+'0'.repeat(64)})).body;
  expect(direct.error ?? direct.result?.isError).toBeTruthy();
  expect((await fixture.rpc(owner.accessToken, 'events/list')).body.result.events[0].name).toBe('message.activity');
});

it('clears the stored key when a watch expires and accepts renewal with a supplied key', async () => {
  const account = await fixture.issue();
  const args = {operation:'subscribe',url,senderKey,filter:{connectionId:account.connections[0],conversationIds:['5511999999999']},ttlMs:60_000};
  const first = (await call(account.accessToken,args)).body.result.structuredContent.data;
  const key = () => fixture.db.prepare(`SELECT d.encrypted_key FROM webhook_destinations d
    JOIN event_subscriptions s ON s.destination_id = d.id WHERE s.id = ?`).bind(first.subscriptionId).first('encrypted_key');
  const pastExpiry = Date.parse(first.refreshBefore) + 1;
  try {
    await fixture.clock(pastExpiry);
    await fixture.scheduled(pastExpiry);
    expect(await key()).toBeNull();
    const renewed = (await call(account.accessToken,args)).body.result.structuredContent.data;
    expect(renewed.subscriptionId).toBe(first.subscriptionId);
    expect(await key()).toEqual(expect.any(String));
  } finally { await fixture.clock(); }
});
