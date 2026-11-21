'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { makeCtx, user, ADDR } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const dynamicAccounts = require('../server/dynamic-accounts');
const naira = require('../server/naira');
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
  const u = user(ctx, 'x:1001', [['x', '1001', '@trader']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u };
}

test('dynamic session: generates a 30-minute virtual account session with structured bankDetails', async () => {
  const { ctx, u } = setupWorld();
  const session = await dynamicAccounts.createDynamicSession(ctx, {
    userId: u.id,
    amount: '15000',
    currency: 'NGN',
    expiresInMinutes: 30,
    metadata: { topupId: 'top_001' }
  });

  assert.equal(session.status, 'success');
  const d = session.data;
  assert.ok(d.sessionId.startsWith('n_'));
  assert.equal(d.currency, 'NGN');
  assert.equal(d.amountKobo, '1500000');
  assert.equal(d.status, 'awaiting_payment');
  assert.ok(d.expiresInSeconds > 1700 && d.expiresInSeconds <= 1800);
  assert.ok(d.bankDetails.accountNumber.length >= 9);
  assert.ok(d.bankDetails.bankName.length > 0);
  assert.equal(d.destinationAsset, 'USDC');
  assert.equal(d.targetChain, 'Base');
  assert.equal(d.destinationAddress, ADDR.alice);
  assert.equal(d.metadata.topupId, 'top_001');

  const fetched = await dynamicAccounts.getDynamicSession(ctx, { userId: u.id, sessionId: d.sessionId });
  assert.equal(fetched.status, 'success');
  assert.equal(fetched.data.sessionId, d.sessionId);
  assert.equal(fetched.data.status, 'awaiting_payment');
  assert.equal(fetched.data.bankDetails.accountNumber, d.bankDetails.accountNumber);
});

test('dynamic session: rejects unsupported currency and missing wallet', async () => {
  const { ctx, u } = setupWorld();
  await assert.rejects(
    dynamicAccounts.createDynamicSession(ctx, { userId: u.id, amount: '5000', currency: 'USD' }),
    { code: 'unsupported_currency' }
  );

  const uNoWallet = user(ctx, 'x:1002', [['x', '1002', '@nowallet']]);
  await assert.rejects(
    dynamicAccounts.createDynamicSession(ctx, { userId: uNoWallet.id, amount: '5000', currency: 'NGN' }),
    { code: 'no_wallet' }
  );
});

test('dynamic session: simulation deposits credit Base USDC to the user wallet', async () => {
  const { ctx, u } = setupWorld();
  const session = await dynamicAccounts.createDynamicSession(ctx, {
    userId: u.id,
    amount: '15000',
    currency: 'NGN'
  });

  const res = await dynamicAccounts.simulateDeposit(ctx, { userId: u.id, sessionId: session.data.sessionId });
  assert.equal(res.status, 'success');
  assert.equal(res.data.status, 'completed');
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].to, ADDR.alice);
});

test('dynamic session routes: require authentication and expose standard endpoints over HTTP', async () => {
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
    const unauthed = await fetch(base + '/api/v1/accounts/dynamic-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ amount: '5000' })
    });
    assert.equal(unauthed.status, 401);

    const u = user(ctx, 'x:2001', [['x', '2001', '@authuser']]);
    setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
    const cookie = 'dovi_sess=' + encodeURIComponent(ctx.sessions.mint('x:2001'));

    const createRes = await fetch(base + '/api/v1/accounts/dynamic-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ amount: '5000', currency: 'NGN', metadata: { source: 'test' } })
    });
    assert.equal(createRes.status, 200);
    const createData = await createRes.json();
    assert.equal(createData.status, 'success');
    const sid = createData.data.sessionId;

    const getRes = await fetch(base + '/api/v1/accounts/dynamic-session/' + sid, {
      method: 'GET',
      headers: { origin, cookie }
    });
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.data.sessionId, sid);
    assert.equal(getData.data.status, 'awaiting_payment');

    const simRes = await fetch(base + '/api/v1/accounts/dynamic-session/' + sid + '/simulate-deposit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({})
    });
    assert.equal(simRes.status, 200);
    const simData = await simRes.json();
    assert.equal(simData.data.status, 'completed');
  } finally {
    ctx.hub.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
