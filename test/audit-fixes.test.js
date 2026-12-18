'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

const { makeCtx, user, ADDR } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const { setAddress } = require('../server/identity');
const morpho = require('../server/morpho');
const { MORPHO_EVENTS_ABI } = require('../server/chain-client');
const bills = require('../server/bills');
const treasury = require('../server/treasury');
const ledger = require('../server/ledger');
const cards = require('../server/cards');
const policy = require('../server/agent/policy');
const claims = require('../server/claims');
const tokens = require('../server/tokens');
const stocknav = require('../server/stocknav');

const TREASURY = '0x2222222222222222222222222222222222222222';
const STOCK_ADDR = '0x3333333333333333333333333333333333333333';

test('morpho constants and event ABIs stay valid and non-indexed caller matches Morpho Blue', () => {
  assert.ok(Number.isFinite(morpho.SCAN_FIRST_MS) && morpho.SCAN_FIRST_MS > 0);
  assert.ok(Number.isFinite(morpho.SCAN_EVERY_MS) && morpho.SCAN_EVERY_MS >= 60_000);
  const wdCol = MORPHO_EVENTS_ABI.find((x) => x.name === 'WithdrawCollateral');
  const wd = MORPHO_EVENTS_ABI.find((x) => x.name === 'Withdraw');
  assert.ok(wdCol && wd);
  assert.equal(wdCol.inputs.find((i) => i.name === 'caller').indexed, false);
  assert.equal(wd.inputs.find((i) => i.name === 'caller').indexed, false);
});

test('bills confirm rejects missing payer wallet and mismatched sender address', async () => {
  const ctx = makeCtx();
  ctx.cfg.bills = { apiKey: 'k', secretKey: 's', publicKey: 'pk', treasury: TREASURY };
  ctx.fetch = async (url) => (String(url).includes('open.er-api.com')
    ? { ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) }
    : { ok: true, json: async () => ({ code: '000' }) });
  const alice = user(ctx, 'email:bills-no-wal@dovi.test', [['email', 'bills-no-wal@dovi.test', 'bills-no-wal@dovi.test']]);
  const prep = await bills.prepare(ctx, { userId: alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });

  await assert.rejects(
    bills.confirm(ctx, { userId: alice.id, ref: prep.ref, txHash: '0x' + 'aa'.repeat(32) }),
    (e) => e.code === 'no_wallet' && e.status === 409,
  );

  setAddress(ctx.db, alice.id, 'base', ADDR.alice);
  ctx.reader = {
    async getTransfer() {
      return [{ from: ADDR.bob, to: TREASURY, value: BigInt(prep.quote.totalMicro) }];
    },
  };
  await assert.rejects(
    bills.confirm(ctx, { userId: alice.id, ref: prep.ref, txHash: '0x' + 'ab'.repeat(32) }),
    (e) => e.code === 'not_paid',
  );
});

test('treasury executeSweep keeps DB unlocked across async send, reverses non-broadcast failures, and flags broadcast uncertainty', async () => {
  const ctx = makeCtx();
  const u = user(ctx, 'email:tr-audit@dovi.test', [['email', 'tr-audit@dovi.test', 'tr-audit@dovi.test']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice);
  ctx.fx = { available: true, rate: 1500 };
  ctx.fetch = async (url) => (String(url).includes('open.er-api.com')
    ? { ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) }
    : { ok: false, status: 503 });

  await treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '1000', enabled: 1 });
  ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'in1', ngnKobo: 200000 });

  let sawTxDuringSend = false;
  ctx.executor = {
    async sendUsdc() {
      try {
        // Attempting BEGIN IMMEDIATE inside an already-open SQLite transaction fails; outside succeeds.
        ctx.db.exec('BEGIN IMMEDIATE');
        ctx.db.exec('ROLLBACK');
      } catch {
        sawTxDuringSend = true;
      }
      throw new Error('upstream_down');
    },
  };
  await assert.rejects(treasury.executeSweep(ctx, { userId: u.id }), (e) => e.code === 'sweep_failed');
  assert.equal(sawTxDuringSend, false, 'SQLite transaction must not stay open across await sendUsdc');
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 200000, 'non-broadcast failure reverses NGN debit');

  ctx.executor = {
    async sendUsdc() {
      const err = new Error('receipt_timeout');
      err.broadcast = true;
      throw err;
    },
  };
  await assert.rejects(treasury.executeSweep(ctx, { userId: u.id }), (e) => e.name === 'TreasuryError');
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 0, 'broadcast timeout must not refund NGN blindly');
  const hist = treasury.getAutoSweep(ctx, u.id).data.history;
  assert.equal(hist[0].status, 'needs_attention');
});

