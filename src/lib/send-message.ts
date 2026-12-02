import { z } from 'zod';
import { sha256 } from './db';
import { approvedMediaOrigins } from './media-origins';
import { OptionsError } from './mcp-options';
import type { Env } from '../types';
import type { SendReceipt } from './send-receipt';

const identifier = z.string().trim().min(1).max(200);
const text = z.string().min(1).max(10000);
const label = z.string().trim().min(1).max(200);
const httpsUrl = z.string().url().max(4096).refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
}, 'WaPilot requires an HTTPS URL without credentials or a fragment.');
const previewUrl = httpsUrl.refine(value => /^[A-Za-z0-9:/?@!$&'()*+,;=%._-]+$/.test(value), 'WaPilot link-preview URLs require percent-encoding for unsupported characters.');
const previewUrls = (value: string) => value.match(/https?:\/\/[^\s]+/g) ?? [];
const mime = z.string().trim().min(3).max(200).describe('MIME type matching the message kind: JPEG/PNG/WebP images, MP4 video, audio/* voice notes, application/* documents, or GIF/MP4 looping media.');
const replyTo = z.object({
  messageId: identifier.describe('Identifier of the message being quoted in this conversation.'),
  participant: identifier.optional().describe('Author JID of a quoted group message, when needed.'),
}).strict();
const mentions = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }).strict(),
  z.object({ kind: z.literal('users'), jids: z.array(identifier).min(1).max(100) }).strict(),
]);
const chat = {
  to: z.string().trim().min(3).max(200).describe('Recipient number, individual JID, or group JID.'),
  replyTo: replyTo.optional(),
  delayMs: z.number().int().min(0).max(5000).optional().describe('Typing delay in milliseconds, at most 5000.'),
  formatJid: z.boolean().optional(),
  mentions: mentions.optional(),
};
const interactiveChat = { to: chat.to, replyTo: chat.replyTo, delayMs: chat.delayMs, formatJid: chat.formatJid };
const customId = { customMessageId: identifier.optional().describe('Optional WhatsApp message ID. This does not replace idempotencyKey.') };
const dataUrl = z.string().describe('Read the file bytes and supply a data URL: data:<mime>;base64,<bytes>.');
const mediaUrl = z.string().min(1).describe('A Base64 data URL for this media type, or an approved HTTPS media URL.');
const dataUrlPrefix = /^data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+);base64,/i;

function parseMediaDataUrl(url: string, path: string) {
  const prefix = dataUrlPrefix.exec(url.slice(0, 220));
  if (!prefix || prefix[1].length > 200) throw new SendMessageInputError('invalid_base64', 400, 'Expected a Base64 media data URL.', path);
  return { mimeType: prefix[1].toLowerCase(), dataBase64: url.slice(prefix[0].length) };
}

const source = z.object({
  kind: z.literal('base64'),
  dataBase64: z.string(),
}).strict();
const media = { ...chat, ...customId, mimeType: mime, source, caption: z.string().max(2000).optional() };
const button = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reply'), label, id: identifier }).strict(),
  z.object({ kind: z.literal('copy'), label, code: text }).strict(),
  z.object({ kind: z.literal('url'), label, url: httpsUrl }).strict(),
  z.object({ kind: z.literal('call'), label, phoneNumber: identifier }).strict(),
]);
const buttonSet = z.array(button).min(1).max(10).superRefine((buttons, ctx) => {
  const replies = buttons.filter(item => item.kind === 'reply').length;
  if (replies && (replies !== buttons.length || replies > 3)) ctx.addIssue({ code: 'custom', message: 'WaPilot supports up to three reply buttons together, or action buttons without replies.' });
});
const row = z.object({ title: label, description: z.string().max(1000).optional(), rowId: identifier }).strict();
const header = z.object({ title: label.optional(), subtitle: label.optional(), imageUrl: mediaUrl.optional(), videoUrl: mediaUrl.optional() }).strict().refine(value => Boolean(value.imageUrl) !== Boolean(value.videoUrl), 'WaPilot carousel cards require exactly one image or video URL.');

