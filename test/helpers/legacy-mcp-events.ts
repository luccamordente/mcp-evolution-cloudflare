import { createHash } from 'node:crypto';
import { encryptToken } from '../../src/lib/crypto';
import type { eventRuntime } from './mcp-events-runtime';

type Fixture = Awaited<ReturnType<typeof eventRuntime>>;
type LegacySubscription = {
  connectionId?: string;
  conversationId?: string;
  url: string;
  secret: string;
  expiresAt?: number;
  activatedAt?: number;
  email?: string;
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// Seed the original signed subscription identity against the pre-activity schema.
export async function seedLegacyMcpEventSubscription(
  fixture: Pick<Fixture, 'db'>,
  owner: Awaited<ReturnType<Fixture['issue']>>,
  subscription: LegacySubscription,
): Promise<string> {
  const { connectionId, url, secret, email = 'fixture-a@example.test' } = subscription;
  const conversationId = subscription.conversationId?.trim();
  const now = Date.now(), activatedAt = subscription.activatedAt ?? now - 1000;
  const expiresAt = subscription.expiresAt ?? now + 60_000;
  const providerUserId = encodeURIComponent(email), resource = 'https://mcp.invalid/mcp';
  const principalKey = sha256(JSON.stringify({ userId: owner.userId, providerUserId, grantId: owner.grantId, clientId: owner.clientId, resource }));
  const argumentsJson = JSON.stringify({ ...(connectionId && { connectionId }), ...(conversationId && { conversationId }) });
  const callbackUrl = new URL(url).href;
  const id = 'sub_' + sha256(JSON.stringify([principalKey, callbackUrl, 'message.received', argumentsJson]));
  await fixture.db.prepare(`INSERT INTO event_subscriptions
    (id, user_id, provider_user_id, grant_id, client_id, resource, principal_key, connection_id,
    event_name, arguments_json, conversation_id, callback_url, secret_hash, encrypted_secret,
    verified_until, state, activated_at, expires_at, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'message.received', ?, ?, ?, ?, ?, ?, 'active', ?, ?, 1)`)
    .bind(id, owner.userId, providerUserId, owner.grantId, owner.clientId, resource, principalKey,
      connectionId ?? owner.connections[0], argumentsJson, conversationId ?? null, callbackUrl, sha256(secret),
      await encryptToken(secret, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), activatedAt + 300_000, activatedAt, expiresAt).run();
  return id;
}
