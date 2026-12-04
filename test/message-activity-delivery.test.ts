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
  connectionId?: string;
  conversationIds: string[];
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
          body: { text: options.text ?? 'Olá', media: options.attachment },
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

it('selects the same incoming and outgoing messages as the fallback across groups and direct chats', async () => {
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

  const preview = '🌱'.repeat(1999) + 'á';
  const caption = preview + '🌵 CAFE\u0301+';
  const captionAt = Date.now();
  await emit(hook, 'group-caption', {
    text: caption,
    at: captionAt,
    format: 'application/zip',
    attachment: { fileName: 'fixture.zip', fileSize: 20, url: 'https://files.example.test/private' },
    mentions: [mentionedPhone + ':2@s.whatsapp.net'],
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
      preview, previewTruncated: true, media: { mimeType: 'application/zip', fileName: 'fixture.zip', size: 20 },
    },
    cursor: null,
  });
  expect(nativeEvents.find(event => event.data.messageId === 'direct-api-send')).toMatchObject({
    name: 'message.activity',
    data: { event: 'message.sent', direction: 'outbound', conversationId: directChat, preview: 'Invoice', previewTruncated: false },
  });
  expect(nativeEvents.find(event => event.data.messageId === 'direct-incoming')).toMatchObject({
    data: { media: { mimeType: 'text/plain', fileName: 'invoice.txt', size: 7 } },
  });
  expect(fallbackEvents.find(event => event.data.messageId === 'group-caption')).toMatchObject({
    name: 'message.received', data: { text: caption },
  });
});

it('selects only the requested direction without requiring keywords or mentions', async () => {
  const owner = await fixture.issue({ email: 'activity-direction@example.test' });
  const hook = await fixture.webhook(owner.connections[0]);
  const receiveOnly = subscription('direction-inbound', { conversationIds: [group], events: ['message.received'] });
  const sendOnly = subscription('direction-outbound', { conversationIds: [group], events: ['message.sent'] });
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
  const native = subscription('replacement', { conversationIds: [group] });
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
  const expired = subscription('expired-at-fanout', { conversationIds: [group] });
  const control = subscription('active-at-fanout', { conversationIds: [group] });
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

it('renews and cancels equivalent keywords whose case normalization expands past 100 points', async () => {
  const owner = await fixture.issue({ email: 'activity-expanded-filter@example.test' });
  const hook = await fixture.webhook(owner.connections[0]);
  const original = subscription('expanded-keyword', { conversationIds: [group], keywords: ['A'.repeat(99) + 'İ'] });
  const equivalent = subscription('expanded-keyword', { conversationIds: [group], keywords: ['a'.repeat(99) + 'İ'] });
  const registered = await fixture.rpc(owner.accessToken, 'events/subscribe', original);
  expect(registered.body).toMatchObject({ result: { id: expect.stringMatching(/^sub_/) } });
  expect((await fixture.rpc(owner.accessToken, 'events/subscribe', equivalent)).body)
    .toMatchObject({ result: { id: registered.body.result.id } });

  const text = 'a'.repeat(99) + 'i\u0307';
  await emit(hook, 'expanded-filter-match', { text });
  await drain();
  const cancelled = await fixture.rpc(owner.accessToken, 'events/unsubscribe', {
    name: equivalent.name,
    arguments: equivalent.arguments,
    delivery: { mode: 'webhook', url: equivalent.delivery.url },
  });
  expect(cancelled.body).toMatchObject({ result: expect.any(Object) });
  await emit(hook, 'expanded-filter-after-cancellation', { text });
  await drain();
  expect(eventsAt(original.delivery.url).map(event => event.data.messageId)).toEqual(['expanded-filter-match']);
});
