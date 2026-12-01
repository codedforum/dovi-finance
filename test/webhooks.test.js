'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const webhooks = require('../server/webhooks');

function publicLookup() {
  return async () => ({ address: '93.184.216.34', family: 4 });
}

test('webhooks: signature generation and replay-proof verification', () => {
  const secret = webhooks.generateSecret();
  assert.ok(secret.startsWith('whsec_'));

  const payload = JSON.stringify({ event: 'charge.completed', amount: '500' });
  const now = Math.floor(Date.now() / 1000);
  const sig = webhooks.generateSignature(secret, payload, now);

  assert.ok(sig.startsWith('t=' + now + ',v1='));

  // Valid verification
  const valid = webhooks.verifySignature(secret, sig, payload);
  assert.equal(valid, true);

  // Tampered payload fails
  const tamperedPayload = JSON.stringify({ event: 'charge.completed', amount: '5000' });
  assert.equal(webhooks.verifySignature(secret, sig, tamperedPayload), false);

  // Tampered secret fails
  assert.equal(webhooks.verifySignature('whsec_wrongsecret1234567890', sig, payload), false);

  // Expired timestamp (> 300s old) fails replay attack
  const oldSig = webhooks.generateSignature(secret, payload, now - 305);
  assert.equal(webhooks.verifySignature(secret, oldSig, payload, 300), false);
});

test('webhooks: endpoint lifecycle and dispatching', async () => {
  const ctx = makeCtx();
  ctx.lookup = publicLookup();
  const u = user(ctx, 'whuser');

  // Register endpoint
  const ep = webhooks.registerEndpoint(ctx, {
    userId: u.id,
    url: 'https://example.com/dovi-webhook',
    events: ['charge.completed', 'invoice.paid']
  });

  assert.ok(ep.id);
  assert.ok(ep.secret.startsWith('whsec_'));
  assert.equal(ep.url, 'https://example.com/dovi-webhook');

  // List endpoints
  const list = webhooks.listEndpoints(ctx, u.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, ep.id);

  // Mock fetch for dispatch
  let dispatchedHeaders = null;
  let dispatchedBody = null;
  ctx.fetch = async (url, opts) => {
    dispatchedHeaders = opts.headers;
    dispatchedBody = opts.body;
    assert.equal(opts.redirect, 'error');
    return { status: 200 };
  };

  const results = await webhooks.dispatchWebhook(ctx, {
    userId: u.id,
    eventType: 'charge.completed',
    data: { orderId: 'ord_123', usdcMicro: '1000000' }
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'delivered');
  assert.equal(results[0].statusCode, 200);

  assert.ok(dispatchedHeaders['X-Dovi-Signature']);
  assert.equal(dispatchedHeaders['User-Agent'], 'DOVI-Webhook-Dispatcher/2.0');
  const nowSec = Math.floor(ctx.now() / 1000);
  assert.equal(webhooks.verifySignature(ep.secret, dispatchedHeaders['X-Dovi-Signature'], dispatchedBody, 300, nowSec), true);

  // Check delivery logged in DB
  const delivery = ctx.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(results[0].deliveryId);
  assert.ok(delivery);
  assert.equal(delivery.status, 'delivered');
  assert.equal(delivery.event_type, 'charge.completed');

  // Non-matching event is skipped
  const skippedResults = await webhooks.dispatchWebhook(ctx, {
    userId: u.id,
    eventType: 'unsubscribed.user',
    data: {}
  });
  assert.equal(skippedResults.length, 0);

  // Delete endpoint
  const del = webhooks.deleteEndpoint(ctx, { userId: u.id, id: ep.id });
  assert.equal(del.deleted, true);
  assert.equal(webhooks.listEndpoints(ctx, u.id).length, 0);
});

test('webhooks: a failed delivery is queued with backoff and the worker settles it later', async () => {
  const ctx = makeCtx();
  ctx.lookup = publicLookup();
  const u = user(ctx, 'whoutbox');
  const ep = webhooks.registerEndpoint(ctx, { userId: u.id, url: 'https://example.com/hook', events: ['*'] });

  let calls = 0;
  ctx.fetch = async () => { calls++; return { status: calls === 1 ? 503 : 200 }; };

  const first = await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: { code: 'abc' } });
  assert.equal(first[0].status, 'failed');
  assert.equal(first[0].statusCode, 503);
  const queued = ctx.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(first[0].deliveryId);
  assert.equal(queued.status, 'failed');
  assert.ok(queued.next_attempt_at > ctx.now(), 'the retry is scheduled in the future');

  assert.deepEqual(await webhooks.tick(ctx), [], 'nothing is due yet');
  ctx.clock.t = queued.next_attempt_at + 1;
  const settled = await webhooks.tick(ctx);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].status, 'delivered');
  assert.equal(webhooks.deliveries(ctx, u.id)[0].status, 'delivered');
  const retried = ctx.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(first[0].deliveryId);
  const retrySec = Math.floor(ctx.now() / 1000);
  assert.equal(webhooks.verifySignature(ep.secret, retried.signature, retried.payload_json, 300, retrySec), true, 'the retry was signed with a fresh timestamp');
  assert.notEqual(retried.signature, queued.signature);

  const detail = webhooks.deliveryDetail(ctx, u.id, first[0].deliveryId);
  assert.equal(detail.attempts.length, 2);
  assert.equal(detail.attempts[0].statusCode, 503);
  assert.equal(detail.attempts[1].statusCode, 200);

  const rotated = webhooks.rotateSecret(ctx, { userId: u.id, id: ep.id });
  assert.notEqual(rotated.secret, ep.secret);
  assert.ok(rotated.secret.startsWith('whsec_'));
});