test('ledger pots keep NGN and USD currencies isolated and cancelPotFund releases draft claims', () => {
  const ctx = makeCtx();
  const u = user(ctx, 'email:pots-iso@dovi.test', [['email', 'pots-iso@dovi.test', 'pots-iso@dovi.test']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice);
  ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'ngn1', ngnKobo: 500000 });
  const usdPot = ledger.createPot(ctx, { userId: u.id, name: 'Dollar Box', currency: 'USD' });
  const ngnPot = ledger.createPot(ctx, { userId: u.id, name: 'Naira Box', currency: 'NGN' });

  ledger.move(ctx, { userId: u.id, fromCode: 'cash_ngn', toCode: 'pot:' + ngnPot.id, amount: 150000, currency: 'NGN' });
  assert.equal(ledger.potView(ctx, u.id, ngnPot.id).balance, 150000);
  assert.equal(ledger.potView(ctx, u.id, usdPot.id).balance, 0);
  assert.throws(
    () => ledger.move(ctx, { userId: u.id, fromCode: 'cash_ngn', toCode: 'pot:' + usdPot.id, amount: 50000, currency: 'NGN' }),
    (e) => e.code === 'pot_currency',
  );

  // Create a draft claim on usdPot, cancel it cleanly, then verify pot can be closed
  const fakeClaimId = '0x' + '44'.repeat(32);
  ctx.db.prepare("INSERT INTO claims (id, sender_user_id, sender_address, recipient_kind, recipient_hash, recipient_provider_id, recipient_label, amount_micro, fee_micro, status, expiry, created_at, updated_at) VALUES (?, ?, ?, 'email', ?, 'a@b.c', 'a@b.c', '1000000', '100000', 'draft', ?, ?, ?)")
    .run(fakeClaimId, u.id, ADDR.alice, '0x' + '12'.repeat(32), Math.floor(ctx.now() / 1000) + 3600, ctx.now(), ctx.now());
  ctx.db.prepare('UPDATE ledger_pots SET claim_id = ? WHERE id = ?').run(fakeClaimId, usdPot.id);

  const cancelled = ledger.cancelPotFund(ctx, { userId: u.id, potId: usdPot.id });
  assert.equal(cancelled.cleared, true);
  assert.equal(cancelled.pot.claimId, null);
  const closed = ledger.closePot(ctx, { userId: u.id, potId: usdPot.id });
  assert.equal(closed.closed, true);
});

test('cards remove marks deleted, excludes from overview, and frees MAX_CARDS slot', async () => {
  let seq = 0;
  const rail = {
    async createCardholder() { return { id: 'ch_1' }; },
    async issueCard({ name }) { seq++; return { id: 'card_' + seq, name, status: 'active' }; },
    async listCards() { return []; },
    async cardFee() { return { feeMinor: 50 }; },
    async freezeCard() { return { status: 'blocked' }; },
    async cardDelete() { return { ok: true }; },
  };
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'email:cards-cap@dovi.test');
  const cardholder = { firstName: 'A', lastName: 'B', email: 'cards-cap@dovi.test' };

  for (let i = 0; i < cards.MAX_CARDS; i++) {
    await cards.create(ctx, u.id, { type: 'virtual', name: 'Card ' + (i + 1), cardholder });
  }
  await assert.rejects(
    cards.create(ctx, u.id, { type: 'virtual', name: 'Card Overflow', cardholder }),
    (e) => e.code === 'too_many',
  );

  await cards.remove(ctx, u.id, 'card_1');
  const ov = await cards.overview(ctx, u.id);
  assert.equal(ov.cards.length, cards.MAX_CARDS - 1);
  assert.ok(!ov.cards.some((c) => c.id === 'card_1'));

  const replacement = await cards.create(ctx, u.id, { type: 'virtual', name: 'Replacement', cardholder });
  assert.equal(replacement.id, 'card_6');
});

