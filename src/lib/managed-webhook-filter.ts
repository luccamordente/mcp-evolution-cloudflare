import { z } from 'zod';
import { sha256 } from './db';

const phoneOrLidPattern = String.raw`\d+(?:(?::\d+)?@(?:s\.whatsapp\.net|lid))?`;
const phoneOrLid = new RegExp(`^${phoneOrLidPattern}$`);
const conversationIdPattern = String.raw`(?:${phoneOrLidPattern}|\d+(?:-\d+)?@g\.us)`;
const trimmedId = (pattern: string) => z.string().trim().regex(new RegExp(String.raw`^\s*(?=\S{1,200}\s*$)${pattern}\s*$`));

// Count a surrogate pair once even in clients that compile JSON Schema patterns without the u flag.
const surrogatePair = String.raw`[\uD800-\uDBFF][\uDC00-\uDFFF]`;
const codePoint = String.raw`(?:${surrogatePair}|(?!${surrogatePair})[\s\S])`;
const keywordPattern = new RegExp(String.raw`^\s*(?=\S)${codePoint}{0,99}(?=\S)${codePoint}\s*$`);
const keyword = z.string().trim().regex(keywordPattern);

const messageFilterFields = {
  conversationIds: z.array(trimmedId(conversationIdPattern)).min(1).max(25)
    .describe('Exact conversation IDs on this connection. Include at least one direct chat or group.'),
  keywords: z.array(keyword).min(1).max(20).optional()
    .describe('Match any of these literal phrases in the full text or caption, ignoring case. Each phrase can contain up to 100 Unicode characters.'),
  mentions: z.array(trimmedId(phoneOrLidPattern)).min(1).max(20).optional()
    .describe('Match any of these user IDs in the structured WhatsApp mentions. Accepts phone numbers, phone JIDs and LIDs.'),
};

export const messageActivityEvents = ['message.received', 'message.sent'] as const;
type MessageActivityEvent = typeof messageActivityEvents[number];

export function effectiveWebhookEvents(events: MessageActivityEvent[], managed: boolean): MessageActivityEvent[] {
  // The bearer-only canary historically monitored incoming messages by default.
  return !managed && events.length === 2 ? ['message.received'] : events;
}

const activityEventsSchema = z.array(z.enum(messageActivityEvents)).min(1).max(2)
  .refine(events => new Set(events).size === events.length, 'WaPilot requires distinct message events.');
const optionalActivityEventsSchema = activityEventsSchema.optional().meta({
  uniqueItems: true, default: [...messageActivityEvents],
  description: 'Choose which message events to monitor. Omit to monitor both received and sent messages.',
});
export const managedWebhookFilterSchema = z.strictObject({
  connectionId: z.uuid().describe('The WaPilot connection ID owned by the subscriber.'),
  ...messageFilterFields,
  events: optionalActivityEventsSchema,
});
export const effectiveWebhookFilterSchema = managedWebhookFilterSchema.extend({
  events: activityEventsSchema.meta({ uniqueItems: true }),
});
export const messageActivityArgumentsSchema = managedWebhookFilterSchema.partial({ connectionId: true });
const storedActivitySchema = messageActivityArgumentsSchema.extend({
  // The input cap applies before Unicode normalization, which can expand a phrase.
  keywords: z.array(z.string().min(1)).min(1).max(20).optional(),
  events: activityEventsSchema,
});

// Discovery describes new subscriptions. Earlier subscriptions may still use their original arguments.
export const messageActivityArgumentsJsonSchema = z.toJSONSchema(managedWebhookFilterSchema, { io: 'input' });

type ManagedWebhookFilter = z.infer<typeof managedWebhookFilterSchema>;
type MessageFilters = Omit<ManagedWebhookFilter, 'connectionId' | 'events'>;

function canonicalWebhookConversation(value: string): string {
  return /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(value)?.[1] ?? value;
}