test('webhooks: a ping is its own event, a replay resends, and too many failures switch the endpoint off', async () => {
  const ctx = makeCtx();
  ctx.lookup = publicLookup();
  const u = user(ctx, 'whping');
  const ep = webhooks.registerEndpoint(ctx, { userId: u.id, url: 'https://example.com/ping', events: ['invoice.paid'] });
  ctx.fetch = async () => ({ status: 200 });

  const ping = await webhooks.testPing(ctx, { userId: u.id, endpointId: ep.id });
  assert.equal(ping.status, 'delivered');
  assert.equal(webhooks.deliveries(ctx, u.id)[0].event, 'endpoint.test');

  const sent = await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: { code: 'z' } });
  const replay = await webhooks.replay(ctx, { userId: u.id, deliveryId: sent[0].deliveryId });
  assert.equal(replay.status, 'delivered');

  ctx.fetch = async () => ({ status: 500 });
  for (let round = 0; round < 2; round++) {
    await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: { round } });
    for (let i = 0; i < 6; i++) {
      ctx.clock.t += 10 * 3600 * 1000;
      ctx.db.prepare('UPDATE webhook_deliveries SET next_attempt_at = ?').run(ctx.clock.t);
      await webhooks.tick(ctx);
    }
  }
  const row = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ?').get(ep.id);
  assert.ok(row.consecutive_failures >= 10);
  assert.ok(row.disabled_at, 'the endpoint is switched off after repeated failures');
  assert.equal(webhooks.listEndpoints(ctx, u.id)[0].active, false);

  const back = webhooks.setEndpointActive(ctx, { userId: u.id, id: ep.id, active: true });
  assert.equal(back.active, true);
  assert.equal(back.consecutiveFailures, 0);
});

test('webhooks: an event is matched by name, by wildcard and by family', async () => {
  const ctx = makeCtx();
  ctx.lookup = publicLookup();
  const u = user(ctx, 'whmatch');
  const ep = webhooks.registerEndpoint(ctx, { userId: u.id, url: 'https://example.com/m', events: ['invoice.*'] });
  const seen = [];
  ctx.fetch = async (url, opts) => { seen.push(JSON.parse(opts.body).event); return { status: 200 }; };

  await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: {} });
  await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'payout.paid', data: {} });
  await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.cancelled', data: {} });
  assert.deepEqual(seen, ['invoice.paid', 'invoice.cancelled']);

  await webhooks.deleteEndpoint(ctx, { userId: u.id, id: ep.id });
  assert.equal((await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: {} })).length, 0);
});

test('webhooks: private, local and non-https URLs are rejected, and delivery re-checks the host', async () => {
  const ctx = makeCtx();
  ctx.lookup = publicLookup();
  const u = user(ctx, 'whssrf');
  const bad = [
    'http://example.com/hook',
    'https://127.0.0.1/hook',
    'https://localhost/hook',
    'https://169.254.169.254/latest',
    'https://evil.example@127.0.0.1/hook',
    'https://192.168.0.10/hook',
    'https://example.local/hook',
  ];
  for (const url of bad) {
    assert.throws(() => webhooks.registerEndpoint(ctx, { userId: u.id, url }), (e) => e.code === 'invalid_url', url);
  }
  const ep = webhooks.registerEndpoint(ctx, { userId: u.id, url: 'https://example.com/ok' });
  assert.equal(ep.url, 'https://example.com/ok');

  ctx.lookup = async () => ({ address: '127.0.0.1', family: 4 });
  ctx.fetch = async () => { throw new Error('should not fetch a private address'); };
  const results = await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: {} });
  assert.equal(results[0].status, 'failed');
  assert.match(String(results[0].error || ''), /private|reserved|not allowed|could not/i);
});