test('agent policy rejects self-addressed email request', () => {
  const ctx = makeCtx();
  const u = user(ctx, 'email:self@dovi.test', [['email', 'self@dovi.test', 'self@dovi.test']]);
  const res = policy.evaluate(ctx, u.id, {
    kind: 'request',
    to: { kind: 'email', providerId: 'self@dovi.test', label: 'self@dovi.test' },
    amountMicro: 5000000n,
  });
  assert.equal(res.ok, false);
  assert.ok(res.reasons.includes('self_send'));
});

test('claims short code works across release, prepareClaim, and prepareReclaim', async () => {
  const ctx = makeCtx();
  const sender = user(ctx, 'email:sc-sender@dovi.test', [['email', 'sc-sender@dovi.test', 'sc-sender@dovi.test']]);
  const recipient = user(ctx, 'email:sc-rcpt@dovi.test', [['email', 'sc-rcpt@dovi.test', 'sc-rcpt@dovi.test']]);
  const draft = claims.createDraft(ctx, {
    userId: sender.id,
    senderAddress: ADDR.alice,
    kind: 'email',
    providerId: 'sc-rcpt@dovi.test',
    label: 'sc-rcpt@dovi.test',
    amountMicro: '5000000',
    needsRelease: true,
  });
  const cRow = ctx.db.prepare('SELECT * FROM claims WHERE id = ?').get(draft.claimId);
  ctx.chain.onchainCreate(draft.claimId, {
    sender: ADDR.alice,
    amount: cRow.amount_micro,
    fee: cRow.fee_micro,
    expiry: cRow.expiry,
    recipientHash: cRow.recipient_hash,
  });
  const funded = await claims.confirmFunded(ctx, { claimId: draft.claimId, userId: sender.id, txHash: '0x' + '11'.repeat(32) });
  const shortCode = cRow.short;
  assert.ok(shortCode && shortCode.length === 8);
  assert.ok(funded.link.endsWith('/c/' + shortCode));

  const rel = claims.release(ctx, { claimId: shortCode, userId: sender.id });
  assert.equal(rel.claimId, draft.claimId);
  assert.ok(ctx.db.prepare('SELECT released_at FROM claims WHERE id = ?').get(draft.claimId).released_at > 0);

  const prepClaim = await claims.prepareClaim(ctx, { claimId: shortCode, userId: recipient.id, recipientAddress: ADDR.bob });
  assert.equal(prepClaim.claimId, draft.claimId);

  const prepReclaim = claims.prepareReclaim(ctx, { claimId: shortCode, userId: sender.id });
  assert.equal(prepReclaim.claimId, draft.claimId);
});

