'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const devkeys = require('../server/devkeys');
const webhooks = require('../server/webhooks');

const DAY = 86400000;

function gate(scopes, method, path) {
  const key = { scopes: scopes.slice() };
  return devkeys.scoped(key, path) && devkeys.allows(key.scopes, method);
}

test('api keys: expiry is stored, listed, and resolve fails closed when it has passed', () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:sec-key');
  const made = devkeys.create(ctx, { userId: u.id, name: 'Short key', scopes: ['read'], days: 10 });
  const row = ctx.db.prepare('SELECT expires_at, requests, last_used_at FROM api_keys WHERE id = ?').get(made.id);
  assert.equal(row.expires_at, made.expiresAt);
  assert.equal(made.expiresAt, ctx.now() + 10 * DAY);
  assert.equal(devkeys.list(ctx, u.id)[0].expiresAt, made.expiresAt);

  ctx.clock.t = made.expiresAt - 1;
  assert.equal(devkeys.resolve(ctx, made.key).userId, u.id);

  ctx.clock.t = made.expiresAt;
  assert.equal(devkeys.resolve(ctx, made.key), null);
  const after = ctx.db.prepare('SELECT requests, last_used_at FROM api_keys WHERE id = ?').get(made.id);
  assert.equal(after.requests, 1, 'the expired attempt does not count as a use');
  assert.ok(after.last_used_at < made.expiresAt);
});

test('api keys: a legacy row with no expires_at dies 365 days after created_at', () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:sec-legacy');
  const live = devkeys.PREFIX + 'test_' + 'ab'.repeat(24);
  const dead = devkeys.PREFIX + 'test_' + 'cd'.repeat(24);
  const insert = ctx.db.prepare(`
    INSERT INTO api_keys (user_id, name, prefix, hash, scopes_json, mode, created_at, expires_at)
    VALUES (?, ?, ?, ?, '["read"]', 'test', ?, NULL)
  `);
  insert.run(u.id, 'Still live', 'dovi_sk_test_ab', devkeys.digest(live), ctx.now() - 10 * DAY);
  insert.run(u.id, 'Already dead', 'dovi_sk_test_cd', devkeys.digest(dead), ctx.now() - 366 * DAY);

  const resolved = devkeys.resolve(ctx, live);
  assert.equal(resolved.userId, u.id);
  assert.equal(devkeys.resolve(ctx, dead), null);
  const listed = devkeys.list(ctx, u.id).find((k) => k.name === 'Still live');
  assert.equal(listed.expiresAt, ctx.now() - 10 * DAY + 365 * DAY);
  const deadRow = ctx.db.prepare('SELECT requests FROM api_keys WHERE name = ?').get('Already dead');
  assert.equal(deadRow.requests, 0);
});

test('api keys: a payouts key cannot read balance or invoices, and read cannot write', () => {
  assert.equal(gate(['payouts'], 'GET', '/api/v1/balance'), false);
  assert.equal(gate(['payouts'], 'GET', '/api/v1/invoices'), false);
  assert.equal(gate(['payouts'], 'POST', '/api/v1/invoices'), false);
  assert.equal(gate(['payouts'], 'GET', '/api/v1/payouts'), true);
  assert.equal(gate(['payouts'], 'POST', '/api/v1/payouts/runs'), true);
  assert.equal(devkeys.allows(['payouts'], 'GET'), false, 'a resource scope is not a global read');

  assert.equal(gate(['invoices'], 'GET', '/api/v1/invoices/abc'), true);
  assert.equal(gate(['invoices'], 'POST', '/api/v1/invoices'), true);
  assert.equal(gate(['invoices'], 'GET', '/api/v1/payouts'), false);
  assert.equal(gate(['webhooks'], 'POST', '/api/v1/webhooks'), true);
  assert.equal(gate(['webhooks'], 'GET', '/api/v1/balance'), false);

  assert.equal(gate(['read'], 'GET', '/api/v1/balance'), true);
  assert.equal(gate(['read'], 'HEAD', '/api/v1/ledger/accounts'), true);
  assert.equal(gate(['read'], 'POST', '/api/v1/balance'), false);
  assert.equal(gate(['read'], 'GET', '/api/v1/payouts'), false);
  assert.equal(gate(['write'], 'POST', '/api/v1/balance'), true);
  assert.equal(gate(['write'], 'GET', '/api/v1/balance'), true);
  assert.equal(gate(['write'], 'POST', '/api/v1/invoices'), false);
  assert.equal(gate(['*'], 'DELETE', '/api/v1/invoices'), true);
  assert.equal(gate(['*'], 'POST', '/not-v1'), true);
  assert.equal(gate(['read'], 'GET', '/admin'), false);
});

test('webhooks: list returns a hint, and delivery still signs with the stored secret', async () => {
  const ctx = makeCtx();
  ctx.lookup = async () => ({ address: '93.184.216.34', family: 4 });
  const u = user(ctx, 'x:sec-wh');
  const ep = webhooks.registerEndpoint(ctx, { userId: u.id, url: 'https://example.com/hook', events: ['*'] });
  assert.ok(ep.secret.startsWith('whsec_'));
  assert.ok(ep.secret.length > 20);

  const list = webhooks.listEndpoints(ctx, u.id);
  assert.equal(list[0].secret, undefined);
  assert.equal(list[0].secretHint, 'whsec_' + ep.secret.slice(-4));
  assert.equal(JSON.stringify(list).includes(ep.secret), false);

  let signed = null;
  ctx.fetch = async (_url, opts) => { signed = opts.headers['X-Dovi-Signature']; return { status: 200 }; };
  const sent = await webhooks.dispatchWebhook(ctx, { userId: u.id, eventType: 'invoice.paid', data: { ok: true } });
  assert.equal(sent[0].status, 'delivered');
  const raw = ctx.db.prepare('SELECT payload_json FROM webhook_deliveries WHERE id = ?').get(sent[0].deliveryId).payload_json;
  const nowSec = Math.floor(ctx.now() / 1000);
  assert.equal(webhooks.verifySignature(ep.secret, signed, raw, 300, nowSec), true);

  const rotated = webhooks.rotateSecret(ctx, { userId: u.id, id: ep.id });
  assert.ok(rotated.secret.startsWith('whsec_'));
  assert.notEqual(rotated.secret, ep.secret);
  const again = webhooks.listEndpoints(ctx, u.id)[0];
  assert.equal(again.secret, undefined);
  assert.equal(again.secretHint, 'whsec_' + rotated.secret.slice(-4));
  assert.equal(JSON.stringify(again).includes(rotated.secret), false);

  const toggled = webhooks.setEndpointActive(ctx, { userId: u.id, id: ep.id, active: true });
  assert.equal(toggled.secret, undefined);
  assert.equal(toggled.secretHint, 'whsec_' + rotated.secret.slice(-4));
  assert.equal(toggled.active, true);
});
