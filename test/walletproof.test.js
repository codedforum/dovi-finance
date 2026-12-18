'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { hashTypedData, getAddress } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { makeCtx, user } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const { setAddress } = require('../server/identity');
const walletproof = require('../server/walletproof');

const acct = privateKeyToAccount('0x' + '11'.repeat(32));

test('a wallet binding is only good for the user and the purpose it names', async () => {
  const ctx = makeCtx();
  const td = walletproof.bindingTypedData({ userId: 7, chainId: ctx.cfg.base.chainId, purpose: 'autopay' });
  const signature = await acct.signTypedData(td);
  assert.equal(await walletproof.verifyBinding(ctx, { address: acct.address, userId: 7, signature, mode: 'eoa' }), true);
  assert.equal(await walletproof.verifyBinding(ctx, { address: acct.address, userId: 8, signature, mode: 'eoa' }), false, 'the user id is signed');
  assert.equal(await walletproof.verifyBinding(ctx, { address: acct.address, userId: 7, purpose: 'withdraw', signature, mode: 'eoa' }), false, 'the purpose is signed');
  assert.equal(await walletproof.verifyBinding(ctx, { address: acct.address, userId: 7, signature: undefined, mode: 'eoa' }), false);
  assert.equal(await walletproof.verifyBinding(ctx, { address: '0x' + '22'.repeat(20), userId: 7, signature, mode: 'eoa' }), false, 'another address does not pass');
});

test('a smart account is checked through ERC-1271 on the replay-safe hash', async () => {
  const ctx = makeCtx();
  const smart = '0x' + '33'.repeat(20);
  const td = walletproof.bindingTypedData({ userId: 9, chainId: ctx.cfg.base.chainId, purpose: 'autopay' });
  const expected = hashTypedData(walletproof.replaySafeFor(td, smart, ctx.cfg.base.chainId));
  const asked = [];
  ctx.chain.isValidSignature = async ({ address, hash, signature }) => { asked.push({ address, hash, signature }); return signature === '0xwrapped' && hash === expected; };
  assert.equal(await walletproof.verifyBinding(ctx, { address: smart, userId: 9, signature: '0xwrapped', mode: 'smart' }), true);
  assert.equal(asked[0].hash, expected);
  assert.equal(getAddress(asked[0].address), getAddress(smart));
  assert.equal(await walletproof.verifyBinding(ctx, { address: smart, userId: 9, signature: '0xnope', mode: 'smart' }), false);
  assert.equal(await walletproof.verifyBinding(ctx, { address: smart, userId: 10, signature: '0xwrapped', mode: 'smart' }), false, 'a binding for another user does not pass');
});

function boot(env = {}) {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_ENV: 'test', ...env };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.hub = makeHub({ heartbeatMs: 1e9 });
  ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now);
  const secret = 'test-secret';
  ctx.sessions = {
    mint: (id) => { const p = Buffer.from(JSON.stringify({ id, iat: Date.now() })).toString('base64url'); return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex'); },
    read: (t) => { const i = String(t).lastIndexOf('.'); const p = t.slice(0, i); if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null; try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return { identity: j.id, jti: j.jti || null, iatMs: j.iat }; } catch { return null; } },
    verify: (t) => { const r = ctx.sessions.read(t); return r ? r.identity : null; },
  };
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = 'http://127.0.0.1:' + server.address().port;
    const call = async (method, p, { body, identity } = {}) => {
      const headers = { origin: ctx.cfg.publicUrl, ...(body ? { 'content-type': 'application/json' } : {}) };
      if (identity) headers.cookie = 'dovi_sess=' + encodeURIComponent(ctx.sessions.mint(identity));
      const r = await fetch(base + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch { /* empty */ }
      return { status: r.status, body: j };
    };
    const close = () => { ctx.hub.close(); server.closeAllConnections(); return new Promise((r) => server.close(r)); };
    resolve({ ctx, call, close });
  }));
}

test('autopay confirm refuses an unsigned wallet proof once the check is switched on, and takes a real one', async () => {
  const w = await boot({ DOVI_WALLET_PROOF: '1' });
  const u = user(w.ctx, 'x:9500', [['x', '9500', '@prover']]);
  setAddress(w.ctx.db, u.id, 'base', acct.address, w.ctx.now());
  w.ctx.chain.onchainSetAutoPay(acct.address, 5000000n, 50000000n);
  const id = 'x:9500';

  const bare = await w.call('POST', '/api/autopay/confirm', { identity: id, body: { perPayment: '5', perDay: '50' } });
  assert.equal(bare.status, 403);
  assert.equal(bare.body.error, 'wallet_proof_required');

  const bind = await w.call('GET', '/api/autopay/binding', { identity: id });
  assert.equal(bind.status, 200);
  assert.equal(getAddress(bind.body.address), getAddress(acct.address));
  const signature = await acct.signTypedData(bind.body.typedData);
  const ok = await w.call('POST', '/api/autopay/confirm', { identity: id, body: { perPayment: '5', perDay: '50', mode: 'eoa', signature } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.enabled, true);

  const other = user(w.ctx, 'x:9501', [['x', '9501', '@other']]);
  setAddress(w.ctx.db, other.id, 'base', acct.address === '0x' + '44'.repeat(20) ? acct.address : '0x' + '44'.repeat(20), w.ctx.now());
  const replay = await w.call('POST', '/api/autopay/confirm', { identity: 'x:9501', body: { perPayment: '5', perDay: '50', mode: 'eoa', signature } });
  assert.equal(replay.status, 403, 'a proof for one account is not a proof for another');
  await w.close();
});

test('the wallet proof check is staged off, so an old client keeps working until it is switched on', async () => {
  const w = await boot();
  const u = user(w.ctx, 'x:9502', [['x', '9502', '@legacy']]);
  setAddress(w.ctx.db, u.id, 'base', acct.address, w.ctx.now());
  w.ctx.chain.onchainSetAutoPay(acct.address, 5000000n, 50000000n);
  const r = await w.call('POST', '/api/autopay/confirm', { identity: 'x:9502', body: { perPayment: '5', perDay: '50' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await w.close();
});
