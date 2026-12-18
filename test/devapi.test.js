'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { makeCtx, user, ADDR } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const { setAddress } = require('../server/identity');
const devkeys = require('../server/devkeys');
const rates = require('../server/rates');
const ledger = require('../server/ledger');

function sessionCtx() {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', DOVI_NAIRA: '1', DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.hub = makeHub({ heartbeatMs: 1e9 });
  ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now);
  const secret = 'dev-secret';
  ctx.sessions = {
    mint: (id, jti) => { const p = Buffer.from(JSON.stringify({ id, jti: jti || null, iat: Date.now() })).toString('base64url'); return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex'); },
    read: (t) => { const i = String(t).lastIndexOf('.'); const p = t.slice(0, i); if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null; try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return { identity: j.id, jti: j.jti, iatMs: j.iat }; } catch { return null; } },
    verify: (t) => { const r = ctx.sessions.read(t); return r ? r.identity : null; },
  };
  ctx.executor = { async address() { return '0x00000000000000000000000000000000000e0ec1'; }, async sendUsdc() { return { txHash: '0x' + '11'.repeat(32) }; } };
  return ctx;
}

async function withServer(ctx, fn) {
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try { return await fn(base); } finally { ctx.hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); }
}

test('developer keys: the secret is shown once and only its digest is stored', () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:9400', [['x', '9400', '@dev']]);
  const made = devkeys.create(ctx, { userId: u.id, name: 'Server key', scopes: ['read', 'invoices'] });
  assert.ok(made.key.startsWith('dovi_sk_test_'));
  assert.ok(made.prefix.includes('...'));
  const row = ctx.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(made.id);
  assert.equal(row.hash, devkeys.digest(made.key));
  assert.ok(!JSON.stringify(row).includes(made.key), 'the plain secret is nowhere in the row');
  const listed = devkeys.list(ctx, u.id);
  assert.equal(listed[0].scopes.join(','), 'read,invoices');
  assert.ok(!('key' in listed[0]));

  const resolved = devkeys.resolve(ctx, made.key);
  assert.equal(resolved.userId, u.id);
  assert.deepEqual(resolved.scopes, ['read', 'invoices']);
  assert.equal(devkeys.resolve(ctx, made.key + 'x'), null);
  devkeys.revoke(ctx, { userId: u.id, id: made.id });
  assert.equal(devkeys.resolve(ctx, made.key), null);
});

test('developer keys: scope rules answer per endpoint and per verb', () => {
  const key = { scopes: ['read', 'invoices'], mode: 'test' };
  assert.equal(devkeys.scoped(key, '/api/v1/invoices'), true);
  assert.equal(devkeys.scoped(key, '/api/v1/payouts/runs'), false);
  assert.equal(devkeys.scoped(key, '/api/v1/ledger/accounts'), true);
  assert.equal(devkeys.allows(key.scopes, 'GET'), true);
  assert.equal(devkeys.allows(key.scopes, 'POST'), false);
  assert.equal(devkeys.allows(['*'], 'POST'), true);
});

test('locked rates: a quote holds its rate, expires and is single use', async () => {
  const ctx = sessionCtx();
  const u = user(ctx, 'x:9401', [['x', '9401', '@trader']]);
  const q = await rates.create(ctx, { userId: u.id, side: 'sell', amountMicro: 1000000, ttlMinutes: 15 });
  assert.equal(q.rate, 1500);
  assert.equal(q.rateMilli, 1500000);
  assert.ok(q.expiresAt > ctx.now());

  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1610 }, time_last_update_unix: 2 }) });
  ctx.fxCache = null;
  const used = rates.consume(ctx, { userId: u.id, quoteId: q.id, side: 'sell' });
  assert.equal(used.rateMilli, 1500000, 'the locked rate wins over the live one');
  assert.throws(() => rates.consume(ctx, { userId: u.id, quoteId: q.id, side: 'sell' }), { code: 'quote_used' });

  const stale = await rates.create(ctx, { userId: u.id, side: 'buy', ttlMinutes: 1 });
  ctx.clock.t += 61 * 1000;
  assert.throws(() => rates.consume(ctx, { userId: u.id, quoteId: stale.id }), { code: 'quote_expired' });
  const other = user(ctx, 'x:9402', [['x', '9402', '@other']]);
  const mine = await rates.create(ctx, { userId: u.id, side: 'buy' });
  assert.throws(() => rates.consume(ctx, { userId: other.id, quoteId: mine.id }), { code: 'quote_not_yours' });
});

