import { messageArguments, sendArguments } from './helpers/mcp-arguments';
import { readFileSync } from 'node:fs';
import { decode } from 'fast-png';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { mountSendReceipt, type SendReceiptBridge } from '../ui/send-receipt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler, PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { createMcpServer } from '../src/lib/mcp';
import { encryptToken } from '../src/lib/crypto';
import type { ConnectionRecord, Env } from '../src/types';

const connectionId = 'c770126e-773a-408f-9405-89561d05447c';
const workConnectionId = '1ead118b-0cf7-4d7f-8765-229a800ed5e9';
const foreignConnectionId = 'a2b4b953-a4ed-4da8-8f35-bfb966029c58';
const encryptionKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const retainedMessage = {
  type: 'message', id: 'message-1',
  attributes: { at: 1792058400000, encodingFormat: 'text/plain', body: { text: 'Reunião amanhã' } },
  meta: { chat: '5511999999999', fromMe: false },
  relationships: { author: { data: { type: 'chat', id: '5511999999999' } } },
};
const retainedPdf = (url = 'https://storage.example.test/document.pdf', mime = 'application/pdf') => ({
  ...retainedMessage,
  attributes: { encodingFormat: mime, body: { media: { url } } },
});

async function messageTool(defaultCount = 1, trustedLocalScopes?: readonly string[], options: { scopes?: string[]; auditFails?: boolean } = {}) {
  const auditBindings: unknown[][] = [];
  const connection: ConnectionRecord = {
    id: connectionId, userId: 'db-user-a', friendlyName: 'Personal', instanceId: 'instance-a',
    encryptedToken: await encryptToken('instance-secret', encryptionKey),
    createdAt: '2026-10-17', updatedAt: '2026-10-17',
  };
  const connections: ConnectionRecord[] = [
    connection,
    { ...connection, id: workConnectionId, instanceId: 'instance-work', encryptedToken: await encryptToken('work-instance-secret', encryptionKey) },
    { ...connection, id: foreignConnectionId, userId: 'db-user-b', encryptedToken: await encryptToken('foreign-instance-secret', encryptionKey) },
  ];
  const db = {
    prepare(sql: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first() {
              if (sql.startsWith('SELECT id, email FROM users')) return { id: 'db-user-a', email: values[0] };
              if (sql.includes('FROM whatsapp_connections WHERE id = ?1 AND user_id = ?2')) {
                return connections.find((item) => values[0] === item.id && values[1] === item.userId) ?? null;
              }
              return null;
            },
            async all() {
              return { results: sql.includes('FROM whatsapp_connections WHERE user_id = ?1 AND is_default = 1') && values[0] === connection.userId ? Array.from({ length: defaultCount }, () => connection) : [] };
            },
            async run() {
              if (sql.includes('audit_log')) {
                auditBindings.push(values);
                if (options.auditFails) throw new Error('private-audit-failure');
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => Response.json({ jsonapi: { version: '1.1' }, data: String(url).includes('/message/search') ? [retainedMessage] : retainedMessage }));
  const run = vi.fn().mockResolvedValue({ text: 'Reunião amanhã às dez.', vtt: 'private-timestamps' });
  const toMarkdown = vi.fn().mockResolvedValue({ format: 'markdown', data: '# Contrato\nPagamento até 15 de novembro.', name: 'document.pdf', mimeType: 'application/pdf', tokens: 12 });
  const env = { DB: db as unknown as D1Database, AI: { run, toMarkdown }, TOKEN_ENCRYPTION_KEY: encryptionKey, EVOLUTION_BASE_URL: 'https://evolution.invalid', EVOLUTION_GLOBAL_API_KEY: 'global-secret', IMAGE_STORAGE_ORIGINS: 'https://storage.example.test', AUDIO_STORAGE_ORIGINS: 'https://storage.example.test', DOCUMENT_STORAGE_ORIGINS: 'https://storage.example.test', MAX_MEDIA_BYTES: '1024' } as Env;
  const handler = createMcpHandler(() => createMcpServer(env, { id: 'claim-user-a', email: 'a@example.test', claims: {} }, trustedLocalScopes), { legacy: 'reject', responseMode: 'json' });
  async function rpc<T = { isError?: boolean; content: Array<{ type: string; text: string }>; structuredContent: { data: unknown }; _meta?: { sendReceipt?: { text: string; to: string; connectionName?: string; connectionId?: string; state: string; sentAt?: string } } }>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal) {
    const response = await handler.fetch(new Request('https://mcp.invalid/mcp', {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...(method === 'tools/call' ? { 'Mcp-Name': String(params.name) } : method === 'resources/read' ? { 'Mcp-Name': String(params.uri) } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: {
        [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
        [CLIENT_INFO_META_KEY]: { name: 'message-tests', version: '1.0.0' },
        [CLIENT_CAPABILITIES_META_KEY]: {},
      } } }),
    }), { authInfo: { token: 'test-token', clientId: 'test-client', scopes: options.scopes ?? ['mcp:read', 'mcp:write'] } });
    const body = await response.text();
    return { status: response.status, ...(body ? JSON.parse(body) : {}) } as { status: number; result: T };
  }
  return { fetcher, rpc, auditBindings, run, toMarkdown, env, message: (args: Record<string, unknown>) => rpc('tools/call', { name: 'get_message', arguments: messageArguments(args, {}) }), document: (args: Record<string, unknown>, signal?: AbortSignal) => rpc('tools/call', { name: "get_message", arguments: messageArguments(args, {"encodingFormat":"application/json", "include":["document-text"]}) }, signal), audio: (args: Record<string, unknown>) => rpc('tools/call', { name: "get_message", arguments: messageArguments(args, {"encodingFormat":"application/json", "include":["transcript"]}) }), image: (args: Record<string, unknown>) => rpc('tools/call', { name: "get_message", arguments: messageArguments(args, {"encodingFormat":"image/*"}) }), call: (args: Record<string, unknown>) => rpc('tools/call', { name: "search_messages", arguments: { options: args } }) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('unified get_message total media deadline', () => {
  it.each(['lookup', 'storage'])('aborts a stalled image %s at the remaining total deadline', async stage => {
    const { rpc, fetcher } = await messageTool();
    vi.useFakeTimers();
    const start = Date.now();
    let lookups = 0;
    let started!: () => void;
    const stalled = new Promise<void>(resolve => { started = resolve; });
    let upstreamSignal: AbortSignal | undefined;
    fetcher.mockImplementation(async (url, init) => {
      if (++lookups === 1) {
        vi.setSystemTime(start + 55_000);
        return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf('https://storage.example.test/image.png', 'image/png') });
      }
      if (stage === 'storage' && !String(url).startsWith('https://storage.example.test/')) return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf('https://storage.example.test/image.png', 'image/png') });
      upstreamSignal = init?.signal as AbortSignal;
      started();
      return new Promise<Response>((_, reject) => upstreamSignal!.addEventListener('abort', () => reject(upstreamSignal!.reason), { once: true }));
    });
    let completed = false;
    const pending = rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { encodingFormat: 'image/*' } } }).then(result => { completed = true; return result; });
    await stalled;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(completed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(upstreamSignal?.aborted).toBe(true);
    expect(completed).toBe(true);
    expect((await pending).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', status: 504 } } } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['poll-responses', 'event-responses'])('aborts a stalled second %s page at the original deadline', async include => {
    const { rpc, fetcher } = await messageTool();
    vi.useFakeTimers();
    const start = Date.now();
    const kind = include === 'poll-responses' ? 'votes' : 'eventResponses';
    const path = kind === 'votes' ? '/polls/message-1/votes' : '/messages/message-1/event-responses';
    const body = kind === 'votes' ? { poll: { question: 'Choose', options: [{ id: 'a', name: 'A' }] } } : { event: { name: 'Meeting' } };
    let pages = 0;
    let started!: () => void;
    const stalled = new Promise<void>(resolve => { started = resolve; });
    let upstreamSignal: AbortSignal | undefined;
    fetcher.mockImplementation(async (url, init) => {
      if (new URL(String(url)).pathname === '/message/status') {
        vi.setSystemTime(start + 55_000);
        return Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { body }, relationships: { [kind]: { links: { related: path } } } } });
      }
      if (++pages === 1) return Response.json({ jsonapi: { version: '1.1' }, data: [], links: { next: path + '?page%5Bcursor%5D=next' }, meta: { coverage: 'observed' } });
      upstreamSignal = init?.signal as AbortSignal;
      started();
      return new Promise<Response>((_, reject) => upstreamSignal!.addEventListener('abort', () => reject(upstreamSignal!.reason), { once: true }));
    });
    let completed = false;
    const pending = rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { include: [include] } } }).then(result => { completed = true; return result; });
    await stalled;
    expect(pages).toBe(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(completed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(upstreamSignal?.aborted).toBe(true);
    expect(completed).toBe(true);
    expect((await pending).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', status: 504 } } } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { include: ['document-text'] },
    { encodingFormat: 'image/*' },
    { encodingFormat: 'application/pdf' },
    { include: ['metadata'] },
  ])('counts the initial lookup in the PDF budget: %j', async options => {
    const { rpc, fetcher, env, toMarkdown } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    fetcher.mockImplementation(async url => {
      if (String(url).startsWith('https://storage.example.test/')) {
        now = 60_001;
        return new Response(readFileSync('test/fixtures/document-pages.pdf'));
      }
      now = 7_000;
      return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() });
    });
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { connectionId, messageId: 'message-1', error: { code: 'request_deadline_exceeded', status: 504, retryable: false } } } });
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it('shares one PDF budget across metadata inspection and conversion', async () => {
    const { rpc, fetcher, env, toMarkdown } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    let now = 0, downloads = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    fetcher.mockImplementation(async url => {
      if (String(url).startsWith('https://storage.example.test/')) {
        now = ++downloads === 1 ? 35_000 : 60_001;
        return new Response(readFileSync('test/fixtures/document-pages.pdf'));
      }
      return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() });
    });
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { include: ['metadata', 'document-text'] } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', status: 504 } } } });
    expect(downloads).toBe(2);
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it('stops a stalled conversion at the original deadline after metadata work and clears timers', async () => {
    const { rpc, fetcher, env, toMarkdown } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    vi.useFakeTimers();
    const start = Date.now();
    let lookups = 0;
    fetcher.mockImplementation(async url => {
      if (String(url).startsWith('https://storage.example.test/')) {
        vi.setSystemTime(start + 35_000);
        return new Response(readFileSync('test/fixtures/document-pages.pdf'));
      }
      if (++lookups === 1) vi.setSystemTime(start + 7_000);
      return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() });
    });
    let started!: () => void;
    const converting = new Promise<void>(resolve => { started = resolve; });
    toMarkdown.mockImplementation(() => { started(); return new Promise(() => {}); });
    let completed = false;
    const pending = rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { include: ['metadata', 'document-text'] } } }).then(result => { completed = true; return result; });
    await converting;
    expect(toMarkdown).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24_999);
    expect(completed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(completed).toBe(true);
    expect((await pending).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', status: 504, retryable: false } } } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts the initial lookup and download in the audio inference budget', async () => {
    const { rpc, fetcher, run } = await messageTool();
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    fetcher.mockImplementation(async url => {
      if (String(url).startsWith('https://storage.example.test/')) {
        now = 20_000;
        return new Response('synthetic audio');
      }
      now = 7_000;
      return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf('https://storage.example.test/voice.ogg', 'audio/ogg') });
    });
    run.mockImplementation(async () => { now = 300_001; return { text: 'Late transcript' }; });
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { include: ['transcript'] } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', status: 504, retryable: false } } } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('Late transcript');
  });
});

