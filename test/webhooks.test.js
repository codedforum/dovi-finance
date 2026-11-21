'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const webhooks = require('../server/webhooks');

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
