import { afterAll, beforeAll, expect, it } from 'vitest';
import { decryptToken, encryptToken } from '../src/lib/crypto';
import { createHash, createHmac } from 'node:crypto';
import { eventRuntime } from './helpers/mcp-events-runtime';
import { seedLegacyMcpEventSubscription } from './helpers/legacy-mcp-events';

const secret = 'whsec_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
const callback = 'https://receiver.example.test/callback';
let mode: 'valid'|'invalid'|'truncated'|'redirect'|'blocked'|'timeout'|'malformed' = 'valid';
let blocked: (()=>void)|undefined;
let entered: (()=>void)|undefined;
const requests: {url:string;body:string;headers:Record<string,string>}[] = [];
let fixture: Awaited<ReturnType<typeof eventRuntime>>;
let account: Awaited<ReturnType<typeof fixture.issue>>;
beforeAll(async () => {
  fixture = await eventRuntime(async request => {
    const input = await request.json() as {url:string;body:string;headers:Record<string,string>};
    requests.push(input);
    if (entered) { const notify = entered; entered = undefined; notify(); await new Promise<void>(resolve => { blocked = resolve; }); }
    if (mode === 'invalid') return Response.json({status:200,body:JSON.stringify({challenge:'wrong'})});
    if (mode === 'truncated') return Response.json({status:200,body:JSON.stringify({challenge:JSON.parse(input.body).challenge}),bodyTruncated:true});
    if (mode === 'redirect') return Response.json({status:302,body:''});
    if (mode === 'blocked') return Response.json({error:'destination_blocked'},{status:400});
    if (mode === 'timeout') return Response.json({error:'callback_timeout'},{status:504});
    if (mode === 'malformed') return Response.json({status:200,body:'<html>no challenge</html>'});
    return Response.json({status:200,body:JSON.stringify({challenge:JSON.parse(input.body).challenge})});
  });
  account = await fixture.issue();
});
afterAll(async () => { await fixture?.runtime.dispose(); });

it('discovers only message.activity through authenticated stateless MCP on the pinned SDK', async () => {
  const discovery = await fixture.rpc(account.accessToken,'server/discover');
  expect(discovery.response.status).toBe(200);
  expect(discovery.body.result).toMatchObject({supportedVersions:['2026-07-28'],capabilities:{events:{}}});
  expect(discovery.response.headers.get('Mcp-Session-Id')).toBeNull();
  const catalog = await fixture.rpc(account.accessToken,'events/list');
  expect(catalog.body.result.events).toHaveLength(1);
  expect(catalog.body.result.events[0]).toMatchObject({
    name:'message.activity',delivery:['webhook'],
    inputSchema:{required:['connectionId','conversationIds'],additionalProperties:false,properties:{
      connectionId:{type:'string',format:'uuid'},
      conversationIds:{anyOf:[{type:'array',minItems:1,maxItems:25},{type:'string',const:'all'}]},
      events:{minItems:1,maxItems:2,uniqueItems:true},
      keywords:{minItems:1,maxItems:20,items:{type:'string'}},
      mentions:{minItems:1,maxItems:20},
    }},
    payloadSchema:{properties:{event:{enum:['message.received','message.sent']},direction:{enum:['inbound','outbound']}}},
  });
  const keyword = catalog.body.result.events[0].inputSchema.properties.keywords.items;
  for (const flags of ['', 'u']) {
    const pattern = new RegExp(keyword.pattern, flags);
    expect(pattern.test('  ' + '🌱'.repeat(100) + '\n')).toBe(true);
    expect(pattern.test('🌱'.repeat(101))).toBe(false);
    expect(pattern.test(' \t')).toBe(false);
  }
  expect(keyword.maxLength).toBeUndefined();
  const { description } = catalog.body.result.events[0];
  expect(description).toMatch(/starts when .* activated/);
  expect(description).not.toContain('search_messages');
  expect(description).toMatch(/new subscriptions require.*connectionId/i);
  expect(description).toMatch(/implicit connection.*renew.*active.*cancel.*original.*arguments/i);
  expect(description).toMatch(/omit ttlMs.*seven days/i);
  expect(description).toMatch(/positive integer.*milliseconds.*up to seven days/i);
  expect(description).toMatch(/refreshBefore.*ISO 8601/i);
  expect(description).toMatch(/ttlMs: null.*no expiry.*refreshBefore: null/i);
});

function subscription(arguments_:Record<string,unknown> = {}, url = callback) {
  return {name:'message.activity',arguments:{connectionId:account.connections[0],conversationIds:['15550000001'],...arguments_},delivery:{mode:'webhook',url,secret},cursor:null};
}

