import { z } from 'zod';

const phoneOrLid = /^\d+(?:(?::\d+)?@(?:s\.whatsapp\.net|lid))?$/;
const conversationId = /^(?:\d+(?:(?::\d+)?@(?:s\.whatsapp\.net|lid))?|\d+(?:-\d+)?@g\.us)$/;

export const managedWebhookFilterSchema = z.strictObject({
  connectionId: z.uuid(),
  conversationIds: z.array(z.string().trim().max(200).regex(conversationId)).min(1).max(25)
    .describe('Exact conversation IDs on this connection. Include at least one direct chat or group.'),
  keywords: z.array(z.string().trim().regex(/^[\s\S]{1,100}$/u)).min(1).max(20).optional()
    .describe('Match any of these literal phrases in the full text or caption, ignoring case. Each phrase can contain up to 100 Unicode characters.'),
  mentions: z.array(z.string().trim().max(200).regex(phoneOrLid)).min(1).max(20).optional()
    .describe('Match any of these user IDs in the structured WhatsApp mentions. Accepts phone numbers, phone JIDs and LIDs.'),
});

type ManagedWebhookFilter = z.infer<typeof managedWebhookFilterSchema>;

function canonicalWebhookConversation(value: string): string {
  return /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(value)?.[1] ?? value;
}

function foldKeyword(value: string): string {
  return value.normalize('NFC').toLowerCase().normalize('NFC').replaceAll('ς', 'σ');
}

function canonicalKeyword(value: string): string {
  const folded = foldKeyword(value);
  return /^[\s\S]{1,100}$/u.test(folded) ? folded : value.normalize('NFC');
}

const sortedUnique = (values: string[]) => [...new Set(values)].sort();

export function canonicalManagedWebhookFilter(filter: ManagedWebhookFilter): ManagedWebhookFilter {
  return {
    connectionId: filter.connectionId,
    conversationIds: sortedUnique(filter.conversationIds.map(canonicalWebhookConversation)),
    ...(filter.keywords && { keywords: sortedUnique(filter.keywords.map(canonicalKeyword)) }),
    ...(filter.mentions && { mentions: sortedUnique(filter.mentions.map(canonicalWebhookConversation)) }),
  };
}

export function readManagedWebhookFilter(json: string): ManagedWebhookFilter | undefined {
  try {
    const value: unknown = JSON.parse(json);
    const parsed = managedWebhookFilterSchema.safeParse(value);
    if (parsed.success) return canonicalManagedWebhookFilter(parsed.data);
  } catch {
    return undefined;
  }
}

export function matchesManagedWebhookFilter(filter: ManagedWebhookFilter, message: {
  connectionId: string;
  conversationIds: readonly string[];
  text: string;
  mentions: readonly string[] | undefined;
}): boolean {
  if (filter.connectionId !== message.connectionId
    || !filter.conversationIds.some(id => message.conversationIds.includes(id))) return false;
  if (filter.keywords) {
    const content = foldKeyword(message.text);
    if (!filter.keywords.some(keyword => content.includes(foldKeyword(keyword)))) return false;
  }
  if (filter.mentions) {
    const mentioned = new Set(message.mentions?.filter(id => phoneOrLid.test(id)).map(canonicalWebhookConversation));
    if (!filter.mentions.some(id => mentioned.has(id))) return false;
  }
  return true;
}
