import { createClerkClient } from '@clerk/backend';
import { isClerkAPIResponseError } from '@clerk/backend/errors';
import type { Env } from '../types';
import { DEFAULT_ADMIN_EMAILS, isAdminOperator } from './admin';

type Activation = { userId: string; state: 'active' } | { state: 'ineligible' | 'unverified' };
type ActivationPolicy = { userId: string } | { cutoff: number };
type Account = { id: string; email: string; status: string; clerkUserId: string | null; pendingAt: string | null };

const accountColumns = 'id, email, status, clerk_user_id AS clerkUserId, invite_pending_at AS pendingAt';
const ineligible = { state: 'ineligible' } as const;
const unverified = { state: 'unverified' } as const;
type ActivationOutcome = Activation['state'] | 'unavailable' | 'signing_secret_unavailable' | 'invalid_signature' | 'ignored_event' | 'invalid_event' | 'disabled';

export function logClerkActivation(source: 'webhook' | 'first_access', outcome: ActivationOutcome): void {
  console.log(JSON.stringify({ event: 'wapilot_clerk_activation', source, outcome }));
}

export function automaticActivationCutoff(env: Env): number | undefined {
  const value = env.CLERK_AUTO_ACTIVATION_FROM;
  if (env.ENVIRONMENT === 'local' || !value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return;
  const cutoff = Date.parse(value);
  if (Number.isFinite(cutoff) && new Date(cutoff).toISOString() === value.replace('Z', '.000Z') && cutoff <= Date.now()) return cutoff;
}

export function isClerkUserId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && /^user_[A-Za-z0-9]+$/.test(value);
}

function isActive(owner: Account | undefined | null, clerkUserId: string) {
  return owner?.status === 'active' && owner.clerkUserId === clerkUserId && owner.pendingAt === null;
}

function isPending(owner: Account) {
  return owner.status === 'disabled' && owner.clerkUserId === null && !!owner.pendingAt;
}

async function matchingAccounts(db: D1Database, email: string, clerkUserId: string) {
  const { results } = await db.prepare(`SELECT ${accountColumns} FROM users
    WHERE clerk_user_id = ?1 OR lower(trim(email)) = ?2 LIMIT 2`).bind(clerkUserId, email).all<Account>();
  return results;
}

export async function activateClerkIdentity(env: Env, clerkUserId: string, policy: ActivationPolicy): Promise<Activation> {
  if (!isClerkUserId(clerkUserId)) return ineligible;
  const db = env.DB;
  let target: Account | null = null;
  if ('userId' in policy) {
    target = await db.prepare(`SELECT ${accountColumns} FROM users WHERE id = ?`).bind(policy.userId).first<Account>();
    if (!target || !(isPending(target) || isActive(target, clerkUserId))) return ineligible;
  }

  if (!env.CLERK_SECRET_KEY) throw new Error('Missing Clerk read-back configuration');
  const client = createClerkClient({ secretKey: env.CLERK_SECRET_KEY, publishableKey: env.CLERK_PUBLISHABLE_KEY });
  const user = await client.users.getUser(clerkUserId).catch(error => {
    if (isClerkAPIResponseError(error) && error.status === 404) return null;
    throw error;
  });
  if (!user || user.id !== clerkUserId || ('deleted' in user && user.deleted === true) || user.banned !== false || user.locked || user.deprovisioned) return ineligible;
  const eligibleByDate = !('cutoff' in policy) || (Number.isSafeInteger(user.createdAt) && user.createdAt >= policy.cutoff);
  const primary = user.primaryEmailAddressId && user.emailAddresses?.find(address => address.id === user.primaryEmailAddressId);
  if (!primary) return eligibleByDate ? unverified : ineligible;
  const email = primary.emailAddress?.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email) || (target && target.email !== email)) return ineligible;

  const matches = await matchingAccounts(db, email, clerkUserId);
  const [owner] = matches;
  if (matches.length > 1 || (owner && owner.email !== email) || (target && owner?.id !== target.id)) return ineligible;
  const verified = primary.verification?.status === 'verified';
  if (owner && isActive(owner, clerkUserId)) return verified ? { userId: owner.id, state: 'active' } : ineligible;
  if (!eligibleByDate || isAdminOperator(email, env) || DEFAULT_ADMIN_EMAILS.some(operator => operator === email)) return ineligible;
  if (owner && (!isPending(owner) || (target && target.pendingAt !== owner.pendingAt))) return ineligible;
  if (!verified) return unverified;

  if (owner) {
    await db.prepare(`UPDATE users SET clerk_user_id = ?1, status = 'active', invite_pending_at = NULL, updated_at = datetime('now')
      WHERE id = ?2 AND email = ?3 AND status = 'disabled' AND invite_pending_at = ?4 AND clerk_user_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM users WHERE id != ?2 AND (clerk_user_id = ?1 OR lower(trim(email)) = ?3))`)
      .bind(clerkUserId, owner.id, email, owner.pendingAt).run();
  } else {
    // If an invitation reserves the email concurrently, preserve its row and retry against it.
    await db.prepare(`INSERT INTO users (id, email, clerk_user_id, status)
      SELECT ?1, ?2, ?3, 'active'
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(trim(email)) = ?2 OR clerk_user_id = ?3)`)
      .bind(crypto.randomUUID(), email, clerkUserId).run();
  }

  const [current, conflicting] = await matchingAccounts(db, email, clerkUserId);
  if (!conflicting && current?.email === email && (!owner || current.id === owner.id) && isActive(current, clerkUserId)) {
    return { userId: current.id, state: 'active' };
  }
  if (!owner && !conflicting && current?.email === email && isPending(current)) throw new Error('Concurrent invitation reservation');
  return ineligible;
}
