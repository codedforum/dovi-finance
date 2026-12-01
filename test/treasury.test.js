'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { makeCtx, user, ADDR } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const treasury = require('../server/treasury');
const ledger = require('../server/ledger');
const { setAddress } = require('../server/identity');

const EXEC = '0x00000000000000000000000000000000000e0ec1';

function setupWorld({ env = {} } = {}) {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_NAIRA: '1', ...env };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.sent = [];
  ctx.executor = {
    async address() { return EXEC; },
    async sendUsdc(a) {
      ctx.sent.push(a);
      return { txHash: '0x' + String(ctx.sent.length).padStart(64, '0') };
    }
  };
  const u = user(ctx, 'x:3001', [['x', '3001', '@merchant']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u };
}

test('treasury policy: configures threshold and stores Base destination address', async () => {
  const { ctx, u } = setupWorld();

  const initial = treasury.getAutoSweep(ctx, u.id);
  assert.equal(initial.status, 'success');
  assert.equal(initial.data.configured, false);
  assert.equal(initial.data.enabled, false);

  const configured = await treasury.configureAutoSweep(ctx, {
    userId: u.id,
    thresholdAmount: '75000',
    enabled: 1
  });

  assert.equal(configured.status, 'success');
  const d = configured.data;
  assert.equal(d.configured, true);
  assert.equal(d.enabled, true);
  assert.equal(d.thresholdAmountNgn, 75000);
  assert.equal(d.thresholdAmountKobo, 7500000);
  assert.equal(d.destinationAsset, 'USDC');
  assert.equal(d.targetChain, 'Base');
  assert.equal(d.destinationAddress, ADDR.alice);
});

test('treasury execution: a huge trigger amount with no naira balance does not send USDC', async () => {
  const { ctx, u } = setupWorld();
  await treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '50000', enabled: 1 });
  const drain = await treasury.executeSweep(ctx, { userId: u.id, amountKobo: 10n ** 18n });
  assert.equal(drain.status, 'skipped');
  assert.equal(drain.reason, 'insufficient_balance');
  assert.equal(ctx.sent.length, 0);
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 0);
});

test('treasury execution: skips when below threshold and executes when threshold is met', async () => {
  const { ctx, u } = setupWorld();
  await treasury.configureAutoSweep(ctx, {
    userId: u.id,
    thresholdAmount: '50000',
    enabled: 1
  });

  ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'low', ngnKobo: 3000000 });
  const lowRes = await treasury.executeSweep(ctx, { userId: u.id, amountKobo: 3000000n });
  assert.equal(lowRes.status, 'skipped');
  assert.equal(lowRes.reason, 'below_threshold');
  assert.equal(ctx.sent.length, 0);
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 3000000);

  ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'rest', ngnKobo: 2000000 });
  const sweepRes = await treasury.executeSweep(ctx, { userId: u.id, amountKobo: 999999999n });
  assert.equal(sweepRes.status, 'completed');
  assert.ok(sweepRes.txHash.startsWith('0x'));
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].to, ADDR.alice);
  assert.equal(sweepRes.amountKobo, '5000000', 'the live cash_ngn balance is swept, not the caller amount');
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 0);

  const updated = treasury.getAutoSweep(ctx, u.id);
  assert.equal(updated.data.totalSweptKobo, 5000000);
  assert.ok(updated.data.totalUsdcMicro > 0);
  assert.equal(updated.data.history.length, 1);
  assert.equal(updated.data.history[0].tx_hash, sweepRes.txHash);
});

test('treasury execution: a failed USDC send rolls the naira debit back', async () => {
  const { ctx, u } = setupWorld();
  await treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '50000', enabled: 1 });
  ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'held', ngnKobo: 5000000 });
  ctx.executor.sendUsdc = async () => { throw new Error('rpc down'); };
  await assert.rejects(treasury.executeSweep(ctx, { userId: u.id }), (e) => e.code === 'sweep_failed');
  assert.equal(ctx.sent.length, 0);
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 5000000);
});

