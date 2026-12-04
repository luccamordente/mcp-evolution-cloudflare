import { z } from 'zod';

const phoneOrLid = /^\d+(?:(?::\d+)?@(?:s\.whatsapp\.net|lid))?$/;
const conversationId = /^(?:\d+(?:(?::\d+)?@(?:s\.whatsapp\.net|lid))?|\d+(?:-\d+)?@g\.us)$/;

const keywordLength = /^[\s\S]{1,100}$/u;

const messageFiltersSchema = z.strictObject({
  conversationIds: z.array(z.string().trim().max(200).regex(conversationId)).min(1).max(25)
    .describe('Exact conversation IDs on this connection. Include at least one direct chat or group.'),
  keywords: z.array(z.string().trim().refine(value => keywordLength.test(value), 'WaPilot requires a phrase of 1 to 100 Unicode characters.')
    .meta({ minLength: 1, maxLength: 100 })).min(1).max(20).optional()
    .describe('Match any of these literal phrases in the full text or caption, ignoring case. Each phrase can contain up to 100 Unicode characters.'),
  mentions: z.array(z.string().trim().max(200).regex(phoneOrLid)).min(1).max(20).optional()
    .describe('Match any of these user IDs in the structured WhatsApp mentions. Accepts phone numbers, phone JIDs and LIDs.'),
});

export const managedWebhookFilterSchema = messageFiltersSchema.extend({ connectionId: z.uuid() });

export const messageActivityEvents = ['message.received', 'message.sent'] as const;
const activityEventsSchema = z.array(z.enum(messageActivityEvents)).min(1).max(2)
  .refine(events => new Set(events).size === events.length, 'WaPilot requires distinct message events.');
const storedActivitySchema = messageFiltersSchema.extend({
  connectionId: z.uuid().optional().describe('Omit to fix the current default connection on first subscription.'),
  events: activityEventsSchema,
});
export const messageActivityArgumentsSchema = storedActivitySchema.extend({
  events: activityEventsSchema.optional().meta({
    uniqueItems: true, default: [...messageActivityEvents],
    description: 'Choose which message events to monitor. Omit to monitor both received and sent messages.',
  }),
});

type MessageFilters = z.infer<typeof messageFiltersSchema>;
type ManagedWebhookFilter = z.infer<typeof managedWebhookFilterSchema>;

function canonicalWebhookConversation(value: string): string {
  return /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(value)?.[1] ?? value;
}

function foldKeyword(value: string): string {
  return value.normalize('NFC').toLowerCase().normalize('NFC').replaceAll('ς', 'σ');
}

function canonicalKeyword(value: string): string {
  const folded = foldKeyword(value);
  if (keywordLength.test(folded)) return folded;
  const normalized = value.normalize('NFC');
  return keywordLength.test(normalized) ? normalized : value;
}

const sortedUnique = (values: string[]) => [...new Set(values)].sort();

function canonicalMessageFilters(filter: MessageFilters): MessageFilters {
  return {
    conversationIds: sortedUnique(filter.conversationIds.map(canonicalWebhookConversation)),
    ...(filter.keywords && { keywords: sortedUnique(filter.keywords.map(canonicalKeyword)) }),
    ...(filter.mentions && { mentions: sortedUnique(filter.mentions.map(canonicalWebhookConversation)) }),
  };
}

export function canonicalManagedWebhookFilter(filter: ManagedWebhookFilter): ManagedWebhookFilter {
  return { connectionId: filter.connectionId, ...canonicalMessageFilters(filter) };
}

export function canonicalMessageActivityArguments(input: z.infer<typeof messageActivityArgumentsSchema>) {
  const { connectionId, events, ...filter } = input;
  return {
    ...(connectionId && { connectionId }),
    ...canonicalMessageFilters(filter),
    events: events ? [...events].sort() : [...messageActivityEvents],
  };
}

export function readActivityFilter(json: string, connectionId: string) {
  try {
    const parsed = storedActivitySchema.safeParse(JSON.parse(json));
    if (!parsed.success) return undefined;
    const { connectionId: explicitConnection, events, ...filter } = parsed.data;
    if (explicitConnection !== undefined && explicitConnection !== connectionId) return undefined;
    return { filter: canonicalManagedWebhookFilter({ connectionId, ...filter }), events };
  } catch {
    return undefined;
  }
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
