import { z } from 'zod';

const FEEDBACK_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export const feedbackInput = z.strictObject({
  category: z.enum(['feature_request', 'bug_report', 'general'], 'Choose feature_request, bug_report, or general.'),
  message: z.string('Supply the approved feedback as text.').trim().min(1).max(2000).describe('The approved feedback text.'),
  idempotencyKey: z.uuid('Supply a UUID for the approved submission.').toLowerCase()
    .describe('Generate a UUID for the approved submission. Reuse it with the same category and message when retrying.'),
}, 'Use only category, message, and idempotencyKey.');

type FeedbackSubmission =
  | { kind: 'submitted'; feedbackId: string }
  | { kind: 'conflict' }
  | { kind: 'inactive' };

export async function submitFeedback(
  db: D1Database,
  userId: string,
  { category, message, idempotencyKey }: z.infer<typeof feedbackInput>,
): Promise<FeedbackSubmission> {
  const now = Date.now();
  const [, lookup] = await db.batch<{ id: string; matches: 0 | 1 }>([
    db.prepare(`INSERT INTO product_feedback (id, user_id, category, message, idempotency_key, created_at, expires_at)
      SELECT ?1, id, ?2, ?3, ?4, ?5, ?6 FROM users WHERE id = ?7 AND status = 'active'
      ON CONFLICT(user_id, idempotency_key) DO NOTHING`)
      .bind(crypto.randomUUID(), category, message, idempotencyKey, now, now + FEEDBACK_RETENTION_MS, userId),
    db.prepare(`SELECT feedback.id, (feedback.category = ?1 AND feedback.message = ?2) AS matches
      FROM product_feedback AS feedback JOIN users ON users.id = feedback.user_id
      WHERE users.id = ?3 AND users.status = 'active' AND feedback.idempotency_key = ?4`)
      .bind(category, message, userId, idempotencyKey),
  ]);
  const stored = lookup.results[0];
  if (!stored) return { kind: 'inactive' };
  if (!stored.matches) return { kind: 'conflict' };
  return { kind: 'submitted', feedbackId: stored.id };
}

export async function cleanupProductFeedback(db: D1Database, now: number): Promise<void> {
  await db.prepare('DELETE FROM product_feedback WHERE expires_at <= ?').bind(now).run();
}