// Reproduce a saved subscription from before connectionId was required for new registrations.
async function seedImplicitActivity(url:string, conversationId:string, activatedAt:number, expiresAt:number) {
  const hash = (value:string) => createHash('sha256').update(value).digest('hex');
  const {userId,grantId,clientId,connections} = account;
  const providerUserId = encodeURIComponent('fixture-a@example.test');
  const resource = 'https://mcp.invalid/mcp';
  const principalKey = hash(JSON.stringify({userId,providerUserId,grantId,clientId,resource}));
  const argumentsJson = JSON.stringify({conversationIds:[conversationId],events:['message.received','message.sent']});
  const id = 'sub_'+hash(JSON.stringify([principalKey,url,'message.activity',argumentsJson]));
  const encrypted = await encryptToken(secret,'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  await fixture.db.prepare(`INSERT INTO event_subscriptions (id,user_id,provider_user_id,grant_id,client_id,resource,
    principal_key,connection_id,event_name,arguments_json,conversation_id,callback_url,state,activated_at,expires_at,encrypted_secret,secret_hash)
    VALUES (?,?,?,?,?,?,?,?,'message.activity',?,'',?,'active',?,?,?,?)`)
    .bind(id,userId,providerUserId,grantId,clientId,resource,principalKey,connections[0],argumentsJson,url,activatedAt,expiresAt,encrypted,hash(secret)).run();
  return id;
}

async function deliverMessage(connectionId:string, conversationId:string, id:string, at = Date.now()) {
  const hook = await fixture.webhook(connectionId);
  const start = requests.length;
  const response = await fixture.fetch(hook.path,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      jsonapi:{version:'1.1'},meta:{event:'Message',instanceId:hook.instanceId},
      data:{type:'message',id,attributes:{at,encodingFormat:'text/plain',body:{text:'Synthetic message'}},
        relationships:{author:{data:{type:'chat',id:conversationId}}},meta:{chat:conversationId,fromMe:false}},
    }),
  });
  expect(response.status).toBe(202);
  const jobs = fixture.published.splice(0);
  if (jobs.length) expect((await fixture.queue(jobs)).outcome).toBe('ok');
  return requests.slice(start).map(({headers,body}) => ({
    id:headers['X-MCP-Subscription-Id'],data:JSON.parse(body).data,
  }));
}

it('requires a connection owned by the subscriber before verifying a new message.activity callback', async () => {
  const other = await fixture.issue({email:'activity-foreign@example.test'});
  const before = requests.length;
  for (const connectionId of [undefined,other.connections[0]]) {
    const response = await fixture.rpc(account.accessToken,'events/subscribe',subscription({connectionId},callback+'/explicit-required'));
    expect(response.body.error).toMatchObject({code:-32602});
  }
  expect(requests).toHaveLength(before);
});

it('verifies a signed callback and persists a finite grant-owned subscription without bearer or plaintext secrets', async () => {
  const before = Date.now();
  const result = await fixture.rpc(account.accessToken,'events/subscribe',subscription());
  expect(result.body.result).toMatchObject({id:expect.stringMatching(/^sub_/),cursor:null,truncated:false});
  expect(Date.parse(result.body.result.refreshBefore)).toBeGreaterThanOrEqual(before+7*86400000);
  expect(Date.parse(result.body.result.refreshBefore)).toBeLessThanOrEqual(Date.now()+7*86400000);
  const request = requests.at(-1)!;
  expect(JSON.parse(request.body)).toMatchObject({type:'verification',challenge:expect.any(String)});
  const signed = `${request.headers['webhook-id']}.${request.headers['webhook-timestamp']}.${request.body}`;
  expect(request.headers['webhook-signature']).toBe('v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(signed).digest('base64'));
  expect(request.headers['X-MCP-Subscription-Id']).toBe(result.body.result.id);
  expect(Object.keys(request.headers).map(key=>key.toLowerCase()).sort()).toEqual(['content-type','webhook-id','webhook-signature','webhook-timestamp','x-mcp-subscription-id']);
  expect(Number(request.headers['webhook-timestamp'])*1000).toBeGreaterThanOrEqual(before-1000);
  const row = await fixture.db.prepare('SELECT * FROM event_subscriptions WHERE id = ?').bind(result.body.result.id).first();
  expect(row).toMatchObject({user_id:account.userId,grant_id:account.grantId,client_id:account.clientId,connection_id:account.connections[0],state:'active'});
  expect(JSON.stringify(row)).not.toContain(secret);
  expect(JSON.stringify(row)).not.toContain(account.accessToken);
});

it('renews one canonical subscription concurrently for equivalent arguments', async () => {
  const args = {
    conversationIds:['  15550000002:1@s.whatsapp.net  ','15550000000-1@g.us','15550000002'],
    keywords:['ORÇAMENTO','orçamento','Proposta'],
    mentions:['15550000005:3@s.whatsapp.net','15550000004@lid'],
  };
  const equivalent = {
    events:['message.sent','message.received'],
    conversationIds:['15550000000-1@g.us','15550000002'],
    keywords:['proposta','orçamento'],
    mentions:['15550000004@lid','15550000005','15550000005@s.whatsapp.net'],
  };
  const first = await fixture.rpc(account.accessToken,'events/subscribe',subscription(args));
  expect(first.body.result).toBeDefined();
  const refreshed = await Promise.all(Array.from({length:6},()=>fixture.rpc(account.accessToken,'events/subscribe',{...subscription(equivalent),ttlMs:60000})));
  expect(refreshed.map(r=>r.body.result?.id)).toEqual(Array(6).fill(first.body.result.id));
  const rows = await fixture.db.prepare('SELECT connection_id, expires_at FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).all();
  expect(rows.results).toHaveLength(1);
  expect(rows.results[0]).toMatchObject({connection_id:account.connections[0]});
  expect(Number(rows.results[0].expires_at)).toBeLessThanOrEqual(Date.now()+60000);
  const explicit = await fixture.rpc(account.accessToken,'events/subscribe',subscription({...equivalent,connectionId:account.connections[1]}));
  const sentOnly = await fixture.rpc(account.accessToken,'events/subscribe',subscription({...equivalent,events:['message.sent']}));
  expect(explicit.body.result.id).not.toBe(first.body.result.id);
  expect(sentOnly.body.result.id).not.toBe(first.body.result.id);
  const cancelled = await fixture.rpc(account.accessToken,'events/unsubscribe',{
    name:'message.activity',arguments:{...equivalent,connectionId:account.connections[0]},delivery:{mode:'webhook',url:callback},
  });
  expect(cancelled.body.result).toMatchObject({resultType:'complete'});
  expect((await fixture.db.prepare('SELECT state FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first())?.state).toBe('cancelled');
});

it('renews and ends an implicit activity subscription on its original connection after changing the default', async () => {
  const [original,replacement] = account.connections;
  const conversationId = '15550000003', url = callback+'/implicit-historical';
  const now = Date.now();
  const id = await seedImplicitActivity(url,conversationId,now-1000,now+60_000);
  const input = subscription({connectionId:undefined,conversationIds:[conversationId]},url);
  const setDefault = (connectionId:string) => fixture.fetch('/api/connections/'+connectionId+'/default',{method:'POST'});
  expect((await setDefault(replacement)).status).toBe(200);
  try {
    const renewed = await fixture.rpc(account.accessToken,'events/subscribe',{...input,ttlMs:120_000});
    expect(renewed.body.result).toMatchObject({id});
    expect(Date.parse(renewed.body.result.refreshBefore)).toBeGreaterThan(now+60_000);
    expect(await deliverMessage(original,conversationId,'original-connection')).toEqual([
      {id,data:expect.objectContaining({connectionId:original,messageId:'original-connection'})},
    ]);
    expect(await deliverMessage(replacement,conversationId,'changed-default')).toEqual([]);
    const stop = {name:input.name,arguments:input.arguments,delivery:{mode:'webhook',url}};
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await fixture.rpc(account.accessToken,'events/unsubscribe',stop)).body.result).toMatchObject({resultType:'complete'});
    }
    expect(await deliverMessage(original,conversationId,'implicit-after-stop')).toEqual([]);
    expect((await fixture.rpc(account.accessToken,'events/subscribe',input)).body.error).toMatchObject({code:-32602});
  } finally {
    await setDefault(original);
  }
});

it('cannot renew an implicit activity subscription that expires during callback verification', async () => {
  const url = callback+'/implicit-expiration-race', conversationId = '15550000004';
  const now = Date.now(), expiresAt = now+60_000;
  await seedImplicitActivity(url,conversationId,now-1000,expiresAt);
  await fixture.clock(now);
  const input = subscription({connectionId:undefined,conversationIds:[conversationId]},url);
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const pending = fixture.rpc(account.accessToken,'events/subscribe',input);
  try {
    await reached;
    await fixture.clock(expiresAt);
    blocked?.();
    expect((await pending).body.error).toMatchObject({code:-32015,data:{reason:'superseded'}});
    expect((await fixture.rpc(account.accessToken,'events/subscribe',input)).body.error).toMatchObject({code:-32602});
  } finally {
    blocked?.();
    blocked = undefined;
    entered = undefined;
    await fixture.clock();
  }
});

it.each(['invalid','truncated','redirect','malformed'] as const)('does not activate a callback with a %s challenge response', async invalid => {
  mode = invalid;
  const response = await fixture.rpc(account.accessToken,'events/subscribe',subscription({},callback+'/'+invalid));
  mode = 'valid';
  expect(response.body.error).toMatchObject({code:-32015,data:{reason:'challenge_failed'}});
  const row = await fixture.db.prepare('SELECT state, encrypted_secret FROM event_subscriptions WHERE callback_url = ?').bind(callback+'/'+invalid).first();
  expect(row).toMatchObject({state:'pending',encrypted_secret:null});
});

it('cleans failed verification metadata even when the requested subscription has no expiry', async () => {
  const url = callback+'/failed-indefinite';
  const now = Date.now();
  mode = 'invalid';
  try {
    const input = { ...subscription({},url), ttlMs:null };
    const response = await fixture.rpc(account.accessToken,'events/subscribe',input);
    expect(response.body.error).toMatchObject({code:-32015,data:{reason:'challenge_failed'}});
    const lookup = fixture.db.prepare('SELECT state FROM event_subscriptions WHERE callback_url = ?').bind(url);
    expect(await lookup.first()).toEqual({state:'pending'});

    expect((await fixture.scheduled(now+8*86_400_000+60_000)).outcome).toBe('ok');
    expect(await lookup.first()).toBeNull();
  } finally {
    mode = 'valid';
  }
});

it('does not reactivate a subscription when cancellation wins an outstanding challenge', async () => {
  const url = callback+'/cancel-race', input = subscription({},url);
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const pending = fixture.rpc(account.accessToken,'events/subscribe',input);
  await reached;
  const cancel = {name:input.name,arguments:input.arguments,delivery:{mode:'webhook',url}};
  expect((await fixture.rpc(account.accessToken,'events/unsubscribe',cancel)).body.result).toMatchObject({resultType:'complete'});
  expect((await fixture.rpc(account.accessToken,'events/unsubscribe',cancel)).body.result).toMatchObject({resultType:'complete'});
  blocked!(); blocked = undefined;
  expect((await pending).body.error).toMatchObject({code:-32015,data:{reason:'superseded'}});
  expect((await fixture.db.prepare('SELECT state, encrypted_secret FROM event_subscriptions WHERE callback_url = ?').bind(url).first())).toMatchObject({state:'cancelled',encrypted_secret:null});
});

it('refuses activation if access is disabled while a valid callback challenge is outstanding', async () => {
  const url = callback+'/disabled-race';
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const pending = fixture.rpc(account.accessToken,'events/subscribe',subscription({},url));
  await reached;
  await fixture.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(account.userId).run();
  blocked!(); blocked = undefined;
  const result = await pending;
  await fixture.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(account.userId).run();
  expect(result.body.error).toMatchObject({code:-32003});
  expect((await fixture.db.prepare('SELECT state, encrypted_secret FROM event_subscriptions WHERE callback_url = ?').bind(url).first())).toMatchObject({state:'pending',encrypted_secret:null});
});

it('keeps exactly two encrypted keys for a fixed rotation window and never extends that window on same-key refresh', async () => {
  const url = callback+'/rotation', input = subscription({},url);
  const first = await fixture.rpc(account.accessToken,'events/subscribe',input);
  const replacement = 'whsec_AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
  expect((await fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:replacement}})).body.result.id).toBe(first.body.result.id);
  const rotated = await fixture.db.prepare('SELECT encrypted_previous_secret, previous_secret_until FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first();
  expect(rotated?.encrypted_previous_secret).toEqual(expect.any(String));
  expect(Number(rotated?.previous_secret_until)).toBeLessThanOrEqual(Date.now()+300000);
  await fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:replacement}});
  expect((await fixture.db.prepare('SELECT previous_secret_until FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first())?.previous_secret_until).toBe(rotated?.previous_secret_until);
  await fixture.db.prepare('UPDATE event_subscriptions SET previous_secret_until = 1 WHERE id = ?').bind(first.body.result.id).run();
  await fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:replacement}});
  expect(await fixture.db.prepare('SELECT encrypted_previous_secret, previous_secret_until FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first()).toMatchObject({encrypted_previous_secret:null,previous_secret_until:null});
});

it.each([undefined,30*86400000,10000])('grants a finite bounded lifetime for ttlMs %s', async ttlMs => {
  const before = Date.now(), requested = ttlMs === 10000 ? 10000 : 7*86400000;
  const result = await fixture.rpc(account.accessToken,'events/subscribe',{...subscription({},callback+'/ttl-'+String(ttlMs)),...(ttlMs !== undefined ? {ttlMs}: {})});
  expect(Date.parse(result.body.result.refreshBefore)).toBeGreaterThanOrEqual(before+requested);
  expect(Date.parse(result.body.result.refreshBefore)).toBeLessThanOrEqual(Date.now()+requested);
});

it('delivers after seven days only for subscriptions without expiry and stops them on cancellation or revocation', async () => {
  const owner = await fixture.issue({scope:'mcp:read offline_access'});
  const revocable = await fixture.issue({clientId:owner.clientId});
  const connectionId = owner.connections[0], conversationId = '15550000005';
  const args = {connectionId,conversationIds:[conversationId]};
  const renewable = subscription(args,callback+'/lifetime-default');
  const brief = subscription(args,callback+'/lifetime-brief');
  const permanent = subscription(args,callback+'/lifetime-permanent');
  const revocationTarget = subscription(args,callback+'/lifetime-revoked');
  const now = Date.now(), week = 7*86400000;
  await fixture.clock(now);
  try {
    const subscribe = async (token:string, input:Record<string,unknown>, refreshBefore:string|null) => {
      const response = await fixture.rpc(token,'events/subscribe',input);
      expect(response.body.result).toMatchObject({id:expect.stringMatching(/^sub_/),refreshBefore});
      return String(response.body.result.id);
    };
    const finite = await subscribe(owner.accessToken,renewable,new Date(now+week).toISOString());
    const short = await subscribe(owner.accessToken,{...brief,ttlMs:10_000},new Date(now+10_000).toISOString());
    const unlimited = await subscribe(owner.accessToken,{...permanent,ttlMs:null},null);
    const revoked = await subscribe(revocable.accessToken,{...revocationTarget,ttlMs:null},null);
    const receive = async (id:string, at:number) => (await deliverMessage(connectionId,conversationId,id,at)).map(event=>event.id).sort();

    await fixture.clock(now+1000);
    expect(await receive('all-vigencies',now+1000)).toEqual([finite,short,unlimited,revoked].sort());
    await fixture.clock(now+10_000);
    expect(await receive('short-expired',now+10_000)).toEqual([finite,unlimited,revoked].sort());
    const late = now+week+1;
    await fixture.clock(late);
    expect(await receive('only-unlimited',late)).toEqual([unlimited,revoked].sort());

    const refresh = await fixture.fetch('/oauth/token',{method:'POST',body:new URLSearchParams({
      grant_type:'refresh_token',refresh_token:owner.refreshToken,client_id:owner.clientId,resource:'https://mcp.invalid/mcp',
    })});
    expect(refresh.status).toBe(200);
    const {access_token} = await refresh.json() as {access_token:string};
    const stopped = await fixture.rpc(access_token,'events/unsubscribe',{
      name:permanent.name,arguments:permanent.arguments,delivery:{mode:'webhook',url:permanent.delivery.url},
    });
    expect(stopped.body.result).toMatchObject({resultType:'complete'});
    expect(await receive('unlimited-cancelled',late)).toEqual([revoked]);
    expect((await fixture.fetch('/connections/authorizations/'+revocable.grantId+'/revoke',{method:'POST'})).status).toBe(200);
    expect(await receive('unlimited-revoked',late)).toEqual([]);
  } finally {
    await fixture.clock();
  }
});

it('bounds callback verification cache by principal and URL without sliding its lifetime', async () => {
  const url = callback+'/cache', input = subscription({},url);
  await fixture.rpc(account.accessToken,'events/subscribe',input);
  const verified = await fixture.db.prepare('SELECT verified_until FROM event_subscriptions WHERE callback_url = ?').bind(url).first();
  const before = requests.length;
  await fixture.rpc(account.accessToken,'events/subscribe',subscription({conversationIds:['15550000012']},url));
  expect(requests).toHaveLength(before);
  const times = await fixture.db.prepare('SELECT verified_until FROM event_subscriptions WHERE callback_url = ?').bind(url).all();
  expect(times.results.map(r=>r.verified_until)).toEqual([verified?.verified_until,verified?.verified_until]);
  const otherGrant = await fixture.issue({clientId:account.clientId});
  await fixture.rpc(otherGrant.accessToken,'events/subscribe',input);
  expect(requests).toHaveLength(before+1);
  await fixture.db.prepare('UPDATE event_subscriptions SET verified_until = 1 WHERE callback_url = ?').bind(url).run();
  await fixture.rpc(account.accessToken,'events/subscribe',input);
  expect(requests).toHaveLength(before+2);
  expect(JSON.parse(requests.at(-1)!.body).challenge).not.toBe(JSON.parse(requests.at(-2)!.body).challenge);
});

it('isolates accounts, grants and fixed connections, including idempotent unsubscribe', async () => {
  const input = subscription({connectionId:account.connections[0]},callback+'/isolation');
  const a = await fixture.rpc(account.accessToken,'events/subscribe',input);
  const otherGrant = await fixture.issue({clientId:account.clientId});
  const otherAccount = await fixture.issue({email:'fixture-b@example.test'});
  const a2 = await fixture.rpc(otherGrant.accessToken,'events/subscribe',input);
  expect(a2.body.result.id).not.toBe(a.body.result.id);
  expect((await fixture.rpc(otherAccount.accessToken,'events/subscribe',input)).body.error).toMatchObject({code:-32602});
  const cancel = {name:input.name,arguments:input.arguments,delivery:{mode:'webhook',url:input.delivery.url}};
  await fixture.rpc(otherAccount.accessToken,'events/unsubscribe',cancel);
  await fixture.rpc(otherGrant.accessToken,'events/unsubscribe',cancel);
  expect((await fixture.db.prepare('SELECT state FROM event_subscriptions WHERE id = ?').bind(a.body.result.id).first())?.state).toBe('active');
  expect((await fixture.db.prepare('SELECT state FROM event_subscriptions WHERE id = ?').bind(a2.body.result.id).first())?.state).toBe('cancelled');
});

it('stops a grant locally before Provider revocation without affecting another grant', async () => {
  const one = await fixture.issue(), two = await fixture.issue({clientId:one.clientId});
  const input = subscription({},callback+'/local-revoke');
  const first = await fixture.rpc(one.accessToken,'events/subscribe',input);
  const second = await fixture.rpc(two.accessToken,'events/subscribe',input);
  const response = await fixture.fetch('/connections/authorizations/'+one.grantId+'/revoke',{method:'POST'});
  expect(response.status).toBe(200);
  expect(await fixture.db.prepare('SELECT state, encrypted_secret FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first()).toMatchObject({state:'revoked',encrypted_secret:null});
  expect((await fixture.db.prepare('SELECT state FROM event_subscriptions WHERE id = ?').bind(second.body.result.id).first())?.state).toBe('active');
  expect((await fixture.rpc(one.accessToken,'events/subscribe',input)).response.status).toBe(401);
});

it('refuses activation after external Provider revocation races a valid challenge', async () => {
  const grant = await fixture.issue();
  const url = callback+'/external-revoke';
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const pending = fixture.rpc(grant.accessToken,'events/subscribe',subscription({},url));
  await reached;
  await fixture.fetch('/fixture/revoke?'+new URLSearchParams({grantId:grant.grantId,providerUserId:'fixture-a%40example.test'}));
  blocked!(); blocked = undefined;
  expect((await pending).body.error).toMatchObject({code:-32003});
  expect((await fixture.db.prepare('SELECT state, encrypted_secret FROM event_subscriptions WHERE callback_url = ?').bind(url).first())).toMatchObject({state:'pending',encrypted_secret:null});
});

it('requires read scope and rejects invalid event filters, callbacks, secrets and replay cursors', async () => {
  const readless = await fixture.issue({scope:'mcp:write'});
  expect((await fixture.rpc(readless.accessToken,'events/list')).body.error).toMatchObject({code:-32003});
  const input = subscription();
  expect((await fixture.rpc(readless.accessToken,'events/subscribe',input)).body.error).toMatchObject({code:-32003});
  const conversations = Array.from({length:25}, (_, i) => String(15550000100+i));
  const choices = Array.from({length:20}, (_, i) => String(15550000200+i));
  const excessive = (items: string[]) => [...items, '15550000300'];
  const invalid = [
    {...input,name:'message.sent'}, {...input,arguments:{}},
    subscription({connectionId:'unknown'}), subscription({conversationIds:[]}), subscription({conversationIds:['chat']}),
    subscription({conversationIds:excessive(conversations)}), subscription({conversationId:'15550000001'}),
    subscription({events:[]}), subscription({events:['message.received','message.received']}), subscription({events:['message.read']}),
    subscription({keywords:[]}), subscription({keywords:['   ']}), subscription({keywords:excessive(choices)}),
    subscription({keywords:['🌎'.repeat(101)]}),
    subscription({mentions:[]}), subscription({mentions:excessive(choices)}), subscription({mentions:['15550000000-1@g.us']}),
    subscription({other:'field'}), {...input,delivery:{...input.delivery,url:'http://receiver.example.test'}},
    {...input,delivery:{...input.delivery,url:'https://user:password@receiver.example.test'}},
    {...input,delivery:{...input.delivery,secret:'whsec_YWJj'}}, {...input,cursor:'replay'}, {...input,ttlMs:0},
  ];
  const before = requests.length;
  for (const params of invalid) expect((await fixture.rpc(account.accessToken,'events/subscribe',params)).body.error).toMatchObject({code:-32602});
  expect(requests).toHaveLength(before);
  const maximum = subscription({
    conversationIds:conversations,events:['message.sent'],
    keywords:['🌎'.repeat(100),...choices.slice(1)],mentions:choices,
  },callback+'/accepted-limits');
  expect((await fixture.rpc(account.accessToken,'events/subscribe',maximum)).body.result).toMatchObject({id:expect.stringMatching(/^sub_/)});
  expect(requests).toHaveLength(before+1);
});

it('fails closed with a sanitized error when public Provider grant enumeration is unavailable', async () => {
  const response = await fixture.rpc(account.accessToken,'events/subscribe',subscription({},callback+'/provider-failure'),{'x-fixture-provider-failure':'1'});
  expect(response.body.error).toMatchObject({code:-32603,message:'WaPilot could not complete the event request.'});
  expect(JSON.stringify(response.body)).not.toMatch(/do-not-return|private fixture payload|token=/);
  expect((await fixture.db.prepare('SELECT COUNT(*) AS count FROM event_subscriptions WHERE callback_url = ?').bind(callback+'/provider-failure').first())?.count).toBe(0);
});

it('does not let a late stale rotation overwrite a newer secret', async () => {
  const url = callback+'/rotation-race', input = subscription({},url);
  const first = await fixture.rpc(account.accessToken,'events/subscribe',input);
  await fixture.db.prepare('UPDATE event_subscriptions SET verified_until = 1 WHERE id = ?').bind(first.body.result.id).run();
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const secretB = 'whsec_AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
  const secretC = 'whsec_AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';
  const pending = fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:secretB}});
  await reached;
  const newest = await fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:secretC}});
  expect(newest.body.result.id).toBe(first.body.result.id);
  blocked!(); blocked = undefined;
  expect((await pending).body.error).toMatchObject({code:-32015,data:{reason:'superseded'}});
  const snapshot = await fixture.db.prepare('SELECT encrypted_secret, previous_secret_until FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first();
  expect(await decryptToken(String(snapshot?.encrypted_secret),'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).toBe(secretC);
  await fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:secretC}});
  expect((await fixture.db.prepare('SELECT previous_secret_until FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first())?.previous_secret_until).toBe(snapshot?.previous_secret_until);
});

it('reactivates an expired subscription on its fixed connection without reviving expired signing keys', async () => {
  const url = callback+'/expired', input = subscription({},url);
  const first = await fixture.rpc(account.accessToken,'events/subscribe',input);
  const initial = await fixture.db.prepare('SELECT connection_id FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first();
  await fixture.db.prepare('UPDATE event_subscriptions SET expires_at = 1, activated_at = 1 WHERE id = ?').bind(first.body.result.id).run();
  const before = Date.now();
  const replacement = 'whsec_AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
  const refreshed = await fixture.rpc(account.accessToken,'events/subscribe',{...input,delivery:{...input.delivery,secret:replacement}});
  expect(refreshed.body.result.id).toBe(first.body.result.id);
  expect(await fixture.db.prepare('SELECT connection_id, activated_at, encrypted_previous_secret FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first()).toMatchObject({connection_id:initial?.connection_id,activated_at:expect.any(Number),encrypted_previous_secret:null});
  expect(Number((await fixture.db.prepare('SELECT activated_at FROM event_subscriptions WHERE id = ?').bind(first.body.result.id).first())?.activated_at)).toBeGreaterThanOrEqual(before);
});

it('preserves subscription identity when the OAuth access token refreshes within the same grant', async () => {
  const grant = await fixture.issue({scope:'mcp:read offline_access'});
  const input = subscription({},callback+'/token-refresh');
  const first = await fixture.rpc(grant.accessToken,'events/subscribe',input);
  const tokenResponse = await fixture.fetch('/oauth/token',{method:'POST',body:new URLSearchParams({grant_type:'refresh_token',refresh_token:grant.refreshToken,client_id:grant.clientId,resource:'https://mcp.invalid/mcp'})});
  expect(tokenResponse.status).toBe(200);
  const token = await tokenResponse.json() as {access_token:string};
  expect((await fixture.rpc(token.access_token,'events/subscribe',input)).body.result.id).toBe(first.body.result.id);
});

it('finds the authorization beyond the first public Provider grant page', async () => {
  const email = 'pagination@example.test';
  const grants = [await fixture.issue({email})];
  for (let i=0; i<100; i++) grants.push(await fixture.issue({email,clientId:grants[0].clientId}));
  const first = await (await fixture.fetch('/fixture/grants?'+new URLSearchParams({user:encodeURIComponent(email)}))).json() as {items:{id:string}[];cursor:string};
  expect(first.items).toHaveLength(100);
  const second = await (await fixture.fetch('/fixture/grants?'+new URLSearchParams({user:encodeURIComponent(email),cursor:first.cursor}))).json() as {items:{id:string}[]};
  const last = grants.find(g=>g.grantId === second.items[0].id)!;
  expect((await fixture.rpc(last.accessToken,'events/subscribe',subscription({connectionId:last.connections[0]},callback+'/pagination'))).body.result).toMatchObject({id:expect.stringMatching(/^sub_/)});
},20000);

it('converges concurrent first registrations with equivalent original arguments to a single D1 subscription', async () => {
  const url = callback+'/concurrent-create';
  const args = {connectionId:account.connections[0],conversationIds:['15550000002','15550000001']};
  const reversed = {conversationIds:['15550000001@s.whatsapp.net','15550000002'],connectionId:account.connections[0]};
  const results = await Promise.all([args,reversed,args,reversed].map(arguments_=>fixture.rpc(account.accessToken,'events/subscribe',subscription(arguments_,url))));
  expect(results.every(r=>r.body.result?.id === results[0].body.result?.id && !!r.body.result)).toBe(true);
  expect((await fixture.db.prepare('SELECT COUNT(*) AS count FROM event_subscriptions WHERE callback_url = ?').bind(url).first())?.count).toBe(1);
});

it.each([['blocked','destination_blocked'],['timeout','timeout']] as const)('returns a safe callback reason for %s sender responses', async (failure, reason) => {
  mode = failure;
  const result = await fixture.rpc(account.accessToken,'events/subscribe',subscription({},callback+'/'+failure));
  mode = 'valid';
  expect(result.body.error).toMatchObject({code:-32015,data:{reason}});
});

it('cleans expired secrets immediately and metadata only after their bounded retention', async () => {
  const input = subscription({},callback+'/cleanup');
  const registered = await fixture.rpc(account.accessToken,'events/subscribe',input);
  await fixture.rpc(account.accessToken,'events/unsubscribe',{name:input.name,arguments:input.arguments,delivery:{mode:'webhook',url:input.delivery.url}});
  const ended = await fixture.db.prepare('SELECT expires_at FROM event_subscriptions WHERE id = ?').bind(registered.body.result.id).first();
  const now = Number(ended?.expires_at);
  expect((await fixture.scheduled(now+86400000-1)).outcome).toBe('ok');
  expect(await fixture.db.prepare('SELECT encrypted_secret FROM event_subscriptions WHERE id = ?').bind(registered.body.result.id).first()).toMatchObject({encrypted_secret:null});
  expect(await fixture.db.prepare('SELECT encrypted_secret FROM event_subscriptions WHERE callback_url = ?').bind(callback+'/ttl-10000').first()).toMatchObject({encrypted_secret:null});
  expect((await fixture.scheduled(now+86400000)).outcome).toBe('ok');
  expect(await fixture.db.prepare('SELECT id FROM event_subscriptions WHERE id = ?').bind(registered.body.result.id).first()).toBeNull();
  const control = await fixture.db.prepare('SELECT user_id,grant_id,expires_at FROM event_grant_revocations LIMIT 1').first();
  expect(control).not.toBeNull();
  expect((await fixture.scheduled(Number(control?.expires_at))).outcome).toBe('ok');
  expect(await fixture.db.prepare('SELECT grant_id FROM event_grant_revocations WHERE grant_id = ?').bind(control?.grant_id).first()).toBeNull();
});

it('renews and stops migrated legacy subscriptions without creating or reactivating them', async () => {
  const received: { name: string; data: { messageId: string } }[] = [];
  const legacy = await eventRuntime(async request => {
    const {body} = await request.json() as {body:string};
    const event = JSON.parse(body);
    if (event.type !== 'verification') received.push(event);
    return Response.json({status:200,body:JSON.stringify({challenge:event.challenge})});
  },'0018_managed_webhook_filters.sql');
  try {
    const owner = await legacy.issue();
    const otherGrant = await legacy.issue({clientId:owner.clientId});
    const otherUser = await legacy.issue({email:'legacy-other@example.test'});
    const connectionId = owner.connections[0];
    const now = Date.now(), expiresAt = now + 60_000;
    const wholeUrl = callback+'/legacy-whole', scopedUrl = callback+'/legacy-scoped';
    const wholeId = await seedLegacyMcpEventSubscription(legacy,owner,{url:wholeUrl,secret,expiresAt});
    const scopedId = await seedLegacyMcpEventSubscription(legacy,owner,{connectionId,conversationId:'legacy-chat',url:scopedUrl,secret,expiresAt});
    const expiringUrl = callback+'/legacy-expired';
    await seedLegacyMcpEventSubscription(legacy,owner,{url:expiringUrl,secret,expiresAt:now});
    const hook = await legacy.webhook(connectionId);
    const observe = async (id: string, at: number) => legacy.fetch(hook.path,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
        jsonapi:{version:'1.1'},meta:{event:'Message',instanceId:hook.instanceId},
        data:{type:'message',id,attributes:{at,encodingFormat:'text/plain',body:{text:'Synthetic message'}},
          relationships:{author:{data:{type:'chat',id:'15550000001'}}},meta:{chat:'15550000001',fromMe:false}},
      }),
    });
    expect((await observe('queued-before-migration',now)).status).toBe(202);
    const jobs = legacy.published.splice(0);
    expect(jobs).toEqual([expect.any(String)]);
    await legacy.migrate('0018_managed_webhook_filters.sql','0019_message_activity.sql');

    const input = (url: string, arguments_: Record<string, unknown> = {}) => ({
      name:'message.received',arguments:arguments_,delivery:{mode:'webhook',url,secret},ttlMs:120_000,
    });
    const whole = input(wholeUrl);
    const scoped = input(scopedUrl,{connectionId,conversationId:' legacy-chat '});
    const stop = (token: string, params: ReturnType<typeof input>) => legacy.rpc(token,'events/unsubscribe',{
      name:params.name,arguments:params.arguments,delivery:{mode:'webhook',url:params.delivery.url},
    });
    for (const grant of [otherGrant,otherUser]) {
      expect((await legacy.rpc(grant.accessToken,'events/subscribe',whole)).body.error).toMatchObject({code:-32602});
      expect((await stop(grant.accessToken,whole)).body.result).toMatchObject({resultType:'complete'});
    }

    for (const [params,id] of [[whole,wholeId],[scoped,scopedId]] as const) {
      const renewal = await legacy.rpc(owner.accessToken,'events/subscribe',params);
      expect(renewal.body.result).toMatchObject({id});
      expect(Date.parse(renewal.body.result.refreshBefore)).toBeGreaterThan(expiresAt);
    }
    const before = Date.now();
    const requestedUnlimited = await legacy.rpc(owner.accessToken,'events/subscribe',{...whole,ttlMs:null});
    expect(requestedUnlimited.body.result).toMatchObject({id:wholeId});
    expect(Date.parse(requestedUnlimited.body.result.refreshBefore)).toBeGreaterThanOrEqual(before+7*86400000);
    expect(Date.parse(requestedUnlimited.body.result.refreshBefore)).toBeLessThanOrEqual(Date.now()+7*86400000);
    await legacy.queue(jobs);
    const timestamp = new Date(now).toISOString();
    expect(received).toEqual([{
      eventId:expect.stringMatching(/^evt_/),name:'message.received',timestamp,cursor:null,
      data:{connectionId,conversationId:'15550000001',messageId:'queued-before-migration',author:'15550000001',
        timestamp,type:'text/plain',preview:'Synthetic message',previewTruncated:false},
    }]);
    for (const params of [whole,scoped]) {
      expect((await stop(owner.accessToken,params)).body.result).toMatchObject({resultType:'complete'});
      expect((await stop(owner.accessToken,params)).body.result).toMatchObject({resultType:'complete'});
    }
    for (const params of [whole,scoped,input(expiringUrl),input(callback+'/legacy-new')]) {
      expect((await legacy.rpc(owner.accessToken,'events/subscribe',params)).body.error).toMatchObject({code:-32602});
    }
    expect((await observe('after-cancellation',Date.now())).status).toBe(202);
    expect(legacy.published).toEqual([]);
  } finally {
    await legacy.runtime.dispose();
  }
});

it('cannot renew a migrated legacy subscription that expires during callback verification', async () => {
  let startVerification!: () => void, finishVerification: (() => void) | undefined;
  const started = new Promise<void>(resolve => { startVerification = resolve; });
  const legacy = await eventRuntime(async request => {
    const {body} = await request.json() as {body:string};
    await new Promise<void>(resolve => {
      finishVerification = resolve;
      startVerification();
    });
    return Response.json({status:200,body:JSON.stringify({challenge:JSON.parse(body).challenge})});
  },'0018_managed_webhook_filters.sql');
  try {
    const owner = await legacy.issue();
    const now = Date.now(), expiresAt = now + 60_000;
    const url = callback+'/legacy-expiration-race';
    await seedLegacyMcpEventSubscription(legacy,owner,{url,secret,expiresAt,activatedAt:now-600_000});
    await legacy.migrate('0018_managed_webhook_filters.sql','0019_message_activity.sql');
    await legacy.clock(now);
    const input = {name:'message.received',delivery:{mode:'webhook',url,secret}};
    const pending = legacy.rpc(owner.accessToken,'events/subscribe',input);
    await started;
    await legacy.clock(expiresAt);
    finishVerification?.();
    expect((await pending).body.error).toMatchObject({code:-32015,data:{reason:'superseded'}});
    expect((await legacy.rpc(owner.accessToken,'events/subscribe',input)).body.error).toMatchObject({code:-32602});
  } finally {
    finishVerification?.();
    await legacy.runtime.dispose();
  }
});

it('rejects a legacy renewal when D1 has passed expiry and the Worker clock has not', async () => {
  const legacy = await eventRuntime(async request => {
    const {body} = await request.json() as {body:string};
    return Response.json({status:200,body:JSON.stringify({challenge:JSON.parse(body).challenge})});
  },'0018_managed_webhook_filters.sql');
  try {
    const owner = await legacy.issue();
    const now = Date.now();
    const url = callback+'/legacy-expired-at-write';
    await seedLegacyMcpEventSubscription(legacy,owner,{url,secret,expiresAt:now-1000,activatedAt:now-5000});
    await legacy.migrate('0018_managed_webhook_filters.sql','0019_message_activity.sql');
    await legacy.clock(now-2000);
    const input = {name:'message.received',delivery:{mode:'webhook',url,secret}};
    expect((await legacy.rpc(owner.accessToken,'events/subscribe',input)).body.error)
      .toMatchObject({code:-32015,data:{reason:'superseded'}});
  } finally {
    await legacy.runtime.dispose();
  }
});

it('redacts actual D1 failures at the authenticated events boundary', async () => {
  await fixture.db.prepare('DROP TABLE event_grant_revocations').run();
  const result = await fixture.rpc(account.accessToken,'events/list');
  expect(result.body.error).toMatchObject({code:-32603,message:'WaPilot could not complete the event request.'});
  expect(JSON.stringify(result.body)).not.toMatch(/D1_ERROR|SQLITE|no such table|event_grant_revocations/);
});