describe('PDF elapsed deadline checkpoints', () => {
  it.each([
    [{ encodingFormat: 'image/*' }, 'FPDF_RenderPageBitmap', {pages: [1, 3]}, 'document-matrix.pdf', [0]],
    [{ include: ['metadata'] }, 'FPDFText_GetText', {limit: 3}, 'document-matrix.pdf', [0]],
    [{ include: ['metadata'] }, 'FPDFBookmark_GetTitle', {limit: 1}, 'document-outline.pdf', [0]],
    [{ encodingFormat: 'image/*' }, 'FPDF_LoadMemDocument', {pages: [1, 3]}, 'document-matrix.pdf', []],
  ] as const)('stops %s before starting a second page after synchronous work exhausts the budget', async (processingOptions, expensiveStep, selection, fixture, expectedLoadedPages) => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async url => {
      if (String(url).startsWith('https://storage.example.test/')) { now = 2000; return new Response(readFileSync(`test/fixtures/${fixture}`)); }
      return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() });
    });
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const Instance = WebAssembly.Instance;
    const loadedPages: number[] = [];
    let expensiveCalls = 0;
    vi.spyOn(WebAssembly, 'Instance').mockImplementation(function (module, imports) {
      const native = new Instance(module, imports);
      const exports = { ...native.exports };
      for (const [symbol, exported] of Object.entries(exports)) if (typeof exported === 'function') {
        exports[symbol] = (...args: number[]) => {
          if (symbol === 'FPDF_LoadPage') loadedPages.push(args[1]);
          const result = exported(...args);
          if (symbol === expensiveStep) { expensiveCalls++; now = 60_001; }
          return result;
        };
      }
      return { exports };
    });
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { ...processingOptions, ...selection } } });
    expect(result).toMatchObject({isError: true, structuredContent: {data: {connectionId, messageId: 'message-1', error: {code: 'request_deadline_exceeded'}}}});
    expect(loadedPages).toEqual(expectedLoadedPages);
    expect(expensiveCalls).toBe(1);
  });
});

describe('PDF operational failure identity', () => {
  it.each([{ include: ['metadata'] }, { encodingFormat: 'image/*' }])('keeps identity on an invalid PDF for %s', async processingOptions => {
    const {rpc, fetcher} = await messageTool();
    fetcher.mockImplementation(async () => new Response('%PDF-1.7\ninvalid'))
      .mockResolvedValueOnce(Response.json({jsonapi: {version: '1.1'}, data: retainedPdf()}))
      .mockResolvedValueOnce(Response.json({jsonapi: {version: '1.1'}, data: retainedPdf()}));
    expect((await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { ...processingOptions, connectionId: workConnectionId } } })).result).toMatchObject({isError: true, structuredContent: {data: {connectionId: workConnectionId, messageId: 'message-1', error: {code: 'pdf_invalid'}}}});
  });

  it.each([{ encodingFormat: 'application/pdf' }, { include: ['metadata'] }, { encodingFormat: 'image/*' }, { include: ['document-text'] }])('preserves resolved identity for %s failures', async processingOptions => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: null }));
    const {result} = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { ...processingOptions } } });
    expect(result).toMatchObject({isError: true, structuredContent: {data: {connectionId, messageId: 'message-1', error: {code: 'message_not_found'}}}});
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  });

  it.each([{ encodingFormat: 'application/pdf' }, { include: ['metadata'] }, { encodingFormat: 'image/*' }, { include: ['document-text'] }])('does not echo an unauthorized identity for %s', async processingOptions => {
    const { rpc, fetcher } = await messageTool();
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'foreign-message', options: { ...processingOptions, connectionId: foreignConnectionId } } });
    expect(result).toMatchObject({isError: true, structuredContent: {data: {error: {code: 'connection_not_found'}}}});
    expect(result.structuredContent.data).not.toHaveProperty('connectionId');
    expect(result.structuredContent.data).not.toHaveProperty('messageId');
    expect(JSON.stringify(result)).not.toContain('foreign-message');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('PDF inspection HTTP MCP output', () => {
  it.each([{}, { messageId: 'x', cursor: '-1:0' }, { messageId: 'x', cursor: '1:NaN' }, { messageId: 'x', limit: 6 }, { messageId: 'x', bookmarkCursor: 2000 }, { messageId: 'x', url: 'https://attacker.example' }])('rejects invalid inspection arguments before download: %j', async args => {
    const { rpc, fetcher } = await messageTool();
    expect((await rpc('tools/call', { name: "get_message", arguments: messageArguments(args, {"include":["metadata"]}) })).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a foreign inspection connection before external calls', async () => {
    const { rpc, fetcher } = await messageTool();
    expect((await rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { connectionId: foreignConnectionId, include: ["metadata"] } } })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('continues actual text chunks without gaps and preserves labels separately from physical pages', async () => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(readFileSync('test/fixtures/document-inspection.pdf')) : Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const call = (cursor?: string) => rpc<any>('tools/call', { name: "get_message", arguments: messageArguments({ messageId: 'message-1', limit: 1, ...(cursor ? { cursor } : {}) }, {"include":["metadata"]}) });
    const first = (await call()).result.structuredContent.data;
    expect(first.pages[0]).toMatchObject({ page: 1, label: 'i', textOffset: 0, nextTextOffset: 4000 });
    expect(first.nextCursor).toBe('1:4000');
    expect(first.bookmarks).toEqual([{ title: 'Introduction', page: 1, depth: 0 }, { title: 'Header and visual content', page: 2, depth: 0 }]);
    const second = (await call(first.nextCursor)).result.structuredContent.data;
    expect(second.pages[0].textOffset).toBe(4000);
    expect(second.nextCursor).toBe('2:0');
    const combined = first.pages[0].text + second.pages[0].text;
    for (let row = 0; row < 90; row++) expect(combined.split(`Line ${String(row).padStart(3, '0')}:`)).toHaveLength(2);
    const header = (await call(second.nextCursor)).result.structuredContent.data;
    expect(header.pages[0]).toMatchObject({ page: 2, label: '1', textStatus: 'available', coverage: 'text-only', text: 'Header only' });
    expect(header.nextCursor).toBe('3:0');
  });

  it('paginates real bookmarks independently without duplication', async () => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(readFileSync('test/fixtures/document-outline.pdf')) : Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const first = (await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { include: ["metadata"] } } })).result.structuredContent.data;
    expect(first.bookmarks).toHaveLength(100);
    expect(first.bookmarks[99]).toMatchObject({title: 'Entry 099', page: 1});
    expect(first.nextBookmarkCursor).toBe(100);
    const second = (await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { bookmarkCursor: first.nextBookmarkCursor, include: ["metadata"] } } })).result.structuredContent.data;
    expect(second.bookmarks).toHaveLength(5);
    expect(second.bookmarks[0]).toMatchObject({title: 'Entry 100', page: 1});
    expect(second.nextBookmarkCursor).toBeNull();
    expect(second.outlineLimited).toBe(false);
  });

  it.each(['25:0', '1:999999999'])('rejects an inspection cursor outside the document safely: %s', async cursor => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(readFileSync('test/fixtures/document-matrix.pdf')) : Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    expect((await rpc('tools/call', {name: "get_message", arguments: { messageId: 'message-1', options: { cursor, include: ["metadata"] } }})).result).toMatchObject({isError: true, structuredContent: {data: {error: {code: 'pdf_page_unavailable', retryable: false}}}});
  });

  it('enforces elapsed inspection time even when synchronous work prevents the timer from firing', async () => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    fetcher.mockImplementation(async url => {
      if (String(url).startsWith('https://storage.example.test/')) {
        clock.mockReturnValue(60_001);
        return new Response(readFileSync('test/fixtures/document-matrix.pdf'));
      }
      return Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() });
    });
    expect((await rpc('tools/call', {name: "get_message", arguments: { messageId: 'message-1', options: { include: ["metadata"] } }})).result).toMatchObject({isError: true, structuredContent: {data: {error: {code: 'request_deadline_exceeded', retryable: false}}}});
  });

  it('reports an invalid original as invalid rather than an empty page', async () => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => new Response('%PDF-1.7\nnot a valid PDF'))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    expect((await rpc('tools/call', {name: "get_message", arguments: { messageId: 'message-1', options: { include: ["metadata"] } }})).result).toMatchObject({isError: true, structuredContent: {data: {error: {code: 'pdf_invalid'}}}});
  });

  it('maps real pages with bounded text and stable continuation without visual coverage claims', async () => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(readFileSync('test/fixtures/document-matrix.pdf')) : Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const { result } = await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { limit: 3, include: ["metadata"] } } });
    expect(result.structuredContent.data).toMatchObject({ connectionId, messageId: 'message-1', totalPages: 24, nextCursor: '4:0', format: 'text', pages: [
      { page: 1, width: 600, height: 800, orientation: 'portrait', textStatus: 'available', coverage: 'text-only' },
      { page: 2, textStatus: 'none', text: '', coverage: 'text-only' },
      { page: 3, textStatus: 'available', coverage: 'text-only' },
    ] });
    expect(result.structuredContent.data.pages[0].text).toContain('Physical page 1');
    expect(result.structuredContent.data.pages[2].text).toContain('Physical page 3');
    expect(result.structuredContent.data.bookmarks).toEqual([]);
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    const next = await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { cursor: result.structuredContent.data.nextCursor, limit: 1, include: ["metadata"] } } });
    expect(next.result.structuredContent.data.pages[0].page).toBe(4);
    expect(next.result.structuredContent.data.nextCursor).toBe('5:0');
  });
});