test('api: a developer key reads the books without a browser session or an origin header', async () => {
  const ctx = sessionCtx();
  const u = user(ctx, 'x:9410', [['x', '9410', '@books']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  ledger.bookNairaBuy(ctx, { userId: u.id, ref: 'n1', ngnKobo: 1500000, usdcMicro: 1000000 });
  const made = devkeys.create(ctx, { userId: u.id, name: 'Read key', scopes: ['read'] });

  await withServer(ctx, async (base) => {
    const res = await fetch(base + '/api/v1/ledger/balance-sheet', { headers: { authorization: 'Bearer ' + made.key } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.sheet.balanced, true);
    assert.equal(body.sheet.totals.find((t) => t.currency === 'USD').assets, 1000000);

    const write = await fetch(base + '/api/v1/ledger/pots', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + made.key, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Tax' }),
    });
    assert.equal(write.status, 403, 'a read key cannot write');

    const bad = await fetch(base + '/api/v1/ledger/balance-sheet', { headers: { authorization: 'Bearer dovi_sk_test_nope' } });
    assert.equal(bad.status, 401);

    const log = devkeys.requestLog(ctx, u.id);
    assert.ok(log.some((r) => r.path === '/api/v1/ledger/balance-sheet' && r.status === 200));
    assert.ok(log.some((r) => r.path === '/api/v1/ledger/pots' && r.status === 403));
  });
});

test('api: a frozen account cannot use its key either', async () => {
  const ctx = sessionCtx();
  const u = user(ctx, 'x:9413', [['x', '9413', '@frozen']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  const made = devkeys.create(ctx, { userId: u.id, name: 'Read key', scopes: ['read'] });
  ctx.db.prepare('UPDATE users SET frozen_at = ? WHERE id = ?').run(ctx.now(), u.id);

  await withServer(ctx, async (base) => {
    const res = await fetch(base + '/api/v1/ledger/balance-sheet', { headers: { authorization: 'Bearer ' + made.key } });
    assert.equal(res.status, 423, 'a key is capability for the account, so a freeze covers it');
    assert.equal((await res.json()).error, 'account_frozen');
  });
});

test('api: an invoice scoped key cannot touch payouts, and a write key can run a payout', async () => {
  const ctx = sessionCtx();
  const u = user(ctx, 'x:9411', [['x', '9411', '@biz']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  const invoiceKey = devkeys.create(ctx, { userId: u.id, name: 'Invoices', scopes: ['read', 'invoices'] });
  const payoutKey = devkeys.create(ctx, { userId: u.id, name: 'Payroll', scopes: ['read', 'write', 'payouts'] });

  await withServer(ctx, async (base) => {
    const blocked = await fetch(base + '/api/v1/payouts/runs', { headers: { authorization: 'Bearer ' + invoiceKey.key } });
    assert.equal(blocked.status, 403);
    const allowed = await fetch(base + '/api/v1/payouts/runs', { headers: { authorization: 'Bearer ' + payoutKey.key } });
    assert.equal(allowed.status, 200);
    const created = await fetch(base + '/api/v1/payouts/runs', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + payoutKey.key, 'content-type': 'application/json', 'idempotency-key': 'run-1' },
      body: JSON.stringify({ title: 'Staff', items: [{ bankCode: '058', accountNumber: '0123456789', accountName: 'Ada Obi', amountNgn: '50000' }] }),
    });
    const body = await created.json();
    assert.equal(created.status, 200, JSON.stringify(body));
    assert.equal(body.run.itemCount, 1);
  });
});

test('api: a developer key cannot manage keys or call non-keyAuth routes', async () => {
  const ctx = sessionCtx();
  const u = user(ctx, 'x:9412', [['x', '9412', '@scoped']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  const made = devkeys.create(ctx, { userId: u.id, name: 'Write key', scopes: ['read', 'write'] });

  await withServer(ctx, async (base) => {
    const keys = await fetch(base + '/api/v1/keys', { headers: { authorization: 'Bearer ' + made.key } });
    assert.equal(keys.status, 401, 'key management stays on the session cookie');

    const origin = ctx.cfg.publicUrl;
    const mint = await fetch(base + '/api/v1/keys', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + made.key, 'content-type': 'application/json', origin },
      body: JSON.stringify({ name: 'More power', scopes: ['*'] }),
    });
    assert.equal(mint.status, 401);

    const withdraw = await fetch(base + '/api/withdraw/prepare', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + made.key, 'content-type': 'application/json', origin },
      body: JSON.stringify({ amount: '10', to: ADDR.alice, route: 'address' }),
    });
    assert.equal(withdraw.status, 401);
  });
});