async function bootApp() {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', DOVI_ADMINS: 'email:admin@dovi.test' } });
  ctx.env = {
    DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'AAPLc', name: 'Apple', address: STOCK_ADDR, decimals: 8, min: '0.01', cap: '100', global: '1000' }]),
    DOVI_STOCK_RAIL: '1',
  };
  ctx.cfg.tokens = [{ symbol: 'AAPLc', name: 'Apple', address: STOCK_ADDR, decimals: 8, minUnits: 1000000n, perClaimUnits: 10000000000n, test: false }];
  ctx.hub = makeHub({ heartbeatMs: 1e9 });
  ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now);
  const secret = 'test-secret-audit';
  ctx.sessions = {
    mint: (id, jti) => {
      const p = Buffer.from(JSON.stringify({ id, jti: jti || null, iat: Date.now() })).toString('base64url');
      return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex');
    },
    read: (t) => {
      const i = String(t).lastIndexOf('.');
      const p = t.slice(0, i);
      if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null;
      try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return { identity: j.id, jti: j.jti, iatMs: j.iat }; } catch { return null; }
    },
    verify: (t) => { const r = ctx.sessions.read(t); return r ? r.identity : null; },
  };
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (method, path, { body, identity } = {}) => fetch(base + path, {
    method,
    headers: {
      origin: ctx.cfg.publicUrl,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(identity ? { cookie: 'dovi_sess=' + encodeURIComponent(ctx.sessions.mint(identity)) } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const close = () => { ctx.hub.close(); server.closeAllConnections(); return new Promise((r) => server.close(r)); };
  return { ctx, call, close };
}

test('HTTP gasless relay-claim covers USDC and stock claims cleanly while enforcing recipient, address, and hold rules', async (t) => {
  const s = await bootApp();
  t.after(() => s.close());

  const sender = user(s.ctx, 'email:sender@dovi.test', [['email', 'sender@dovi.test', 'sender@dovi.test']]);
  const bob = user(s.ctx, 'email:bob@dovi.test', [['email', 'bob@dovi.test', 'bob@dovi.test']]);
  const eve = user(s.ctx, 'email:eve@dovi.test', [['email', 'eve@dovi.test', 'eve@dovi.test']]);
  setAddress(s.ctx.db, sender.id, 'base', ADDR.alice);
  setAddress(s.ctx.db, bob.id, 'base', ADDR.bob);
  setAddress(s.ctx.db, eve.id, 'base', ADDR.carol);

  s.ctx.executor = {
    async claimFor({ id }) {
      s.ctx.chain.onchainClaim(id);
      return { txHash: '0x' + 'ee'.repeat(32) };
    },
    async claimTokenFor({ id }) {
      s.ctx.chain.onchainTokenClaim(id);
      return { txHash: '0x' + 'ff'.repeat(32) };
    },
  };

  // Self-frozen recipient must still be allowed to claim via gasless relay; admin-held must be refused 423.
  s.ctx.db.prepare('UPDATE users SET frozen_at = ? WHERE id = ?').run(s.ctx.now(), bob.id);

  // 1. USDC claim (using short code)
  const usdcDraft = claims.createDraft(s.ctx, {
    userId: sender.id, senderAddress: ADDR.alice,
    kind: 'email', providerId: 'bob@dovi.test', label: 'bob@dovi.test', amountMicro: '1000000',
  });
  const cRow = s.ctx.db.prepare('SELECT * FROM claims WHERE id = ?').get(usdcDraft.claimId);
  s.ctx.chain.onchainCreate(usdcDraft.claimId, {
    sender: ADDR.alice, amount: cRow.amount_micro, fee: cRow.fee_micro, expiry: cRow.expiry, recipientHash: cRow.recipient_hash,
  });
  await claims.confirmFunded(s.ctx, { claimId: usdcDraft.claimId, userId: sender.id, txHash: '0x' + '11'.repeat(32) });
  const usdcShort = cRow.short;

  // Wrong recipient 403
  assert.equal((await s.call('POST', '/api/claims/' + usdcShort + '/relay-claim', { identity: 'email:eve@dovi.test', body: { address: ADDR.carol } })).status, 403);
  // Mismatched address for right recipient 403
  assert.equal((await s.call('POST', '/api/claims/' + usdcShort + '/relay-claim', { identity: 'email:bob@dovi.test', body: { address: ADDR.carol } })).status, 403);

  // Happy path for self-frozen Bob
  const okUsdc = await s.call('POST', '/api/claims/' + usdcShort + '/relay-claim', { identity: 'email:bob@dovi.test', body: { address: ADDR.bob } });
  assert.equal(okUsdc.status, 200);
  const usdcBody = await okUsdc.json();
  assert.equal(usdcBody.status, 'claimed');

  // 2. Stock / token claim: admin hold blocks relay with 423, clearing hold lets relay succeed
  const tokDraft = tokens.createDraft(s.ctx, {
    userId: sender.id, senderAddress: ADDR.alice, symbol: 'AAPLc', amount: '1.5',
    kind: 'email', providerId: 'bob@dovi.test', label: 'bob@dovi.test',
  });
  const tokRow = s.ctx.db.prepare('SELECT * FROM token_claims WHERE id = ?').get(tokDraft.claimId);
  s.ctx.chain.onchainTokenCreate(tokDraft.claimId, {
    sender: ADDR.alice, token: STOCK_ADDR, amount: tokRow.amount_units, expiry: tokRow.expiry, recipientHash: tokRow.recipient_hash,
  });
  await tokens.confirmFunded(s.ctx, { claimId: tokDraft.claimId, userId: sender.id, txHash: '0x' + '22'.repeat(32) });

  s.ctx.db.prepare('UPDATE users SET admin_frozen_at = ? WHERE id = ?').run(s.ctx.now(), bob.id);
  assert.equal((await s.call('POST', '/api/tokens/' + tokDraft.claimId + '/relay-claim', { identity: 'email:bob@dovi.test', body: { address: ADDR.bob } })).status, 423);

  s.ctx.db.prepare('UPDATE users SET admin_frozen_at = NULL WHERE id = ?').run(bob.id);
  const okTok = await s.call('POST', '/api/tokens/' + tokDraft.claimId + '/relay-claim', { identity: 'email:bob@dovi.test', body: { address: ADDR.bob } });
  assert.equal(okTok.status, 200);
  assert.equal((await okTok.json()).status, 'claimed');
});

test('stocknav sparks points match 1D series points and changePct', async () => {
  const ctx = makeCtx({ env: { DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'TESTc', name: 'Test', address: '0x' + '55'.repeat(20), decimals: 8, min: '0.01', cap: '10', global: '100' }]), DOVI_STOCK_RAIL: '1' } });
  ctx.poolPriceFn = async (_tok, now) => ({ at: now, priceUsd: 110, updatedAt: now, stale: false, source: 'pool', pool: '0x' + '55'.repeat(20) });
  ctx.ohlcvFetch = async () => ({
    status: 200,
    json: async () => ({
      data: {
        attributes: {
          ohlcv_list: [
            [Math.floor(Date.now() / 1000) - 7200, 100, 105, 99, 100, 1000],
            [Math.floor(Date.now() / 1000) - 3600, 100, 108, 100, 105, 1000],
          ],
        },
      },
    }),
  });
  const sr = await stocknav.series(ctx, 'TESTc', '1D');
  const sp = await stocknav.sparks(ctx, ['TESTc']);
  const arr = sp.TESTc || sp.TESTC;
  assert.ok(Array.isArray(arr) && arr.length >= 2);
  assert.deepEqual(arr, sr.points.map((x) => x.p));
  const computedPct = Math.round(((arr[arr.length - 1] - arr[0]) / arr[0]) * 10000) / 100;
  assert.equal(computedPct, sr.changePct);
});

