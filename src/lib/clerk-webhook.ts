import { verifyWebhook } from '@clerk/backend/webhooks';
import type { Env } from '../types';
import { activateClerkIdentity, automaticActivationCutoff, isClerkUserId, logClerkActivation } from './clerk-activation';

export async function clerkWebhook(request: Request, env: Env): Promise<Response> {
  const respond = (status: number, outcome: Parameters<typeof logClerkActivation>[1]) => {
    logClerkActivation('webhook', outcome);
    return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  };
  const signingSecret = env.CLERK_WEBHOOK_SIGNING_SECRET;
  if (!signingSecret) return respond(503, 'signing_secret_unavailable');
  const event = await verifyWebhook(request, { signingSecret }).catch(() => null);
  if (!event) return respond(400, 'invalid_signature');
  if (event.type !== 'user.created' && event.type !== 'user.updated') return respond(204, 'ignored_event');
  if (!isClerkUserId(event.data?.id)) return respond(400, 'invalid_event');
  const cutoff = automaticActivationCutoff(env);
  if (cutoff === undefined) return respond(204, 'disabled');
  try {
    const result = await activateClerkIdentity(env, event.data.id, { cutoff });
    return respond(result.state === 'unverified' ? 503 : 204, result.state);
  } catch {
    return respond(503, 'unavailable');
  }
}