describe('PDF pages HTTP MCP output', () => {
  it('returns a native detail crop in visible page coordinates', async () => {
    const { rpc, fetcher, env } = await messageTool(); env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async () => new Response(readFileSync('test/fixtures/document-pages.pdf')))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const crop = { x: 0, y: 0.4, width: 0.4, height: 0.6 };
    const { result } = await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { preset: 'detail', crop, encodingFormat: "image/*" } } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data.pages[0]).toMatchObject({ page: 1, width: 2400, height: 2400, crop });
    expect(decode(Buffer.from(result.content[1].data, 'base64')).width).toBe(2400);
  });
  it.each([{ x: 0, y: 0, width: 0, height: 1 }, { x: -0.1, y: 0, width: 1, height: 1 }, { x: 0.5, y: 0.5, width: 0.6, height: 0.6 }])('rejects invalid crop before download %j', async crop => {
    const { rpc, fetcher } = await messageTool();
    expect((await rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { crop, encodingFormat: "image/*" } } })).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps valid pages around an operational page failure with explicit coverage', async () => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async () => new Response(readFileSync('test/fixtures/document-limits.pdf')))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const { result } = await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { pages: [1, 2, 3], preset: 'preview', encodingFormat: "image/*" } } });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.data).toMatchObject({ partial: true, errors: [{ part: "pages.2", error: { code: "pdf_page_unavailable", recovery: { tool: "get_message" } } }] });
    expect(result.structuredContent.data).toMatchObject({ requestedPages: [1, 2, 3], deliveredPages: [1, 3], failedPages: [2], complete: false });
    expect(result.structuredContent.data.pages[1]).toMatchObject({ page: 2, status: 'failed', code: 'pdf_limit' });
    expect(result.content.filter((block: any) => block.type === 'image')).toHaveLength(2);
  });

  it.each([{ page: 2 }, { pages: [2] }])('reports a total rendering failure with its page details: %j', async selection => {
    const { rpc, fetcher, env, auditBindings } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/')
      ? new Response(readFileSync('test/fixtures/document-limits.pdf'))
      : Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const { result } = await rpc<any>('tools/call', { name: "get_message", arguments: messageArguments({ messageId: 'message-1', ...selection }, {"encodingFormat":"image/*"}) });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: {
      connectionId, messageId: 'message-1', requestedPages: [2], deliveredPages: [], failedPages: [2], complete: false,
      pages: [{ page: 2, status: 'failed', code: 'pdf_limit' }],
    } } });
    expect(result.content.map((block: { type: string }) => block.type)).toEqual(['text']);
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    expect(auditBindings).toHaveLength(1);
    expect(auditBindings[0][4]).toBe('failure');
  });

  it.each([{ pages: [] }, { pages: [1, 2, 3, 4] }, { pages: [1, 1] }, { page: 1, pages: [1] }, { pages: [0] }, { preset: 'unknown' }])('rejects invalid batch before external calls %j', async selection => {
    const { rpc, fetcher } = await messageTool();
    const { result } = await rpc('tools/call', { name: "get_message", arguments: messageArguments({ messageId: 'message-1', ...selection }, {"encodingFormat":"image/*"}) });
    expect(result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('returns ordered preview batches and permits explicit stateless continuation', async () => {
    const { rpc, fetcher, env } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async (input) => String(input).includes('/message/status')
      ? Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() })
      : new Response(readFileSync('test/fixtures/document-matrix.pdf')));
    for (const pages of [[3, 2], [24]]) {
      const { result } = await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { pages, preset: 'preview', encodingFormat: "image/*" } } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent.data).toMatchObject({ connectionId, requestedPages: pages, deliveredPages: pages, failedPages: [], preset: 'preview' });
      expect(result.content.filter((block: any) => block.type === 'image')).toHaveLength(pages.length);
      expect(result.structuredContent.data.pages.every((page: any) => Math.max(page.width, page.height) === 640)).toBe(true);
    }
  });

  it('returns pixels for one real retained PDF page with resolved identity', async () => {
    const { rpc, fetcher, env, auditBindings } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    fetcher.mockImplementation(async () => new Response(readFileSync('test/fixtures/document-pages.pdf')))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const { result } = await rpc<any>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { encodingFormat: "image/*" } } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ connectionId, messageId: 'message-1', totalPages: 1, pages: [{ page: 1, width: 1600, height: 1066, status: 'delivered' }] });
    const image = result.content.find((block: any) => block.type === 'image');
    expect(image.mimeType).toBe('image/png');
    expect(decode(Buffer.from(image.data, 'base64')).width).toBe(1600);
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
    expect(JSON.stringify(result.structuredContent)).not.toMatch(/base64|storage.example|instance-secret/);
    expect(JSON.stringify(auditBindings)).not.toMatch(/Synthetic|storage.example|instance-secret/);
  });
  it.each([0, -1, 1.5, '1'])('rejects invalid page %j before remote calls', async page => {
    const { rpc, fetcher } = await messageTool();
    expect((await rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { page, encodingFormat: "image/*" } } })).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('denies a foreign connection before fetching or rendering', async () => {
    const { rpc, fetcher } = await messageTool();
    const { result } = await rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { connectionId: foreignConnectionId, encodingFormat: "image/*" } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('PDF original HTTP MCP output', () => {
  it.each([[{ connectionId: foreignConnectionId, messageId: 'message-1' }, 1, 'connection_not_found'], [{ messageId: 'message-1' }, 0, 'no_default_connection'], [{ messageId: 'message-1' }, 2, 'multiple_default_connections']])('rejects inaccessible original before remote access: %j', async (args, count, code) => {
    const { rpc, fetcher } = await messageTool(Number(count));
    expect((await rpc('tools/call', { name: "get_message", arguments: messageArguments(args, {"encodingFormat":"application/pdf"}) })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([{}, { messageId: ' ' }, { messageId: 'x'.repeat(201) }, { messageId: 'message-1', url: 'https://attacker.example' }, { messageId: 'message-1', filePath: '/etc/passwd' }, { messageId: 'message-1', dataBase64: 'AAAA' }, { messageId: 'message-1', userId: 'db-user-b' }])('rejects invalid original arguments: %j', async args => {
    const { rpc, fetcher } = await messageTool();
    expect((await rpc('tools/call', { name: "get_message", arguments: messageArguments(args, {"encodingFormat":"application/pdf"}) })).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', null, '', 200, 'message_not_found'],
    ['wrong MIME', retainedPdf(undefined, 'text/html'), '', 200, 'incompatible_encoding_format'],
    ['wrong origin', retainedPdf('https://attacker.example/document.pdf'), '', 200, 'document_unavailable'],
    ['redirect', retainedPdf(), 'private', 302, 'document_unavailable'],
    ['wrong bytes', retainedPdf(), 'private', 200, 'document_unavailable'],
    ['announced size', retainedPdf(), '%PDF-1.7', 200, 'media_too_large'],
    ['streamed size', retainedPdf(), '%PDF-' + 'x'.repeat(1020), 200, 'media_too_large'],
  ])('rejects unsafe original: %s', async (kind, message, body, status, code) => {
    const { rpc, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => new Response(String(body), { status: Number(status), headers: kind === 'announced size' ? { 'content-length': '1025' } : {} }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: message }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: message }));
    const { result } = await rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { encodingFormat: "application/pdf" } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private|attacker|instance-secret|global-secret/);
  });



  it.each(['deadline', 'client'])('cancels a stalled original download: %s', async kind => {
    vi.useFakeTimers();
    const { rpc, fetcher } = await messageTool();
    fetcher.mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    let started!: () => void;
    const downloading = new Promise<void>(resolve => { started = resolve; });
    fetcher.mockImplementation((_url, init) => new Promise((_resolve, reject) => { started(); init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }); }));
    const controller = new AbortController();
    const pending = rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { encodingFormat: "application/pdf" } } }, controller.signal);
    await downloading;
    if (kind === 'client') controller.abort();
    else await vi.advanceTimersByTimeAsync(60_001);
    const response = await pending;
    if (kind === 'client') expect(response.status).toBe(499);
    else expect(response.result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', status: 504, retryable: false } } } });
  });

  it('delivers identical original bytes in a native resource usable as a temporary file', async () => {
    const { rpc, fetcher, env, toMarkdown, auditBindings } = await messageTool();
    env.MAX_MEDIA_BYTES = '8388608';
    const bytes = await readFile(new URL('./fixtures/document-original.pdf', import.meta.url));
    fetcher.mockImplementation(async () => new Response(bytes))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf('https://storage.example.test/document.pdf?signature=private-link') }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf('https://storage.example.test/document.pdf?signature=private-link') }));
    const { result } = await rpc<{content: Array<{type: string; text?: string; resource?: {blob: string; mimeType: string; uri: string}}> ; structuredContent: {data: unknown}}>('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { connectionId: workConnectionId, encodingFormat: "application/pdf" } } });
    expect(result.structuredContent.data).toMatchObject({ connectionId: workConnectionId, messageId: 'message-1', mimeType: 'application/pdf', size: bytes.length });
    expect(JSON.parse(result.content[0].text!)).toEqual(result.structuredContent);
    const resource = result.content.find(item => item.type === 'resource')?.resource;
    expect(resource?.mimeType).toBe('application/pdf');
    expect(resource?.uri).toBe(`wapilot://documents/${workConnectionId}/message-1`);
    expect(Buffer.from(resource!.blob, 'base64')).toEqual(bytes);
    const temporary = await mkdtemp(join(tmpdir(), 'wapilot-original-'));
    try {
      const file = join(temporary, 'document.pdf');
      await writeFile(file, Buffer.from(resource!.blob, 'base64'));
      expect(await readFile(file)).toEqual(bytes);
    } finally { await rm(temporary, { recursive: true, force: true }); }
    expect(toMarkdown).not.toHaveBeenCalled();
    expect(JSON.stringify(result.structuredContent)).not.toContain('7294');
    expect(JSON.stringify({ metadata: result.structuredContent, auditBindings })).not.toMatch(/private-link|signature|instance-secret|global-secret/);
    expect(fetcher.mock.calls[2][1]).toMatchObject({ redirect: 'manual', credentials: 'omit' });
    expect(fetcher.mock.calls[2][1]?.headers).toBeUndefined();
  });
});