function foldKeyword(value: string): string {
  return value.normalize('NFC').toLowerCase().normalize('NFC').replaceAll('ς', 'σ');
}

function canonicalKeyword(value: string): string {
  const folded = foldKeyword(value);
  if (keywordPattern.test(folded)) return folded;
  const normalized = value.normalize('NFC');
  return keywordPattern.test(normalized) ? normalized : value;
}

const sortedUnique = (values: string[]) => [...new Set(values)].sort();

function canonicalMessageFilters(filter: MessageFilters, normalizeKeyword: (value: string) => string): MessageFilters {
  return {
    conversationIds: sortedUnique(filter.conversationIds.map(canonicalWebhookConversation)),
    ...(filter.keywords && { keywords: sortedUnique(filter.keywords.map(normalizeKeyword)) }),
    ...(filter.mentions && { mentions: sortedUnique(filter.mentions.map(canonicalWebhookConversation)) }),
  };
}

export function canonicalManagedWebhookFilter(filter: ManagedWebhookFilter) {
  return {
    connectionId: filter.connectionId,
    ...canonicalMessageFilters(filter, canonicalKeyword),
    events: filter.events ? [...filter.events].sort() : [...messageActivityEvents],
  };
}

export function canonicalMessageActivityArguments(input: z.infer<typeof messageActivityArgumentsSchema>) {
  const { connectionId, events, ...filter } = input;
  return {
    ...(connectionId && { connectionId }),
    ...canonicalMessageFilters(filter, foldKeyword),
    events: events ? [...events].sort() : [...messageActivityEvents],
  };
}

export async function webhookSubscriptionFingerprints(principalKey: string, url: string, filter: ReturnType<typeof canonicalManagedWebhookFilter>) {
  const { events, ...withoutEvents } = filter;
  // Preserve the older singleton identity as well as omission of both directions in the hash.
  const bothDirections = filter.conversationIds.length === 1 && !filter.keywords && !filter.mentions
    ? { connectionId: filter.connectionId, conversationId: filter.conversationIds[0] }
    : withoutEvents;
  const identityFilter = events.length === 1 ? filter : bothDirections;
  const fingerprint = (value: typeof identityFilter) => sha256(JSON.stringify([principalKey, 'bearer', url, 'message.received', value]));
  const { keywords } = canonicalMessageActivityArguments(filter);
  if (JSON.stringify(keywords) === JSON.stringify(filter.keywords)) {
    return { canonical: await fingerprint(identityFilter) };
  }
  // Earlier webhooks kept the original case when folding expanded a keyword past the input limit.
  const [canonical, previous] = await Promise.all([
    fingerprint({ ...identityFilter, keywords }),
    fingerprint(identityFilter),
  ]);
  return { canonical, previous, filterStopId: 'webhook-filter:' + canonical };
}

export function readActivityFilter(json: string, connectionId: string) {
  try {
    const parsed = storedActivitySchema.safeParse(JSON.parse(json));
    if (!parsed.success) return undefined;
    const { connectionId: explicitConnection, events, ...filter } = parsed.data;
    if (explicitConnection !== undefined && explicitConnection !== connectionId) return undefined;
    return { connectionId, ...canonicalMessageFilters(filter, foldKeyword), events };
  } catch {
    return undefined;
  }
}

export function readManagedWebhookFilter(json: string) {
  try {
    const value: unknown = JSON.parse(json);
    const parsed = managedWebhookFilterSchema.safeParse(value);
    if (parsed.success) return canonicalManagedWebhookFilter(parsed.data);
  } catch {
    return undefined;
  }
}

export function matchesMessageFilter(filter: MessageFilters & { connectionId: string; events: readonly MessageActivityEvent[] }, message: {
  connectionId: string;
  conversationIds: readonly string[];
  event: MessageActivityEvent;
  text: string;
  mentions: readonly string[] | undefined;
}): boolean {
  if (filter.connectionId !== message.connectionId
    || !filter.events.includes(message.event)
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