const eventName = z.string().trim().min(1).refine(value => value.length <= 200, 'WaPilot event names allow at most 200 UTF-16 units.');
const eventDescription = z.string().min(1).refine(value => value.length <= 10000, 'WaPilot event descriptions allow at most 10000 UTF-16 units.');
const eventAddress = z.string().min(1).refine(value => value.length <= 1000, 'WaPilot event addresses allow at most 1000 UTF-16 units.');
const eventInstant = z.iso.datetime({ offset: true, precision: 0 }).refine(value => {
  const seconds = Date.parse(value) / 1000;
  return Number.isInteger(seconds) && seconds >= 0 && seconds <= 253402300799;
}, 'WaPilot requires a valid event instant with an explicit timezone and whole seconds.');
const eventRecipient = z.string().trim().regex(/^(?:\+?\d+|\d+@(?:s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/).max(200);

export const outgoingMessageSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), ...chat, ...customId, text, forwardingScore: z.number().int().min(0).max(100).optional() }).strict(),
  z.object({ kind: z.literal('link'), ...chat, ...customId, text }).strict(),
  z.object({ kind: z.literal('image'), ...media }).strict(),
  z.object({ kind: z.literal('video'), ...media, fileName: label.optional(), gifPlayback: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('voice_note'), ...chat, ...customId, mimeType: mime, source }).strict(),
  z.object({ kind: z.literal('document'), ...media, fileName: label.optional() }).strict(),
  z.object({ kind: z.literal('gif'), ...media, fileName: label.optional() }).strict(),
  z.object({ kind: z.literal('event'), to: eventRecipient, replyTo: replyTo.optional(), name: eventName, description: eventDescription.optional(), startTime: eventInstant, endTime: eventInstant.optional(), location: z.object({ name: eventName, address: eventAddress.optional(), latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180) }).strict().optional() }).strict(),
  z.object({ kind: z.literal('poll'), ...chat, ...customId, question: text, options: z.array(label).min(2).max(12), maxAnswers: z.number().int().min(1).default(1) }).strict(),
  z.object({ kind: z.literal('list'), ...interactiveChat, title: label, description: text, buttonText: label, footerText: label, sections: z.array(z.object({ title: label.optional(), rows: z.array(row).min(1).max(10) }).strict()).min(1).max(10) }).strict(),
  z.object({ kind: z.literal('location'), ...chat, ...customId, name: label, latitude: z.number().min(-90).max(90).refine(value => value !== 0, 'WaPilot cannot send zero latitude with the current service.'), longitude: z.number().min(-180).max(180).refine(value => value !== 0, 'WaPilot cannot send zero longitude with the current service.'), address: text }).strict(),
  z.object({ kind: z.literal('contact'), ...chat, ...customId, fullName: label, organization: label.optional(), phone: identifier }).strict(),
  z.object({ kind: z.literal('sticker'), ...chat, ...customId, url: mediaUrl }).strict(),
  z.object({ kind: z.literal('buttons'), ...interactiveChat, title: label, description: text, footer: label, buttons: buttonSet, header: z.object({ kind: z.enum(['image', 'video']), url: mediaUrl }).strict().optional() }).strict(),
  z.object({ kind: z.literal('carousel'), to: chat.to, delayMs: chat.delayMs, footer: label.optional(), cards: z.array(z.object({ header, body: z.object({ text }).strict(), footer: label.optional(), buttons: buttonSet.optional() }).strict()).min(1).max(10) }).strict(),
  z.object({ kind: z.literal('forward'), to: chat.to, source: z.object({ conversationId: identifier, messageId: identifier }).strict() }).strict(),
  z.object({ kind: z.literal('status_text'), ...customId, text }).strict(),
  z.object({ kind: z.literal('status_image'), ...customId, mimeType: mime, source, caption: z.string().max(2000).optional() }).strict(),
  z.object({ kind: z.literal('status_video'), ...customId, mimeType: mime, source, caption: z.string().max(2000).optional() }).strict(),
]).superRefine((message, ctx) => {
  if (message.kind === 'event') {
    if (message.endTime && Date.parse(message.endTime) <= Date.parse(message.startTime)) ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'WaPilot event end must follow its start.' });
    if (message.replyTo && message.to.endsWith('@g.us') && !message.replyTo.participant) ctx.addIssue({ code: 'custom', path: ['replyTo', 'participant'], message: 'WaPilot requires the author of a quoted group message.' });
    if (message.replyTo?.participant && !/^\d+@(?:s\.whatsapp\.net|lid)$/.test(message.replyTo.participant)) ctx.addIssue({ code: 'custom', path: ['replyTo', 'participant'], message: 'WaPilot requires a full participant identifier.' });
  }
  if ('mimeType' in message) {
    const mimeType = message.mimeType.split(';')[0].trim().toLowerCase();
    const allowed = message.kind === 'image' || message.kind === 'status_image' ? ['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)
      : message.kind === 'video' || message.kind === 'status_video' ? mimeType === 'video/mp4'
      : message.kind === 'gif' ? ['image/gif', 'video/mp4'].includes(mimeType)
      : message.kind === 'voice_note' ? mimeType.startsWith('audio/')
      : mimeType.startsWith('application/');
    if (!allowed) ctx.addIssue({ code: 'custom', path: ['url'], message: 'WaPilot media URL MIME type does not match this message kind.' });
  }
  if (message.kind === 'video' && message.fileName && !message.gifPlayback) ctx.addIssue({ code: 'custom', path: ['fileName'], message: 'WaPilot accepts a video file name only for looping playback metadata.' });
  if ('mentions' in message && message.mentions && !message.to.endsWith('@g.us')) ctx.addIssue({ code: 'custom', path: ['mentions'], message: 'WaPilot mentions require a group recipient.' });
  if (message.kind === 'link' && (previewUrls(message.text).length === 0 || previewUrls(message.text).some(value => !previewUrl.safeParse(value).success))) ctx.addIssue({ code: 'custom', path: ['text'], message: 'WaPilot link previews require an HTTPS URL in the text.' });
  if (message.kind === 'poll' && (message.maxAnswers > message.options.length || new Set(message.options).size !== message.options.length)) ctx.addIssue({ code: 'custom', path: ['options'], message: 'WaPilot poll options must be distinct and maxAnswers cannot exceed the option count.' });
  if (message.kind === 'list') {
    const rows = message.sections.flatMap(section => section.rows);
    if (rows.length > 10 || new Set(rows.map(item => item.rowId)).size !== rows.length) ctx.addIssue({ code: 'custom', path: ['sections'], message: 'WaPilot lists support at most ten rows with distinct IDs.' });
  }
  if (message.kind === 'buttons' && message.header && message.buttons.some(item => item.kind !== 'reply')) ctx.addIssue({ code: 'custom', path: ['header'], message: 'WaPilot media headers require reply buttons.' });
});