describe('production PDF capabilities preserved with GIF sending', () => {


  it('returns the original PDF as a binary resource without private links or credentials', async () => {
    const { rpc, fetcher, auditBindings } = await messageTool();
    const pdf = Buffer.from('%PDF-1.7\noriginal fixture');
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(pdf)
      : Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const { result } = await rpc('tools/call', { name: "get_message", arguments: { messageId: 'message-1', options: { connectionId: workConnectionId, encodingFormat: "application/pdf" } } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ connectionId: workConnectionId, messageId: 'message-1', mimeType: 'application/pdf', size: pdf.length });
    expect(result.content).toContainEqual({ type: 'resource', resource: { uri: `wapilot://documents/${workConnectionId}/message-1`, mimeType: 'application/pdf', blob: pdf.toString('base64') } });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('work-instance-secret');
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).get('apikey')).toBeNull();
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/storage\.example|instance-secret|signature=/);
  });

  it.each([{ include: ['metadata'] }, { encodingFormat: 'image/*' }, { encodingFormat: 'application/pdf' }])('keeps connection ownership checks for %s', async processingOptions => {
    const { rpc, fetcher } = await messageTool();
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { ...processingOptions, connectionId: foreignConnectionId } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });
});



describe('text send receipt MCP boundary', () => {
  it.each(['send_message'])('discovers a static, read-only presentation for %s without credentials or network access', async toolName => {
    const { rpc, fetcher } = await messageTool();
    const { result } = await rpc<{ tools: Array<{ name: string; _meta?: { ui: { resourceUri: string; visibility: string[] } }; annotations: { readOnlyHint: boolean } }> }>('tools/list');
    const tool = result.tools.find(item => item.name === toolName)!;
    expect(tool.annotations.readOnlyHint).toBe(false);
    expect(tool._meta?.ui).toEqual({ resourceUri: 'ui://wapilot/send-receipt-v3.html', visibility: ['model'] });
    const { result: resource } = await rpc<{ contents: Array<{ text: string; mimeType: string; _meta: { ui: { csp: { resourceDomains: string[]; connectDomains: string[] } } } }> }>('resources/read', { uri: tool._meta!.ui.resourceUri });
    expect(resource.contents[0].mimeType).toBe('text/html;profile=mcp-app');
    expect(resource.contents[0].text).toContain('<!doctype html>');
    expect(resource.contents[0].text).toContain('WaPilot');
    expect(resource.contents[0].text).toContain("connect-src 'none'");
    expect(resource.contents[0].text).not.toMatch(/instance-secret|global-secret|db-user-a/);
    expect(resource.contents[0]._meta.ui.csp).toMatchObject({ resourceDomains: [], connectDomains: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('returns an independent accepted receipt, exact sent text and useful fallback without changing structured send fields', async () => {
    const { rpc, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { type: 'message', id: 'sent-1', meta: { chat: '5511999999999' } } }));
    const text = '  Olá 👋\n*Negrito* _Itálico_ ~Tachado~\n```literal *código*```\n`literal _inline_`\n- Item\n* Outro item\n1. Primeiro\n> Citação\n<script>alert(1)</script>  ';
    const startedAt = Date.now();
    const { result } = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ message: { kind: 'text', to: '5511999999999', text } }) });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toEqual({ connectionId, accepted: true, messageId: 'sent-1', conversationId: '5511999999999', jid: '5511999999999', outcome: 'accepted', deliveryStatus: 'unavailable', readStatus: 'unavailable' });
    expect(result._meta?.sendReceipt).toEqual({ text, to: '5511999999999', connectionId, connectionName: 'Personal', state: 'accepted', sentAt: expect.any(String) });
    const sentAt = Date.parse(result._meta!.sendReceipt!.sentAt!);
    expect(sentAt).toBeGreaterThanOrEqual(startedAt);
    expect(sentAt).toBeLessThanOrEqual(Date.now());
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main')!;
    const bridge: SendReceiptBridge = { ontoolinput: undefined, ontoolresult: undefined, ontoolcancelled: undefined };
    mountSendReceipt(root, bridge);
    bridge.ontoolresult!({ ...result, content: [] });
    expect(root.querySelector('.message-text')!.textContent).toBe('  Olá 👋\nNegrito Itálico Tachado\nliteral *código*\nliteral _inline_\nItem\nOutro item\nPrimeiro\nCitação\n<script>alert(1)</script>  ');
    expect(root.querySelector('strong')?.textContent).toBe('Negrito');
    expect(root.querySelector('blockquote')?.textContent).toBe('Citação');
    expect(root.querySelector('script')).toBeNull();
    expect(root.textContent).not.toContain('Personal');
    expect(root.querySelector('time')?.dateTime).toBe(new Date(sentAt).toISOString());
    expect(result.content.at(-1)?.text).toBe(`WaPilot · Mensagem enviada\nDestinatário: 5511999999999\nConexão: Personal\n\n${text}`);
    expect(result.content.map(item => item.text).join('\n')).toContain(text);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).data.attributes.body.text).toBe(text);
    expect(JSON.stringify(auditBindings)).not.toMatch(/Literal|script|instance-secret/);
    const second = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ connectionId: workConnectionId, message: { kind: 'text', to: 'other-chat', text: 'Outro texto' } }) });
    expect(second.result._meta?.sendReceipt).toMatchObject({ text: 'Outro texto', to: 'other-chat', connectionId: workConnectionId });
    expect(result._meta?.sendReceipt?.text).toBe(text);
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('apikey')).toBe('work-instance-secret');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([undefined, workConnectionId])('returns a reply receipt for connection %s without fetching quoted content', async selectedConnectionId => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { type: 'message', id: 'reply-sent' } }));
    const text = '  Minha resposta 👋\n> Uma citação no novo texto  ';
    const { result } = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ connectionId: selectedConnectionId, message: { kind: 'text', to: 'destino', text, replyTo: { messageId: 'original-id', participant: 'autor@s.whatsapp.net' } } }) });
    expect(result).toMatchObject({ structuredContent: { data: { accepted: true, messageId: 'reply-sent' } }, _meta: { sendReceipt: { state: 'accepted', text, to: 'destino', connectionName: 'Personal', connectionId: selectedConnectionId ?? connectionId, isReply: true } } });
    expect(result.content.map(item => item.text).join('\n')).toContain('Em resposta a uma mensagem');
    expect(result.content.map(item => item.text).join('\n')).toContain(text);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).data).toMatchObject({ attributes: { body: { text } }, relationships: { recipient: { data: { id: 'destino' } }, quoted: { data: { type: 'message', id: 'original-id', meta: { participant: 'autor@s.whatsapp.net' } } } } });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe(selectedConnectionId ? 'work-instance-secret' : 'instance-secret');
    const fresh = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ message: { kind: 'text', to: 'outro-destino', text: 'Mensagem independente' } }) });
    expect(fresh.result._meta?.sendReceipt).toMatchObject({ text: 'Mensagem independente', to: 'outro-destino', state: 'accepted' });
    expect(fresh.result._meta?.sendReceipt).not.toHaveProperty('isReply');
    expect(result._meta?.sendReceipt).toMatchObject({ text, isReply: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each(['foreign', 'scope', 'timeout', 'audit'])('keeps the reply receipt safe for %s without repeating the write', async kind => {
    const { rpc, fetcher } = await messageTool(1, undefined, { scopes: kind === 'scope' ? ['mcp:read'] : undefined, auditFails: kind === 'audit' });
    fetcher.mockResolvedValue(kind === 'timeout'
      ? Response.json({ errors: [{ detail: 'private-provider-error' }] }, { status: 504 })
      : Response.json({ jsonapi: { version: '1.1' }, data: { type: 'message', id: 'reply-sent' } }));
    const { result } = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ connectionId: kind === 'foreign' ? foreignConnectionId : undefined, message: { kind: 'text', to: 'destino', text: 'Minha resposta', replyTo: { messageId: 'original-id' } } }) });
    const state = kind === 'audit' ? 'accepted' : kind === 'timeout' ? 'unknown' : 'failed';
    expect(result._meta?.sendReceipt).toMatchObject({ state, isReply: true, text: 'Minha resposta', to: 'destino' });
    expect(result.isError === true).toBe(kind !== 'audit');
    expect(result.content.map(item => item.text).join('\n')).toContain('Em resposta a uma mensagem');
    expect(JSON.stringify(result)).not.toMatch(/private-|instance-secret|global-secret/);
    expect(fetcher).toHaveBeenCalledTimes(kind === 'foreign' || kind === 'scope' ? 0 : 1);
  });
  it.each([
    { defaultCount: 0, code: 'no_default_connection' },
    { defaultCount: 2, code: 'multiple_default_connections' },
    { args: { connectionId: foreignConnectionId }, code: 'connection_not_found' },
    { scopes: ['mcp:read'], code: 'insufficient_scope' },
  ])('confirms rejection before any write while preserving authorization error codes: %j', async ({ defaultCount, args, scopes, code }) => {
    const { rpc, fetcher } = await messageTool(defaultCount ?? 1, undefined, { scopes });
    const { result } = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ ...args, message: { kind: 'text', to: 'destino', text: 'Não enviar' } }) });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code, retryable: false } } }, _meta: { sendReceipt: { state: 'failed', text: 'Não enviar', to: 'destino' } } });
    expect(result._meta?.sendReceipt?.connectionName).toBeUndefined();
    expect(result.content.map(item => item.text).join('\n')).toContain('Falha confirmada');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([['http-error', 503], ['timeout-response', 504], ['invalid-success', 200], ['unreachable', 0]])('leaves an uncertain %s unknown without retry, provider details or false delivery claims', async (kind, status) => {
    const { rpc, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => {
      if (!status) throw new Error('private-network-error');
      return Response.json(kind === 'invalid-success' ? { jsonapi: { version: '1.1' }, data: {} } : { jsonapi: { version: '1.1' }, errors: [{ detail: 'private-provider-body https://private.example' }] }, { status: Number(status) });
    });
    const { result } = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ message: { kind: 'text', to: 'destino', text: 'Meu texto' } }) });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { retryable: false } } }, _meta: { sendReceipt: { state: 'unknown', connectionName: 'Personal' } } });
    expect(result.content.map(item => item.text).join('\n')).toContain('Não foi possível confirmar o envio');
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private-|Evolution|instance-secret|global-secret/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps a local timeout unknown and never repeats the write', async () => {
    vi.useFakeTimers();
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('private-abort')), { once: true });
    }));
    const pending = rpc('tools/call', { name: 'send_message', arguments: sendArguments({ message: { kind: 'text', to: 'destino', text: 'Talvez enviada' } }) });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(8001);
    const { result } = await pending;
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', retryable: false } } }, _meta: { sendReceipt: { state: 'unknown' } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('preserves observed acceptance despite later audit failure', async () => {
    const { rpc, fetcher, auditBindings } = await messageTool(1, undefined, { auditFails: true });
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { type: 'message', id: 'sent-before-failure' } }));
    const { result } = await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ message: { kind: 'text', to: 'destino', text: 'Conteúdo privado' } }) });
    expect(result.isError).not.toBe(true);
    expect(result).toMatchObject({ structuredContent: { data: { accepted: true, messageId: 'sent-before-failure' } }, _meta: { sendReceipt: { state: 'accepted' } } });
    expect(JSON.stringify(auditBindings)).not.toMatch(/private-|Conteúdo privado|instance-secret/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps trusted local read permissions separate from HTTP write scopes', async () => {
    const { rpc, fetcher } = await messageTool(1, ['mcp:read'], { scopes: ['mcp:write'] });
    expect((await rpc('tools/call', { name: 'send_message', arguments: sendArguments({ message: { kind: 'text', to: 'destino', text: 'Não enviar' } }) })).result).toMatchObject({ isError: true, _meta: { sendReceipt: { state: 'failed' } } });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('get_message complete retained message', () => {


  it('reads the complete Unicode text by ID using the default connection without persisting content', async () => {
    const { message, fetcher, auditBindings } = await messageTool();
    const text = 'Olá 👩🏽‍💻 — reunião amanhã.\n'.repeat(200);
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { ...retainedMessage.attributes, body: { text } } } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result).toMatchObject({ structuredContent: { data: { connectionId, message: { id: 'message-1', text, source: '5511999999999', conversationId: '5511999999999', direction: 'inbound', type: 'text/plain', timestamp: '2026-10-15T10:00:00.000Z' } } } });
    expect(result.isError).not.toBe(true);
    expect(String(fetcher.mock.calls[0][0])).toBe('https://evolution.invalid/message/status');
    expect(fetcher.mock.calls[0][1]?.method).toBe('POST');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ data: { type: 'message', id: 'message-1' } });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('instance-secret');
    expect(JSON.stringify(auditBindings)).not.toContain('Olá');
  });

  it.each([
    ['absent', null],
    ['different ID', { ...retainedMessage, id: 'another-message', attributes: { body: { text: 'private-other-message' } } }],
    ['missing ID', { ...retainedMessage, id: undefined }],
  ])('reports a message as absent when the response is %s', async (_kind, data) => {
    const { message, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'message_not_found', status: 404, retryable: false } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toContain('private-other-message');
  });

  it.each(['application/octet-stream', 'text/plain'])('distinguishes unavailable content from legitimate empty text (%s)', async encodingFormat => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat, body: {} } } }));
    expect((await message({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'message_content_unavailable', status: 404, retryable: false } } } });
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat, body: { text: '' } } } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ message: { id: 'message-1', text: '', type: 'text/plain' } });
  });

  it('returns attachment metadata without downloading files, exposing URLs or returning embedded content', async () => {
    const { message, fetcher, auditBindings, run, toMarkdown } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: {
      ...retainedMessage,
      attributes: { encodingFormat: 'image/png', body: {
        text: 'Legenda integral',
        media: { url: 'https://storage.example.test/image.png?signature=private-link', fileName: 'imagem.png' },
        medias: [{ encodingFormat: 'image/png', fileName: 'imagem.png', fileSize: 321, width: 10, height: 20, url: 'https://storage.example.test/image.png?signature=private-link', content: 'private-embedded-bytes' }],
      } },
      meta: { ...retainedMessage.meta, token: 'private-token' },
    } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ message: {
      text: 'Legenda integral', type: 'image/png', media: { mimeType: 'image/png', fileName: 'imagem.png' },
      medias: [{ encodingFormat: 'image/png', fileName: 'imagem.png', fileSize: 321, width: 10, height: 20 }],
    } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(toMarkdown).not.toHaveBeenCalled();
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private-|signature|storage\.example|instance-secret|global-secret/);
    expect(JSON.stringify(auditBindings)).not.toContain('Legenda');
  });

  it('returns the complete caption and attachment metadata when the file URL is no longer retained', async () => {
    const { message, fetcher, auditBindings } = await messageTool();
    const text = 'Legenda integral: reunião amanhã 👩🏽‍💻.\n'.repeat(100);
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: {
      ...retainedMessage,
      attributes: { encodingFormat: 'image/png', body: {
        text, media: { fileName: 'imagem.png', content: 'private-embedded-bytes' },
      } },
    } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ message: {
      id: 'message-1', text, type: 'image/png', media: { mimeType: 'image/png', fileName: 'imagem.png' },
    } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private-|url|instance-secret|global-secret/);
    expect(JSON.stringify(auditBindings)).not.toContain('Legenda');
  });

  it.each([
    ['media.fileName', { encodingFormat: 'application/pdf', filename: 'fallback.pdf', body: { filename: 'other.pdf', media: { fileName: 'contrato.pdf' } } }, { mimeType: 'application/pdf', fileName: 'contrato.pdf' }],
    ['attributes.filename', { encodingFormat: 'application/octet-stream', filename: 'contrato.pdf', body: { media: {} } }, { mimeType: 'application/octet-stream', fileName: 'contrato.pdf' }],
    ['body.filename', { encodingFormat: 'application/pdf', body: { filename: 'contrato.pdf' } }, { mimeType: 'application/pdf', fileName: 'contrato.pdf' }],
    ['media.encodingFormat', { encodingFormat: 'application/octet-stream', body: { media: { encodingFormat: 'image/png' } } }, { mimeType: 'image/png' }],
  ])('returns attachment metadata from %s without a caption or retained URL', async (_field, attributes, media) => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ message: { id: 'message-1', media } });
    expect(result.structuredContent.data).not.toMatchObject({ message: { contentUnavailable: true } });
    expect(result.structuredContent.data).not.toMatchObject({ message: { text: expect.any(String) } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps an empty attachment object unavailable when only ID, time and generic format remain', async () => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: {
      ...retainedMessage, attributes: { at: 1792058400000, encodingFormat: 'application/octet-stream', body: { media: {} } },
    } }));
    expect((await message({ messageId: 'message-1' })).result).toMatchObject({
      isError: true, structuredContent: { data: { error: { code: 'message_content_unavailable', status: 404 } } },
    });
  });

  it.each([503, 504])('reports safe lookup failures and auditing for HTTP %s', async status => {
    const { message, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, errors: [{ detail: 'Evolution Go private-content https://storage.example.test/?signature=private-link token=private-token' }] }, { status }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: status === 504 ? 'dependency_timeout' : 'message_unavailable', operation: 'get_message', status, retryable: true } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/Evolution|private-|signature|storage\.example|instance-secret|global-secret/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('uses an explicit owned connection even without a default, and blocks another user\'s connection', async () => {
    const { message, fetcher, auditBindings } = await messageTool(0);
    fetcher.mockImplementation(async url => Response.json({ jsonapi: { version: '1.1' }, data: String(url).includes('/message/search') ? [retainedMessage] : retainedMessage }));
    const { result } = await message({ connectionId: workConnectionId, messageId: ' message-1 ' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ connectionId: workConnectionId, message: { id: 'message-1' } });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('work-instance-secret');
    fetcher.mockClear();
    const blocked = (await message({ connectionId: foreignConnectionId, messageId: 'message-1' })).result;
    expect(blocked).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify({ result, blocked, auditBindings })).not.toContain('foreign-instance-secret');
  });

  it.each([[0, 'no_default_connection'], [2, 'multiple_default_connections']])('rejects default count %s before reading a message', async (count, code) => {
    const { message, fetcher } = await messageTool(Number(count));
    expect((await message({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([{}, { messageId: ' ' }, { messageId: null }, { messageId: 'x'.repeat(201) }, { messageId: 'message-1', url: 'https://attacker.example/file' }])('rejects invalid complete-message input before external calls: %j', async args => {
    const { message, fetcher } = await messageTool();
    expect((await message(args)).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reports a message not retained by the service without leaking the error body', async () => {
    const { message, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, errors: [{ detail: 'private-content' }] }, { status: 404 }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'message_not_found', status: 404 } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toContain('private-content');
  });
});

describe('PDF text HTTP MCP output', () => {
  it('rejects a foreign connection before downloading or converting the document', async () => {
    const { document, fetcher, toMarkdown } = await messageTool();
    expect((await document({ connectionId: foreignConnectionId, messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it.each([[0, 'no_default_connection'], [2, 'multiple_default_connections']])('rejects default count %s before reading a PDF', async (count, code) => {
    const { document, fetcher, toMarkdown } = await messageTool(Number(count));
    expect((await document({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code } } } });
    expect(fetcher).not.toHaveBeenCalled();
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it.each([{}, { messageId: ' ' }, { messageId: null }, { messageId: 'x'.repeat(201) }, { messageId: 'message-1', url: 'https://attacker.example/document.pdf' }, { messageId: 'message-1', dataBase64: 'AAAA' }])('rejects invalid document input before external calls: %j', async args => {
    const { document, fetcher, toMarkdown } = await messageTool();
    expect((await document(args)).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it.each([
    'https://attacker.example/document.pdf',
    'https://storage.example.test.attacker.example/document.pdf',
    'http://storage.example.test/document.pdf',
    'https://user:password@storage.example.test/document.pdf',
    'https://storage.example.test/document.pdf#fragment',
    'https://evolution.invalid/document.pdf',
    'data:application/pdf;base64,AAAA',
  ])('rejects an unsafe PDF source: %s', async url => {
    const { document, fetcher, toMarkdown, env } = await messageTool();
    env.DOCUMENT_STORAGE_ORIGINS += ',https://evolution.invalid';
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf(url) }));
    expect((await document({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'document_unavailable', status: 404 } } } });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it.each(['image/png', 'text/html', 'application/msword'])('rejects non-PDF messages before accessing storage: %s', async mime => {
    const { document, fetcher, toMarkdown } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf(undefined, mime) }));
    expect((await document({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'incompatible_include', status: 400 } } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it('fails closed when the document storage allowlist is absent', async () => {
    const { document, fetcher, toMarkdown, env } = await messageTool();
    delete env.DOCUMENT_STORAGE_ORIGINS;
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    expect((await document({ messageId: 'message-1' })).result.isError).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it.each([
    ['redirect', 302, 'document_unavailable', 502],
    ['timeout', 504, 'dependency_timeout', 504],
    ['invalid bytes', 200, 'document_unavailable', 415],
  ])('rejects storage %s without conversion or exposing its body', async (_kind, status, code, expectedStatus) => {
    const { document, fetcher, toMarkdown, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => new Response('private-body', { status: Number(status), headers: { location: 'https://attacker.example/document.pdf' } }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    const { result } = await document({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code, status: expectedStatus, retryable: false } } } });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(toMarkdown).not.toHaveBeenCalled();
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private-body|attacker/);
  });

  it.each(['declared', 'streamed'])('enforces the input limit on %s bytes', async kind => {
    const { document, fetcher, toMarkdown } = await messageTool();
    const bytes = Buffer.from('%PDF-' + 'x'.repeat(1020));
    fetcher.mockImplementation(async () => new Response(bytes, { headers: kind === 'declared' ? { 'content-length': '1025' } : {} }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    expect((await document({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'media_too_large', status: 413 } } } });
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it.each([null, { format: 'error', error: 'private-conversion-error' }, { format: 'markdown' }, { format: 'html', data: 'private-output' }])('sanitizes invalid conversion results and auditing: %j', async conversion => {
    const { document, fetcher, toMarkdown, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => new Response('%PDF-1.7'))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    toMarkdown.mockResolvedValue(conversion);
    const { result } = await document({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'document_conversion_failed', status: 502, retryable: false } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private/);
    expect(toMarkdown).toHaveBeenCalledTimes(1);
  });

  it('sanitizes thrown conversion failures without replaying the PDF', async () => {
    const { document, fetcher, toMarkdown, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => new Response('%PDF-1.7'))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    toMarkdown.mockRejectedValue(new Error('Cloudflare token=private-token https://storage.example.test/?signature=private-link'));
    const { result } = await document({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'document_conversion_failed', retryable: false } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/Cloudflare|private|signature/);
    expect(toMarkdown).toHaveBeenCalledTimes(1);
  });

  it('reports unavailable reading before downloading when the AI binding is absent', async () => {
    const { document, fetcher, env } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    delete env.AI;
    expect((await document({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'document_reading_unavailable', status: 503 } } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(['deadline', 'client'])('stops waiting for a stalled conversion on %s cancellation', async kind => {
    const { document, fetcher, toMarkdown } = await messageTool();
    const controller = new AbortController();
    let started!: () => void;
    const converting = new Promise<void>(resolve => { started = resolve; });
    fetcher.mockImplementation(async () => new Response('%PDF-1.7'))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }))
      .mockResolvedValueOnce(Response.json({ jsonapi: { version: '1.1' }, data: retainedPdf() }));
    toMarkdown.mockImplementation(() => { started(); return new Promise(() => {}); });
    vi.useFakeTimers();
    const response = document({ messageId: 'message-1' }, controller.signal);
    await converting;
    if (kind === 'client') controller.abort();
    else await vi.advanceTimersByTimeAsync(60_000);
    const completed = await response;
    if (kind === 'client') expect(completed.status).toBe(499);
    else expect(completed.result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'request_deadline_exceeded', retryable: false } } } });
    expect(toMarkdown).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });



  it('rejects oversized extraction instead of silently returning a partial document', async () => {
    const { document, fetcher, toMarkdown } = await messageTool();
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response('%PDF-1.7\nlarge')
      : Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'application/pdf', body: { media: { url: 'https://storage.example.test/large.pdf' } } } } }));
    toMarkdown.mockResolvedValue({ format: 'markdown', data: 'x'.repeat(200_001) });
    expect((await document({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'document_text_too_large', status: 413, retryable: false } } } });
  });

  it('reports missing extractable text with an explicit OCR limitation', async () => {
    const { document, fetcher, toMarkdown } = await messageTool();
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response('%PDF-1.7\nscan')
      : Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'application/pdf', body: { media: { url: 'https://storage.example.test/scan.pdf' } } } } }));
    toMarkdown.mockResolvedValue({ format: 'markdown', data: '  \n ' });
    const { result } = await document({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'no_document_text', status: 422, retryable: false } } } });
    expect(JSON.stringify(result)).toContain('OCR');
  });

  it.each([false, true])('returns PDF text from the owned connection without private media or credentials for fromMe=%s', async fromMe => {
    const { document, fetcher, toMarkdown, auditBindings } = await messageTool();
    const bytes = Buffer.from('%PDF-1.7\nprivate-document-bytes');
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(bytes)
      : Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, meta: { ...retainedMessage.meta, fromMe }, attributes: { encodingFormat: 'application/pdf', body: { text: 'private-caption', media: { url: 'https://storage.example.test/contract.pdf?signature=private-link' } } } } }));
    const { result } = await document({ connectionId: workConnectionId, messageId: 'message-1' });
    expect(result).toMatchObject({ structuredContent: { data: { connectionId: workConnectionId, messageId: 'message-1', documentText: '# Contrato\nPagamento até 15 de novembro.' } } });
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('work-instance-secret');
    expect(fetcher.mock.calls[2][1]).toMatchObject({ redirect: 'manual', credentials: 'omit' });
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).get('apikey')).toBeNull();
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).get('authorization')).toBeNull();
    const file = toMarkdown.mock.calls[0][0];
    expect(file.name).toBe('document.pdf');
    expect(file.blob.type).toBe('application/pdf');
    expect(Buffer.from(await file.blob.arrayBuffer())).toEqual(bytes);
    expect(toMarkdown.mock.calls[0][1]).toMatchObject({ conversionOptions: { pdf: { metadata: false, images: { convert: false } } } });
    expect(JSON.stringify(result)).not.toMatch(/private-link|signature|instance-secret|global-secret|private-document-bytes/);
    expect(JSON.stringify(auditBindings)).not.toMatch(/Contrato|Pagamento|private|signature|instance-secret|global-secret/);
  });
});

