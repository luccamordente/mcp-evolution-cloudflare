import { createMcpHandler, CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } from '@modelcontextprotocol/server';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import app from '../src/index';
import { bootstrapLocalUser, createConnection } from '../src/lib/db';
import { createMcpServer } from '../src/lib/mcp';
import type { Env } from '../src/types';
import { createTestD1 } from './helpers/local-d1';

const group = '120363000000000321@g.us';
const participant = '12345678901234@lid';
const provider = 'https://provider.invalid';
const storage = 'https://storage.invalid';
const wapilot = 'https://mcp.invalid';
const instanceToken = 'synthetic-group-instance';
const owner = { id: 'synthetic-owner', email: 'group-acceptance@example.test', claims: {} };

const jsonapi = { version: '1.1' };
const media = [
  { id: 'group-document', mime: 'application/pdf', filename: 'brief.pdf', bytes: '%PDF-1.4 synthetic' },
  { id: 'group-audio', mime: 'audio/ogg', filename: 'voice.ogg', bytes: 'OggS synthetic' },
];

function historyMessage(id: string, encodingFormat: string, body: unknown, at: number, quotedId?: string) {
  return {
    type: 'message', id, attributes: { at, encodingFormat, body },
    meta: { chat: group, fromMe: false, quotedId, senderAlt: '12025550123@s.whatsapp.net' },
    relationships: { author: { data: { type: 'chat', id: participant } } },
  };
}

const searchResult = z.object({
  result: z.object({
    isError: z.literal(false).optional(),
    structuredContent: z.object({ data: z.record(z.string(), z.unknown()) }),
  }),
});
const providerLookup = z.object({ data: z.object({ type: z.literal('message'), id: z.string() }) });
const attachmentsResult = z.array(z.object({ downloadUrl: z.url() }));

it('reads inbound group text and quotes and downloads its retained document and voice note', async () => {
  const local = await createTestD1();
  const fixtureEnv: Env = {
    DB: local.db, EVOLUTION_BASE_URL: provider, MCP_PUBLIC_URL: wapilot, ENVIRONMENT: 'local',
    TOKEN_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    AUDIO_STORAGE_ORIGINS: storage, DOCUMENT_STORAGE_ORIGINS: storage,
  };
  try {
    const account = await bootstrapLocalUser(local.db, owner);
    const { id: connectionId } = await createConnection(local.db, fixtureEnv.TOKEN_ENCRYPTION_KEY, {
      userId: account.id, friendlyName: 'Synthetic group history', instanceId: 'group-fixture', token: instanceToken,
    });
    const at = Date.UTC(2026, 10, 20);
    const messages = [
      ...media.map((file, index) => historyMessage(file.id, file.mime, {
        medias: [{ encodingFormat: file.mime, fileName: file.filename, fileSize: file.bytes.length, url: `${storage}/${file.filename}?signed=synthetic` }],
      }, at + (3 - index) * 1000)),
      historyMessage('group-reply', 'text/plain', { text: 'Mensagem em resposta' }, at + 1000, 'group-original'),
      historyMessage('group-original', 'text/plain', { text: 'Mensagem no grupo' }, at),
    ];
    const originalFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin === provider) {
        expect(new Headers(init?.headers).get('apikey')).toBe(instanceToken);
        if (url.pathname === '/message/search' && url.searchParams.get('identifier') === group) {
          return Response.json({ jsonapi, data: messages });
        }
        if (url.pathname === '/message/status' && init?.method === 'POST' && typeof init.body === 'string') {
          const { data: { id } } = providerLookup.parse(JSON.parse(init.body));
          return Response.json({ jsonapi, data: messages.find(message => message.id === id) ?? null });
        }
        throw new Error('Unexpected provider fixture request');
      }
      if (url.origin === storage) {
        expect(new Headers(init?.headers).get('apikey')).toBeNull();
        const file = media.find(file => `/${file.filename}` === url.pathname);
        if (file) return new Response(file.bytes);
        throw new Error('Unexpected storage fixture request');
      }
      if (['127.0.0.1', '[::1]'].includes(url.hostname)) return originalFetch(input, init);
      throw new Error('Unexpected network request');
    });
    const handler = createMcpHandler(() => createMcpServer(fixtureEnv, owner), { legacy: 'reject', responseMode: 'json' });
    const call = async (name: string, args: Record<string, unknown>, options: Record<string, unknown>) => {
      const result = await handler.fetch(new Request(`${wapilot}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name, arguments: { ...args, options: { ...options, connectionId } }, _meta: {
            [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'group-history-acceptance', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        } }),
      }), { authInfo: { token: 'synthetic-mcp-token', clientId: 'group-history-acceptance', scopes: ['mcp:read'] } });
      expect(result.status).toBe(200);
      return searchResult.parse(await result.json()).result.structuredContent.data;
    };

    const history = await call('search_messages', {}, { conversationId: group, include: ['attachments'], limit: 10 });
    const inbound = { conversationId: group, source: participant, direction: 'inbound' };
    expect(history.items).toMatchObject([
      { ...inbound, id: 'group-document', attachments: [{ mimeType: 'application/pdf', downloadAvailable: true }] },
      { ...inbound, id: 'group-audio', attachments: [{ mimeType: 'audio/ogg', downloadAvailable: true }] },
      { ...inbound, id: 'group-reply', quotedId: 'group-original', text: 'Mensagem em resposta' },
      { ...inbound, id: 'group-original', text: 'Mensagem no grupo' },
    ]);
    const reply = await call('get_message', { messageId: 'group-reply' }, { include: ['quoted'] });
    expect(reply.quoted).toMatchObject({ ...inbound, id: 'group-original', text: 'Mensagem no grupo' });

    for (const file of media) {
      const retained = await call('get_message', { messageId: file.id }, { include: ['attachments'] });
      expect(retained.message).toMatchObject({ ...inbound, id: file.id });
      expect(retained.attachments).toMatchObject([{ fileName: file.filename, mimeType: file.mime, downloadAvailable: true }]);
      expect(JSON.stringify(retained)).not.toContain(storage);
      const [attachment] = attachmentsResult.parse(retained.attachments);
      expect(attachment).toBeDefined();
      const url = new URL(attachment.downloadUrl);
      expect(url.origin).toBe(wapilot);
      const response = await app.fetch(new Request(url), fixtureEnv);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(file.mime);
      expect(await response.text()).toBe(file.bytes);
    }
  } finally {
    vi.restoreAllMocks();
    await local.dispose();
  }
});