const sharedSend = {
  to: chat.to,
  replyTo: chat.replyTo, mentions: chat.mentions, delayMs: chat.delayMs,
  customMessageId: customId.customMessageId, formatJid: chat.formatJid,
};
const sharedKeys = { to: true, replyTo: true, mentions: true, delayMs: true, customMessageId: true, formatJid: true, mimeType: true } as const;
const kindDescriptions = {
  text: 'Send plain text.', link: 'Send text with an HTTPS link preview.', image: 'Send JPEG, PNG, or WebP image bytes.', video: 'Send MP4 video bytes.',
  voice_note: 'Send audio bytes as a WhatsApp voice note.', document: 'Send application/* file bytes with an optional filename.', gif: 'Send GIF or MP4 looping media.',
  event: 'Send a WhatsApp event with timezone-aware start and optional end and location.', poll: 'Send a poll with distinct answer options.', list: 'Send a selectable list with sections and rows.',
  location: 'Send a named geographic location.', contact: 'Send a contact card with name and phone.', sticker: 'Send a sticker from a Base64 data URL or an approved HTTPS URL.',
  buttons: 'Send action buttons with compatible optional media header.', carousel: 'Send a sequence of media cards.', forward: 'Forward a retained message identified in message.source.',
} satisfies Record<Exclude<z.infer<typeof outgoingMessageSchema>['kind'], 'status_text' | 'status_image' | 'status_video'>, string>;
const variants = outgoingMessageSchema.options.flatMap(variant => {
  const kind = variant.shape.kind.value;
  if (kind === 'status_text' || kind === 'status_image' || kind === 'status_video') return [];
  const keys = Object.fromEntries(Object.keys(variant.shape).filter(key => key in sharedKeys).map(key => [key, true]));
  const fields = Object.fromEntries(Object.entries(variant.shape).filter(([key]) => !(key in keys) && (key !== 'source' || !('mimeType' in variant.shape))));
  return [z.object('mimeType' in variant.shape ? { ...fields, url: dataUrl } : fields).strict().describe(kindDescriptions[kind])];
});
export const sendMessageInput = z.object({
  message: z.union(variants).describe('Choose message.kind from the advertised variants and supply its content fields. Put media data URLs in the message and recipient, connection, and shared send fields in options. Forwarding keeps its source identifiers in message.source.'),
  options: z.object({
    ...sharedSend,
    to: sharedSend.to.describe('Recipient number, individual JID, or group JID. Resolve people with search_contacts and groups with search_groups. Use status only with text, image, or video.'),
    connectionId: z.string().uuid().optional().describe('Internal UUID from search_connections. Omit to use the default connection.'),
    idempotencyKey: identifier.optional().describe('Unique key for one intended send, deduplicated for 24 hours with identical arguments on the same connection. Preserve the key and arguments. Check get_message after an unconfirmed outcome; never automatically resend or change the key to bypass uncertainty.'),
  }).strict(),
}).strict();
export function expandSendMessage(input: z.infer<typeof sendMessageInput>): OutgoingMessage {
  const { connectionId: _connection, idempotencyKey: _key, ...envelope } = input.options;
  let candidate: Record<string, unknown> = { ...input.message, ...envelope };
  const { kind } = z.object({ kind: z.string() }).parse(input.message);
  if (['image', 'video', 'voice_note', 'document', 'gif'].includes(kind)) {
    const { url, ...fields } = z.looseObject({ url: dataUrl }).parse(candidate);
    const { mimeType, dataBase64 } = parseMediaDataUrl(url, 'message.url');
    candidate = { ...fields, mimeType, source: { kind: 'base64', dataBase64 } };
  }
  if (envelope.to === 'status' && ['text', 'image', 'video'].includes(kind)) {
    const { to: _to, ...status } = candidate;
    return outgoingMessageSchema.parse({ ...status, kind: `status_${kind}` });
  }
  if (envelope.to === 'status') throw new OptionsError('invalid_options', 'WaPilot Status supports text, image and video only. Choose one of those message kinds or use a person or group in options.to.');
  return outgoingMessageSchema.parse(candidate);
}
export type OutgoingMessage = z.infer<typeof outgoingMessageSchema>;
export type SendMessageInput = z.infer<typeof sendMessageInput>;