describe('audio transcription HTTP MCP output', () => {


  it.each([false, true])('returns only the transcript and message context for fromMe=%s', async (fromMe) => {
    const { audio, fetcher, run, auditBindings } = await messageTool();
    const bytes = Buffer.from('OggS-private-audio-bytes');
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response(bytes)
      : Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'audio/ogg', body: { text: 'private-caption', media: { url: 'https://storage.example.test/voice.ogg?signature=private-link' } } }, meta: { chat: '5511999999999', fromMe } } }));
    const { result } = await audio({ connectionId: workConnectionId, messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ data: { connectionId: workConnectionId, messageId: 'message-1', transcript: 'Reunião amanhã às dez.' } });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('work-instance-secret');
    expect(run).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toMatch(/private-link|signature|private-timestamps|instance-secret|global-secret|private-audio-bytes/);
    expect(JSON.stringify(auditBindings)).not.toMatch(/Reunião|private|signature|instance-secret|global-secret/);
    expect(auditBindings).toHaveLength(1);
    fetcher.mockClear();
    run.mockClear();
    expect((await audio({ connectionId: foreignConnectionId, messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each([[0, 'no_default_connection'], [2, 'multiple_default_connections']])('rejects default count %s before retrieving audio', async (count, code) => {
    const { audio, fetcher, run } = await messageTool(Number(count));
    expect((await audio({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code } } } });
    expect(fetcher).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it.each([{}, { messageId: ' ' }, { messageId: null }, { messageId: 'x'.repeat(201) }, { messageId: 'message-1', url: 'https://attacker.example/voice.ogg' }, { messageId: 'message-1', dataBase64: 'AAAA' }])('rejects invalid audio inputs before HTTP or AI: %j', async (args) => {
    const { audio, fetcher, run } = await messageTool();
    expect((await audio(args)).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('sanitizes inference errors and audit metadata and discourages automatic retries', async () => {
    const { audio, fetcher, run, auditBindings } = await messageTool();
    fetcher.mockImplementation(async url => String(url).startsWith('https://storage.example.test/') ? new Response('OggS-test')
      : Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'audio/ogg', body: { media: { url: 'https://storage.example.test/voice.ogg?signature=private-link' } } } } }));
    run.mockRejectedValue(new Error('Cloudflare Whisper token=private-token private-transcript https://storage.example.test/voice.ogg?signature=private-link'));
    const { result } = await audio({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'transcription_failed', status: 502, retryable: false, operation: 'get_message' } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/Cloudflare|Whisper|private|signature|instance-secret|global-secret/);
    expect(run).toHaveBeenCalledTimes(1);
    expect(auditBindings).toHaveLength(1);
  });

  it('reports unavailable transcription without downloading when the AI binding is absent', async () => {
    const { audio, env, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'audio/ogg', body: { media: { url: 'https://storage.example.test/voice.ogg' } } } } }));
    delete env.AI;
    expect((await audio({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'transcription_unavailable', status: 503, retryable: false } } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('image content native MCP output', () => {
  it('advertises an image-reading tool and returns actual pixels without private URLs, captions or credentials', async () => {
    const { rpc, image, fetcher, auditBindings } = await messageTool();
    const listed = await rpc<{ tools: Array<{ name: string; annotations: { readOnlyHint: boolean }; inputSchema: { required: string[]; additionalProperties: boolean } }> }>('tools/list');
    expect(listed.result.tools.find(tool => tool.name === 'get_message')).toMatchObject({ annotations: { readOnlyHint: true }, inputSchema: { additionalProperties: false } });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ZkAAAAASUVORK5CYII=', 'base64');
    fetcher.mockImplementation(async (url) => String(url).startsWith('https://storage.example.test/') ? new Response(png)
      : Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'image/png', body: { text: 'private-caption', media: { url: 'https://storage.example.test/image.png?signature=private-link' } } } } }));
    const { result } = await image({ connectionId: workConnectionId, messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.content).toContainEqual({ type: 'image', mimeType: 'image/png', data: png.toString('base64') });
    expect(result.structuredContent).toMatchObject({ data: { connectionId: workConnectionId, messageId: 'message-1', mimeType: 'image/png' } });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('work-instance-secret');
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/private-link|signature|instance-secret|global-secret/);
    fetcher.mockClear();
    expect((await image({ connectionId: foreignConnectionId, messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found' } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([[0, 'no_default_connection'], [2, 'multiple_default_connections']])('rejects default count %s before retrieving any image', async (count, code) => {
    const { image, fetcher } = await messageTool(Number(count));
    expect((await image({ messageId: 'message-1' })).result).toMatchObject({ isError: true, structuredContent: { data: { error: { code } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([{}, { messageId: ' ' }, { messageId: null }, { messageId: 'x'.repeat(201) }, { messageId: 'message-1', url: 'https://attacker.example/image.png' }])('rejects invalid image inputs before HTTP requests: %j', async (args) => {
    const { image, fetcher } = await messageTool();
    expect((await image(args)).result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps lookup errors and auditing free of private provider details', async () => {
    const { image, fetcher, auditBindings } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, errors: [{ detail: 'https://storage.example.test/image.png?signature=private-link token=private-token' }] }, { status: 503 }));
    const { result } = await image({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { operation: 'get_message', status: 503 } } } });
    expect(JSON.stringify({ result, auditBindings })).not.toMatch(/signature|private-link|private-token|instance-secret|global-secret/);
    expect(auditBindings).toHaveLength(1);
  });
});

describe('search_messages retained conversation search', () => {


  it('combines a contact number, text and limit in the selected connection request', async () => {
    const { call, fetcher } = await messageTool();
    const response = await call({ conversationId: '5511999999999', text: 'Reunião', limit: 10 });
    expect(response.result).toMatchObject({ structuredContent: { data: { items: [{ id: 'message-1', text: 'Reunião amanhã', conversationId: '5511999999999', source: '5511999999999', timestamp: '2026-10-15T10:00:00.000Z', type: 'text/plain' }], hasMore: false } } });
    const request = new URL(String(fetcher.mock.calls[0][0]));
    expect(request.pathname).toBe('/message/search');
    expect(Object.fromEntries(request.searchParams)).toEqual({ identifier: '5511999999999', q: 'Reunião', limit: '11' });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('instance-secret');
    expect(JSON.parse(response.result.content[0].text)).toEqual(response.result.structuredContent);
  });

  it('trims a copied individual JID and searches without text using the default limit', async () => {
    const { call, fetcher } = await messageTool();
    await call({ conversationId: '  5511999999999@s.whatsapp.net  ' });
    expect(Object.fromEntries(new URL(String(fetcher.mock.calls[0][0])).searchParams)).toEqual({ identifier: '5511999999999@s.whatsapp.net', limit: '26' });
  });

  it('selects an explicit owned connection before searching a group with the maximum limit', async () => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: [{ ...retainedMessage, meta: { chat: '120363123456789@g.us', fromMe: false } }] }));
    const response = await call({ connectionId: workConnectionId, conversationId: '120363123456789@g.us', limit: 50 });
    expect(response.result.structuredContent.data).toMatchObject({ items: [{ conversationId: '120363123456789@g.us' }] });
    expect(Object.fromEntries(new URL(String(fetcher.mock.calls[0][0])).searchParams)).toEqual({ identifier: '120363123456789@g.us', limit: '50' });
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('apikey')).toBe('work-instance-secret');
  });

  it('does not query messages for a connection owned by another user', async () => {
    const { call, fetcher } = await messageTool();
    const response = await call({ connectionId: foreignConnectionId, conversationId: '5511999999999' });
    expect(response.result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'connection_not_found', status: 404, operation: 'search_messages' } } } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    [{}, { limit: '26' }],
    [{ text: ' Reunião ' }, { q: 'Reunião', limit: '26' }],
  ])('preserves unfiltered searches for existing arguments %j', async (args, expectedQuery) => {
    const { call, fetcher } = await messageTool();
    const response = await call(args);
    expect(Object.fromEntries(new URL(String(fetcher.mock.calls[0][0])).searchParams)).toEqual(expectedQuery);
    expect(response.result.structuredContent.data).toMatchObject({ items: [{ id: 'message-1' }], hasMore: false });
  });

  it('preserves a sanitized error envelope for filtered searches', async () => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, errors: [{ status: '401', title: 'Unauthorized', detail: 'token=private-value' }], meta: { privatePayload: 'hidden' } }, { status: 401 }));
    const response = await call({ conversationId: '5511999999999' });
    expect(response.result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'service_request_failed', status: 401, retryable: false, operation: 'search_messages', message: 'WaPilot could not authorize access to the selected WhatsApp connection (HTTP 401).' } } } });
    expect(JSON.parse(response.result.content[0].text)).toEqual(response.result.structuredContent);
    expect(JSON.stringify(response)).not.toMatch(/private-value|privatePayload|hidden|instance-secret|global-secret/);
  });

  it('rejects an empty conversation identifier without querying all conversations', async () => {
    const { call, fetcher } = await messageTool();
    const response = await call({ conversationId: '   ' });
    expect(response.result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['', null, 5511999999999, true, {}, []])('rejects invalid conversation identifier %j before querying messages', async (conversationId) => {
    const { call, fetcher } = await messageTool();
    const response = await call({ conversationId });
    expect(response.result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects conversation identifiers longer than 200 characters', async () => {
    const { call, fetcher } = await messageTool();
    const response = await call({ conversationId: '1'.repeat(201) });
    expect(response.result.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('search_messages encrypted update outcomes', () => {
  it('returns decoded edits with their target and discards private update fields', async () => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: [{
      ...retainedMessage,
      id: 'edit-1',
      attributes: { at: 1792058400000, encodingFormat: 'text/plain', body: { text: 'Reunião às onze' } },
      meta: { ...retainedMessage.meta, update: { kind: 'message_edit', state: 'decoded', targetId: 'original-1', ciphertext: 'private-ciphertext', error: 'private-error' } },
      relationships: { ...retainedMessage.relationships, target: { data: { type: 'message', id: 'original-1' } } },
    }] }));
    const { result } = await call({});
    expect(result.structuredContent.data).toMatchObject({ items: [{
      id: 'edit-1', text: 'Reunião às onze', type: 'text/plain',
      update: { kind: 'message_edit', state: 'decoded', targetId: 'original-1' },
    }] });
    expect(result.structuredContent.data).not.toMatchObject({ items: [{ contentUnavailable: true }] });
    expect(JSON.stringify(result)).not.toMatch(/private-ciphertext|private-error|ciphertext/);
  });

  it('reads a decoded edit through get_message without changing its identity', async () => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: {
      ...retainedMessage,
      attributes: { at: 1792058400000, encodingFormat: 'text/plain', body: { text: 'Texto editado' } },
      meta: { ...retainedMessage.meta, update: { kind: 'message_edit', state: 'decoded', targetId: 'original-1' } },
    } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ message: {
      id: 'message-1', text: 'Texto editado',
      update: { kind: 'message_edit', state: 'decoded', targetId: 'original-1' },
    } });
  });

  it('keeps decoded metadata separate from unavailable retained content', async () => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: [{
      ...retainedMessage,
      attributes: { at: 1792058400000, encodingFormat: 'application/octet-stream' },
      meta: { ...retainedMessage.meta, update: { kind: 'message_edit', state: 'decoded', targetId: 'original-1' } },
    }] }));
    const { result } = await call({});
    expect(result.structuredContent.data).toMatchObject({ items: [{
      contentUnavailable: true,
      update: { kind: 'message_edit', state: 'decoded', targetId: 'original-1' },
    }] });
    expect(result.structuredContent.data).toMatchObject({items:[{contentUnavailableReason:'not_retained_or_unknown'}]});
  });

  it.each(['missing_original_secret', 'decryption_failed', 'invalid_target'])('explains unavailable updates with %s', async reason => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: [{
      ...retainedMessage,
      attributes: { at: 1792058400000, encodingFormat: 'application/octet-stream' },
      meta: { ...retainedMessage.meta, update: { kind: 'message_edit', state: 'unavailable', reason, targetId: 'original-1', rawError: 'private-error' } },
    }] }));
    const { result } = await call({});
    expect(result.structuredContent.data).toMatchObject({ items: [{
      contentUnavailable: true, contentUnavailableReason: reason,
      update: { kind: 'message_edit', state: 'unavailable', reason, targetId: 'original-1' },
    }] });
    expect(JSON.stringify(result)).not.toContain('private-error');
  });

  it('identifies unsupported updates instead of treating them as empty text', async () => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: [{
      ...retainedMessage,
      attributes: { at: 1792058400000, encodingFormat: 'application/octet-stream' },
      meta: { ...retainedMessage.meta, update: { kind: 'poll_edit', state: 'unsupported', reason: 'unsupported_subtype', targetId: 'poll-1' } },
    }] }));
    const { result } = await call({});
    expect(result.structuredContent.data).toMatchObject({ items: [{
      type: 'application/vnd.whatsapp.update',
      update: { kind: 'poll_edit', state: 'unsupported', reason: 'unsupported_subtype', targetId: 'poll-1' },
    }] });
    expect(result.structuredContent.data).not.toMatchObject({ items: [{ contentUnavailable: true }] });
  });

  it.each([
    { kind: 'private-error', state: 'unavailable', reason: 'decryption_failed' },
    { kind: 'message_edit', state: 'unavailable', reason: 'private-error' },
    { kind: 'message_edit', state: 'decoded' },
    { kind: 'message_edit', state: 'private-error' },
    { kind: 'message_edit', state: 'unavailable', reason: 'decryption_failed', targetId: { ciphertext: 'private-error' } },
  ])('ignores malformed update metadata and preserves legacy unavailable behavior', async update => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: [{
      ...retainedMessage,
      attributes: { at: 1792058400000, encodingFormat: 'application/octet-stream' },
      meta: { ...retainedMessage.meta, update },
    }] }));
    const { result } = await call({});
    expect(result.structuredContent.data).toMatchObject({ items: [{ contentUnavailable: true }] });
    expect(JSON.stringify(result)).not.toMatch(/private-error|ciphertext|"update"/);
  });
});

