import { afterAll, beforeAll, expect, it } from 'vitest';
import { eventRuntime } from './helpers/mcp-events-runtime';

const writeScope = { scope: 'mcp:read mcp:write' };
const feedback = {
  category: 'feature_request',
  message: '  Let me schedule a message.  ',
  idempotencyKey: 'b512b7d2-9dd9-4a38-89ce-56ce16bed56a',
};

let fixture: Awaited<ReturnType<typeof eventRuntime>>;
beforeAll(async () => {
  fixture = await eventRuntime(() => { throw new Error('Feedback does not call external services'); });
});
afterAll(async () => { await fixture?.runtime.dispose(); });

function submit(token: string, input: Record<string, unknown>) {
  return fixture.rpc(token, 'tools/call', { name: 'submit_feedback', arguments: input }, { 'Mcp-Name': 'submit_feedback' });
}

it('submits approved feedback on an active account without a WhatsApp connection', async () => {
  const account = await fixture.issue(writeScope);
  await fixture.db.prepare('DELETE FROM whatsapp_connections WHERE user_id = ?').bind(account.userId).run();
  const { body, response } = await submit(account.accessToken, feedback);
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.error).toBeUndefined();
  const data = body.result.structuredContent.data;
  expect(data).toEqual({ feedbackId: expect.any(String), status: 'submitted' });
  expect(JSON.parse(body.result.content[0].text)).toEqual({ data });
  const stored = await fixture.db.prepare('SELECT user_id, category, message FROM product_feedback WHERE id = ?').bind(data.feedbackId).first();
  expect(stored).toEqual({ user_id: account.userId, category: 'feature_request', message: 'Let me schedule a message.' });
});

it('publishes the feedback guidance in discovery and in the tool catalog', async () => {
  const { accessToken } = await fixture.issue();
  const discovery = await fixture.rpc(accessToken, 'server/discover');
  expect(discovery.body.result.instructions).toContain('offer once to send a feature request');
  const catalog = await fixture.rpc(accessToken, 'tools/list');
  expect(catalog.body.result.tools).toContainEqual(expect.objectContaining({
    name: 'submit_feedback',
    title: 'Send feedback to WaPilot',
    description: expect.stringContaining('Show the user the exact text to send and wait for approval'),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }));
});

it('keeps repeat submissions, conflicts, and expiry scoped to the account', async () => {
  const one = await fixture.issue({ ...writeScope, email: 'feedback-a@example.test' });
  const two = await fixture.issue({ ...writeScope, email: 'feedback-b@example.test' });
  const now = Date.now() + 60_000;
  await fixture.clock(now);
  try {
    const attempts = await Promise.all(Array.from({ length: 6 }, () => submit(one.accessToken, feedback)));
    const original = attempts[0].body.result.structuredContent.data;
    for (const attempt of attempts) expect(attempt.body.result.structuredContent.data).toEqual(original);
    const conflict = await submit(one.accessToken, { ...feedback, message: 'Do not replace the original.' });
    expect(conflict.body.result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'feedback_conflict', status: 409 } } } });
    expect(conflict.body.result.structuredContent.data.error.hint).toContain('reuse the original');
    const separate = await submit(two.accessToken, feedback);
    expect(separate.body.result.structuredContent.data.feedbackId).not.toBe(original.feedbackId);
    const rows = await fixture.db.prepare('SELECT id, message, expires_at FROM product_feedback WHERE user_id = ?').bind(one.userId).all();
    const expiresAt = now + 90 * 24 * 60 * 60 * 1000;
    expect(rows.results).toEqual([{ id: original.feedbackId, message: feedback.message.trim(), expires_at: expiresAt }]);
    expect((await fixture.scheduled(expiresAt - 1)).outcome).toBe('ok');
    expect(await fixture.db.prepare('SELECT id FROM product_feedback WHERE id = ?').bind(original.feedbackId).first()).toEqual({ id: original.feedbackId });
    expect((await fixture.scheduled(expiresAt)).outcome).toBe('ok');
    expect(await fixture.db.prepare('SELECT id FROM product_feedback WHERE id = ?').bind(original.feedbackId).first()).toBeNull();
  } finally { await fixture.clock(); }
});

it('accepts feedback writes only with write scope and an active D1 account', async () => {
  const readOnly = await fixture.issue({ email: 'feedback-read@example.test' });
  const denied = await submit(readOnly.accessToken, feedback);
  expect(denied.response.status).toBe(403);
  expect(denied.response.headers.get('www-authenticate')).toContain('insufficient_scope');
  const disabled = await fixture.issue({ ...writeScope, email: 'feedback-disabled@example.test' });
  await fixture.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(disabled.userId).run();
  expect((await submit(disabled.accessToken, feedback)).response.status).toBe(403);
  const rows = await fixture.db.prepare('SELECT id FROM product_feedback WHERE user_id IN (?, ?)').bind(readOnly.userId, disabled.userId).all();
  expect(rows.results).toEqual([]);
});

it('rejects invalid input and keeps feedback text out of failure diagnostics', async () => {
  const account = await fixture.issue({ ...writeScope, email: 'feedback-validation@example.test' });
  const privateText = 'private-feedback-fixture';
  for (const input of [
    { ...feedback, category: privateText },
    { ...feedback, message: ' ' },
    { ...feedback, message: privateText.repeat(200) },
    { ...feedback, idempotencyKey: privateText },
    { ...feedback, [privateText]: true },
  ]) {
    const { body } = await submit(account.accessToken, input);
    expect(body.result.isError).toBe(true);
    expect(JSON.stringify(body)).not.toContain(privateText);
  }
  await fixture.db.prepare(`CREATE TRIGGER deny_fixture_feedback BEFORE INSERT ON product_feedback
    WHEN NEW.message = '${privateText}' BEGIN SELECT RAISE(ABORT, '${privateText}'); END`).run();
  const { body } = await submit(account.accessToken, { ...feedback, message: privateText });
  expect(body.result).toMatchObject({ isError: true, structuredContent: { data: { error: { code: 'feedback_unavailable', status: 503 } } } });
  expect(body.result.structuredContent.data.error.hint).toContain('reuse the same idempotencyKey, category, and message');
  expect(JSON.stringify(body) + fixture.logs.join('\n')).not.toContain(privateText);
  expect((await fixture.db.prepare('SELECT id FROM product_feedback WHERE user_id = ?').bind(account.userId).all()).results).toEqual([]);
});