export class SendMessageInputError extends Error {
  constructor(public readonly code: 'invalid_base64' | 'media_too_large' | 'media_origin_not_allowed', public readonly status: number, message: string, public readonly path?: string) { super(path ? `WaPilot ${path}. ${message}` : message); }
}

export async function prepareSendMessage(message: OutgoingMessage, env: Pick<Env, 'MAX_MEDIA_BYTES' | 'SEND_MEDIA_ORIGINS' | 'EVOLUTION_BASE_URL'>) {
  if (message.kind === 'event') message = { ...message, to: message.to.includes('@') ? message.to : `${message.to.replace(/^\+/, '')}@s.whatsapp.net`, startTime: new Date(message.startTime).toISOString(), ...(message.endTime ? { endTime: new Date(message.endTime).toISOString() } : {}) };
  let remaining = Number(env.MAX_MEDIA_BYTES ?? 8 * 1024 * 1024);
  const decode = async (encoded: string, path: string) => {
    const tooLarge = () => new SendMessageInputError('media_too_large', 413, 'Media exceeds the configured byte limit.', path);
    if (encoded.length > Math.ceil(remaining * 4 / 3) + 2) throw tooLarge();
    let binary: string;
    try { binary = atob(encoded); }
    catch { throw new SendMessageInputError('invalid_base64', 400, 'Expected valid Base64 media bytes.', path); }
    if (!binary.length) throw new SendMessageInputError('invalid_base64', 400, 'Media bytes are required.', path);
    if (binary.length > remaining) throw tooLarge();
    remaining -= binary.length;
    return { dataBase64: btoa(binary), contentHash: await sha256(Uint8Array.from(binary, character => character.charCodeAt(0)).buffer) };
  };
  if ('mimeType' in message) {
    const mimeType = message.mimeType.split(';')[0].trim().toLowerCase();
    const { dataBase64, contentHash } = await decode(message.source.dataBase64, 'message.url');
    return {
      message: { ...message, mimeType, source: { kind: 'base64' as const, dataBase64 } },
      fingerprint: { ...message, mimeType, source: { kind: 'base64', contentHash } },
    };
  }
  const origins = approvedMediaOrigins(env.SEND_MEDIA_ORIGINS, env.EVOLUTION_BASE_URL);
  const approve = (url: string, path: string) => {
    if (!httpsUrl.safeParse(url).success || !origins.includes(new URL(url).origin)) {
      throw new SendMessageInputError('media_origin_not_allowed', 400, 'Use a media URL from an approved HTTPS origin.', path);
    }
  };
  const prepareUrl = async (url: string, kind: 'image' | 'video', path: string) => {
    if (!/^data:/i.test(url)) {
      approve(url, path);
      return { url, digest: url };
    }
    const { mimeType: mime, dataBase64: encoded } = parseMediaDataUrl(url, path);
    if (!(kind === 'video' ? mime === 'video/mp4' : ['image/jpeg', 'image/png', 'image/webp'].includes(mime))) {
      throw new SendMessageInputError('invalid_base64', 400, 'Media MIME type does not match this field.', path);
    }
    const { dataBase64, contentHash } = await decode(encoded, path);
    return { url: `data:${mime};base64,${dataBase64}`, digest: `data:${mime};sha256,${contentHash}` };
  };
  switch (message.kind) {
    case 'link':
      for (const url of previewUrls(message.text)) approve(url, 'message.text');
      break;
    case 'sticker': {
      const { url, digest } = await prepareUrl(message.url, 'image', 'message.url');
      return { message: { ...message, url }, fingerprint: { ...message, url: digest } };
    }
    case 'buttons':
      if (message.header) {
        const { url, digest } = await prepareUrl(message.header.url, message.header.kind, 'message.header.url');
        return { message: { ...message, header: { ...message.header, url } }, fingerprint: { ...message, header: { ...message.header, url: digest } } };
      }
      break;
    case 'carousel': {
      const cards: typeof message.cards = [];
      const fingerprints: typeof message.cards = [];
      for (const [index, card] of message.cards.entries()) {
        const field = card.header.imageUrl === undefined ? 'videoUrl' : 'imageUrl';
        const value = card.header[field];
        if (!value) throw new SendMessageInputError('invalid_base64', 400, 'A carousel header needs a media URL.', `message.cards.${index}.header.${field}`);
        const { url, digest } = await prepareUrl(value, field === 'imageUrl' ? 'image' : 'video', `message.cards.${index}.header.${field}`);
        cards.push({ ...card, header: { ...card.header, [field]: url } });
        fingerprints.push({ ...card, header: { ...card.header, [field]: digest } });
      }
      return { message: { ...message, cards }, fingerprint: { ...message, cards: fingerprints } };
    }
  }
  return { message, fingerprint: message };
}