it.each(['missing_original_secret', 'decryption_failed', 'invalid_target'])('keeps the %s diagnosis in get_message errors after integration', async reason => {
  const { message, fetcher } = await messageTool();
  fetcher.mockImplementation(async () => Response.json({jsonapi:{version:'1.1'},data:{...retainedMessage,
    attributes:{encodingFormat:'application/octet-stream'},
    meta:{...retainedMessage.meta,update:{kind:'message_edit',state:'unavailable',reason,targetId:'original-1',rawError:'private-diagnosis'}}}}));
  const { result } = await message({messageId:'message-1'});
  expect(result.structuredContent.data).toMatchObject({contentUnavailable:true,contentUnavailableReason:reason,messageType:'application/octet-stream',error:{code:'message_content_unavailable'}});
  expect(JSON.stringify(result)).not.toContain('private-diagnosis');
});

it('returns unsupported update metadata through get_message without inventing missing text', async () => {
  const { message, fetcher } = await messageTool();
  fetcher.mockImplementation(async () => Response.json({jsonapi:{version:'1.1'},data:{...retainedMessage,
    attributes:{encodingFormat:'application/octet-stream'},
    meta:{...retainedMessage.meta,update:{kind:'poll_edit',state:'unsupported',reason:'unsupported_subtype',targetId:'poll-1'}}}}));
  const { result } = await message({messageId:'message-1'});
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent.data).toMatchObject({message:{type:'application/vnd.whatsapp.update',update:{state:'unsupported',reason:'unsupported_subtype'}}});
});

