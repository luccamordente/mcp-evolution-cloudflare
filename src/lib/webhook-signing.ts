import { z } from 'zod';

function secretBytes(secret: string): Uint8Array<ArrayBuffer> {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) throw new Error('Invalid signing secret');
  const bytes = Uint8Array.from(atob(secret.slice(6)), c=>c.charCodeAt(0));
  if (bytes.length < 24 || bytes.length > 64 || btoa(String.fromCharCode(...bytes)) !== secret.slice(6)) throw new Error('Invalid signing secret');
  return bytes;
}
export const webhookSigningKeySchema = z.string().max(100).refine(value => { try { secretBytes(value); return true; } catch { return false; } }, 'WaPilot requires a whsec_ base64 signing key of 24–64 bytes.');

/** Sign exactly the bytes sent, including both keys only during the finite rotation window. */
export async function eventWebhookHeaders(secrets: readonly string[], body: string, webhookId: string, subscriptionId: string, now = Date.now()): Promise<Record<string,string>> {
  const timestamp = String(Math.floor(now/1000));
  const signatures = await Promise.all(secrets.map(async secret => {
    const key = await crypto.subtle.importKey('raw', secretBytes(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
    const signed = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${webhookId}.${timestamp}.${body}`)));
    return 'v1,'+btoa(String.fromCharCode(...signed));
  }));
  return {'content-type':'application/json','webhook-id':webhookId,'webhook-timestamp':timestamp,'webhook-signature':signatures.join(' '),'X-MCP-Subscription-Id':subscriptionId};
}