export function messagePresentation(message: OutgoingMessage): Pick<SendReceipt, 'to' | 'text' | 'isReply'> {
  let summary: string;
  switch (message.kind) {
    case 'text': case 'link': case 'status_text': summary = message.text; break;
    case 'event': summary = `Evento: ${message.name}\n${message.startTime}`; break;
    case 'poll': summary = `${message.question}\n${message.options.map((item, index) => `${index + 1}. ${item}`).join('\n')}`; break;
    case 'list': summary = `${message.title}\n${message.description}\n${message.sections.flatMap(section => section.rows.map(item => item.title)).join('\n')}`; break;
    case 'buttons': summary = `${message.title}\n${message.description}\n${message.buttons.map(item => item.label).join(' · ')}`; break;
    case 'carousel': summary = message.cards.map(card => card.body.text).join('\n'); break;
    case 'contact': summary = `Contato: ${message.fullName}`; break;
    case 'location': summary = `Localização: ${message.name}\n${message.address}`; break;
    case 'forward': summary = 'Mensagem encaminhada'; break;
    case 'sticker': summary = 'Figurinha'; break;
    case 'voice_note': summary = 'Mensagem de voz'; break;
    case 'image': case 'video': case 'document': case 'gif': case 'status_image': case 'status_video': summary = message.caption ?? ({ image: 'Imagem', video: 'Vídeo', voice_note: 'Mensagem de voz', document: 'Documento', gif: 'GIF', status_image: 'Imagem no Status', status_video: 'Vídeo no Status' }[message.kind]); break;
  }
  return { to: 'to' in message ? message.to : 'Status', text: summary, ...('replyTo' in message && message.replyTo ? { isReply: true } : {}) };
}