describe('native history diagnostics', () => {
  it.each(['unsupported_action', 'native_media_unavailable', 'duplicate_poll_options'])('reports partial native content for %s', async reason => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'application/vnd.whatsapp.interactive', body: { interactive: { kind: 'native', text: 'Retained part' } } }, meta: { content: { version: 1, state: 'partial', reason, rawMessage: 'private' } } } }));
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: {  } } });
    expect(result.isError).not.toBe(true);
    expect(result).toMatchObject({ structuredContent: { data: { message: { contentPartial: true, contentDiagnostic: { state: 'partial', reason } } } } });
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it.each(['missing_original_secret', 'decryption_failed'])('preserves safe unavailable diagnosis for %s', async reason => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, attributes: { encodingFormat: 'application/vnd.whatsapp.event-response', body: {} }, meta: { content: { version: 1, state: 'unavailable', reason, targetId: 'event' } } } }));
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: {  } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { contentUnavailable: true, contentUnavailableReason: reason, contentDiagnostic: { version: 1, state: 'unavailable', reason, targetId: 'event' } } } });
  });
  it('omits unknown provider diagnostic reasons', async () => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, meta: { content: { version: 1, state: 'partial', reason: 'private-provider-input' } } } }));
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: {  } } });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-provider-input');
    expect(result).toMatchObject({ structuredContent: { data: { message: { contentPartial: true, contentDiagnostic: { version: 1, state: 'partial' } } } } });
  });
});