test('treasury policy: rejects invalid threshold and uninitialized wallet', async () => {
  const { ctx, u } = setupWorld();
  await assert.rejects(
    treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '0' }),
    { code: 'invalid_threshold' }
  );

  const uNoWallet = user(ctx, 'x:3002', [['x', '3002', '@nowallet2']]);
  await assert.rejects(
    treasury.configureAutoSweep(ctx, { userId: uNoWallet.id, thresholdAmount: '50000' }),
    { code: 'no_wallet' }
  );
});

test('treasury routes: enforce authentication and support API triggers', async () => {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', DOVI_NAIRA: '1', DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_NAIRA: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.hub = makeHub({ heartbeatMs: 1e9 });
  ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now);
  const secret = 'test-secret';
  ctx.sessions = {
    mint: (id, jti) => {
      const p = Buffer.from(JSON.stringify({ id, jti: jti || null, iat: Date.now() })).toString('base64url');
      return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex');
    },
    read: (t) => {
      const i = String(t).lastIndexOf('.');
      const p = t.slice(0, i);
      if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null;
      try {
        const j = JSON.parse(Buffer.from(p, 'base64url').toString());
        return { identity: j.id, jti: j.jti, iatMs: j.iat };
      } catch { return null; }
    },
    verify: (t) => {
      const r = ctx.sessions.read(t);
      return r ? r.identity : null;
    }
  };
  ctx.sent = [];
  ctx.executor = {
    async address() { return EXEC; },
    async sendUsdc(a) {
      ctx.sent.push(a);
      return { txHash: '0x' + String(ctx.sent.length).padStart(64, '0') };
    }
  };

  const { handler } = createApp(ctx);
  const server = http.createServer(handler);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const origin = ctx.cfg.publicUrl;

  try {
    const unauthed = await fetch(base + '/api/v1/treasury/auto-sweep', {
      method: 'GET',
      headers: { origin }
    });
    assert.equal(unauthed.status, 401);

    const u = user(ctx, 'x:4001', [['x', '4001', '@apiuser']]);
    setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
    const cookie = 'dovi_sess=' + encodeURIComponent(ctx.sessions.mint('x:4001'));

    const postRes = await fetch(base + '/api/v1/treasury/auto-sweep', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ thresholdAmount: '100000', enabled: 1 })
    });
    assert.equal(postRes.status, 200);
    const postData = await postRes.json();
    assert.equal(postData.data.thresholdAmountNgn, 100000);

    const getRes = await fetch(base + '/api/v1/treasury/auto-sweep', {
      method: 'GET',
      headers: { origin, cookie }
    });
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.data.enabled, true);

    const drainRes = await fetch(base + '/api/v1/treasury/auto-sweep/trigger', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ amountKobo: 999999999999 })
    });
    assert.equal(drainRes.status, 200);
    const drainData = await drainRes.json();
    assert.equal(drainData.status, 'skipped');
    assert.equal(drainData.reason, 'insufficient_balance');
    assert.equal(ctx.sent.length, 0);

    ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'api-sweep', ngnKobo: 12000000 });
    const triggerRes = await fetch(base + '/api/v1/treasury/auto-sweep/trigger', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ amountKobo: 1 })
    });
    assert.equal(triggerRes.status, 200);
    const triggerData = await triggerRes.json();
    assert.equal(triggerData.status, 'completed');
    assert.equal(triggerData.amountKobo, '12000000');
    assert.equal(ctx.sent.length, 1);
  } finally {
    ctx.hub.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('treasury policy: preserves shieldPct 0 and seeds last_rate_milli at configuration time', async () => {
  const { ctx, u } = setupWorld();
  const res = await treasury.configureAutoSweep(ctx, {
    userId: u.id,
    thresholdAmount: '100000',
    enabled: 1,
    auto: true,
    shield: true,
    shieldPct: 0,
  });
  assert.equal(res.data.shield.pct, 0, 'shieldPct=0 must not fall back to 3');
  assert.equal(res.data.shield.lastRateMilli, 1500000, 'initial FX rate is seeded before any sweep runs');
});