test('admin overview includes executor ETH/USDC telemetry and lowGas threshold', async (t) => {
  const s = await bootApp();
  t.after(() => s.close());

  const adminId = 'email:admin@dovi.test';
  user(s.ctx, adminId, [['email', 'admin@dovi.test', 'admin@dovi.test']]);

  // Without executor -> executor is null
  const r0 = await s.call('GET', '/api/admin/overview', { identity: adminId });
  assert.equal(r0.status, 200);
  const j0 = await r0.json();
  assert.equal(j0.executor, null);

  // Low ETH balance (< 0.0002 ETH = 200000000000000 wei) -> lowGas: true
  s.ctx.executor = {
    async address() { return ADDR.alice; },
    async ethBalanceWei() { return 100000000000000n; },
  };
  s.ctx.chain.usdcBalance = async () => 5000000n;
  const r1 = await s.call('GET', '/api/admin/overview', { identity: adminId });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.executor.address, ADDR.alice);
  assert.equal(j1.executor.eth, '0.00010');
  assert.equal(j1.executor.estClaimsLeft, 20);
  assert.equal(j1.executor.usdcMicro, '5000000');
  assert.equal(j1.executor.lowGas, true);

  // Healthy ETH balance (>= 0.0002 ETH) -> lowGas: false
  s.ctx.executor.ethBalanceWei = async () => 1590000000000000n;
  const r2 = await s.call('GET', '/api/admin/overview', { identity: adminId });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.executor.eth, '0.00159');
  assert.equal(j2.executor.lowGas, false);
});