describe('versioned message observations', () => {
  const observedAt = 1794790925000;
  const recoveryStep = 'Keep the same connection and message ID. You may inspect this state again later. Do not automatically resend the message or repeatedly request content processing.';
  const explanations = {
    receipt_only: 'WaPilot observed a delivery or read receipt for this message ID, but has not observed the original message in this connection. This record is not message content.',
    pending_decryption: 'WaPilot observed the message, but its content is awaiting decryption. Content may become available after WhatsApp resends the message; recovery is not guaranteed.',
  };
  const incomplete = (state: 'receipt_only' | 'pending_decryption', id = 'message-1') => ({
    ...retainedMessage, id,
    attributes: { at: observedAt, encodingFormat: 'application/octet-stream', body: {} },
    meta: { ...retainedMessage.meta, observation: { version: 1, state, observedAt, timestampSource: state === 'receipt_only' ? 'receipt' : 'message' }, delivery: { version: 1, state: 'read', at: observedAt - 1000 } },
  });

  it.each([undefined, { version: 1, state: 'original_received', observedAt, timestampSource: 'message' }, { version: 2, state: 'receipt_only', observedAt, timestampSource: 'receipt' }])('preserves retained content for old, current and future providers', async observation => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...retainedMessage, meta: { ...retainedMessage.meta, observation, delivery: { version: 2, state: 'read', at: observedAt } } } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ message: { text: 'Reunião amanhã', source: '5511999999999' } });
    expect(result.structuredContent.data).not.toHaveProperty('availability');
    expect(result.structuredContent.data).not.toHaveProperty('message.delivery');
    if (observation?.version === 1) expect(result.structuredContent.data).toHaveProperty('message.observation', observation);
    else expect(result.structuredContent.data).not.toHaveProperty('message.observation');
  });

  it.each(['receipt_only', 'pending_decryption'] as const)('reads %s as successful JSON state', async state => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: incomplete(state) }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ encodingFormat: 'application/json', message: { observation: { version: 1, state }, delivery: { state: 'read' }, contentUnavailable: true, contentUnavailableReason: state }, availability: { state, reason: state, message: explanations[state], recovery: { action: 'inspect_message', tool: 'get_message', steps: [recoveryStep] } } });
    expect(result.structuredContent.data).not.toHaveProperty('error');
    if (state === 'receipt_only') {
      expect(result.structuredContent.data).toMatchObject({ message: { direction: 'unknown', messageType: 'unknown' } });
      for (const field of ['source', 'timestamp', 'type', 'media']) expect(result.structuredContent.data).not.toHaveProperty(`message.${field}`);
    } else expect(result.structuredContent.data).toMatchObject({ message: { direction: 'inbound', source: '5511999999999', timestamp: new Date(observedAt).toISOString() } });
  });

  it.each(['receipt_only', 'pending_decryption'] as const)('blocks explicit content for %s before processing', async state => {
    const { rpc, fetcher, run, toMarkdown } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: incomplete(state) }));
    for (const encodingFormat of ['image/*', 'application/pdf', 'application/octet-stream']) {
      const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { encodingFormat } } });
      expect(result).toMatchObject({ isError: true, structuredContent: { data: { message: { observation: { state } }, availability: { message: explanations[state] }, error: { code: 'message_content_pending', status: 409, retryable: false, recovery: { action: 'inspect_message', steps: [recoveryStep] } } } } });
    }
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(run).not.toHaveBeenCalled();
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it('preserves pending state and marks optional processing partial', async () => {
    const { rpc, fetcher, run, toMarkdown } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: incomplete('pending_decryption') }));
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { include: ['transcript', 'document-text', 'metadata', 'attachments'] } } });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { partial: true, message: { observation: { state: 'pending_decryption' } }, availability: { state: 'pending_decryption' }, errors: [{ part: 'transcript', error: { code: 'message_content_pending', status: 409 } }, { part: 'document-text', error: { code: 'message_content_pending' } }, { part: 'metadata', error: { code: 'message_content_pending' } }, { part: 'attachments', error: { code: 'message_content_pending' } }] } } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(toMarkdown).not.toHaveBeenCalled();
  });

  it('includes an incomplete quoted target without failing the parent', async () => {
    const { rpc, fetcher } = await messageTool();
    fetcher.mockImplementation(async (_url, init) => Response.json({ jsonapi: { version: '1.1' }, data: JSON.parse(String(init?.body)).data.id === 'quoted-1' ? incomplete('receipt_only', 'quoted-1') : { ...retainedMessage, meta: { ...retainedMessage.meta, quotedId: 'quoted-1' } } }));
    const { result } = await rpc('tools/call', { name: 'get_message', arguments: { messageId: 'message-1', options: { include: ['quoted'] } } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ quoted: { direction: 'unknown', observation: { state: 'receipt_only' } } });
    expect(result.structuredContent.data).not.toHaveProperty('quoted.source');
    expect(result.structuredContent.data).not.toHaveProperty('quoted.timestamp');
  });

  it.each([undefined, { version: 2, state: 'receipt_only', observedAt, timestampSource: 'receipt' }, { version: 1, state: 'receipt_only', observedAt, timestampSource: 'message' }])('keeps unrecognized markers on the legacy path', async observation => {
    const { message, fetcher } = await messageTool();
    fetcher.mockImplementation(async () => Response.json({ jsonapi: { version: '1.1' }, data: { ...incomplete('receipt_only'), meta: { ...retainedMessage.meta, observation } } }));
    const { result } = await message({ messageId: 'message-1' });
    expect(result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'message_content_unavailable', status: 404 } } } });
    expect(result.structuredContent.data).not.toHaveProperty('availability');
  });

  it('forwards receipt inspection before provider pagination and keeps receipt timestamps private', async () => {
    const { call, fetcher } = await messageTool();
    fetcher.mockImplementation(async url => {
      const before = new URL(String(url)).searchParams.get('before');
      return Response.json({ jsonapi: { version: '1.1' }, data: before ? [incomplete('receipt_only', 'third')] : [incomplete('receipt_only', 'first'), { ...incomplete('receipt_only', 'second'), attributes: { at: observedAt - 1000 } }, { ...incomplete('receipt_only', 'third'), attributes: { at: observedAt - 2000 } }] });
    });
    const { result } = await call({ includeReceiptOnly: true, offset: 1, limit: 1 });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent.data).toMatchObject({ items: [{ id: 'second', observation: { state: 'receipt_only' } }], hasMore: true });
    for (const [url] of fetcher.mock.calls) expect(new URL(String(url)).searchParams.get('includeReceiptOnly')).toBe('true');
    expect(result.structuredContent.data).not.toHaveProperty('items.0.timestamp');
  });
});
