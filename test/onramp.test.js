'use strict';
// Naira in, USDC out. The Switch client is faked here; the order logic is what is under test.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const onramp = require('../server/onramp');

const WALLET = '0x1111111111111111111111111111111111111111';

// A rate source for rails that do not quote one themselves.
const fxFetch = (rate = 1500) => async (url) => (String(url).includes('okx')
  ? { ok: true, text: async () => JSON.stringify({ data: { sell: [{ price: String(rate) }, { price: String(rate + 1) }, { price: String(rate + 2) }] } }) }
  : { ok: false, status: 500, text: async () => 'x' });


function world(opts = {}) {
  const ctx = makeCtx();
  const alice = user(ctx, 'email:alice@mail.com', [['email', 'alice@mail.com', 'alice@mail.com']]);
  const calls = [];
  ctx.switchRail = {
    async rate({ direction }) { calls.push(['rate', direction]); return opts.rate || { direction, rate: 1500 }; },
    async initCharge(a) {
      calls.push(['initCharge', a]);
      if (opts.init) return opts.init(a);
      return { rate: 1500, reference: a.reference, account: { bankName: 'Providus', bankCode: '101', accountNumber: '0123456789', accountName: 'DOVI / ALICE', expiresAt: Date.now() + 600000 } };
    },
    async getCharge() { return opts.charge || { status: 'pending', raw: 'AWAITING_DEPOSIT', deposit: null }; },
  };
  onramp.resetCache();
  return { ctx, alice, calls };
}

test('off until the rail exists, and the minimum comes from the live rate', async () => {
  const off = makeCtx();
  assert.equal(onramp.configured(off), false);
  await assert.rejects(onramp.terms(off), (e) => e.code === 'onramp_off');

  const w = world();
  const t = await onramp.terms(w.ctx);
  // 1500 * 1.01 = 1515 naira, rounded up to the next 100 = 1600 naira.
  assert.equal(t.rate, 1500);
  assert.equal(t.minimumKobo, '160000');
  await assert.rejects(onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 1000, walletAddress: WALLET }), (e) => e.code === 'below_minimum');
});

test('the rate is cached for 30 seconds so a screen refresh does not hit the partner', async () => {
  const w = world();
  await onramp.terms(w.ctx);
  await onramp.terms(w.ctx);
  assert.equal(w.calls.filter((c) => c[0] === 'rate').length, 1);
});

test('opening an order pays the payer directly and stores the account', async () => {
  const w = world();
  const out = await onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: WALLET });
  assert.match(out.reference, /^onr_[0-9a-f]{12}$/);
  assert.equal(out.bank.accountNumber, '0123456789');
  assert.equal(out.status, 'awaiting_deposit');
  // The person's own address went to the partner, which is what keeps it non-custodial.
  const init = w.calls.find((c) => c[0] === 'initCharge')[1];
  assert.equal(init.walletAddress, WALLET);
  assert.equal(init.amountKobo, 200000);
  const row = w.ctx.db.prepare('SELECT * FROM onramp_orders WHERE id = ?').get(out.reference);
  assert.equal(row.amount_kobo, '200000');
  assert.equal(row.user_id, w.alice.id);
});

test('a partner that names no account creates nothing', async () => {
  const w = world({ init: () => ({ rate: 1500, reference: 'x', account: {} }) });
  await assert.rejects(onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: WALLET }), (e) => e.code === 'onramp_no_account');
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) n FROM onramp_orders').get().n, 0);
});

test('status: settled completes once and records the top up, an unknown word does not advance', async () => {
  let w = world();
  const out = await onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: WALLET });

  const unknown = world();
  unknown.ctx.db = w.ctx.db;
  unknown.ctx.switchRail.getCharge = async () => ({ status: 'pending', raw: 'SOMETHING_NEW', deposit: null });
  const held = await onramp.refresh(unknown.ctx, { userId: w.alice.id, reference: out.reference });
  assert.equal(held.status, 'awaiting_deposit');

  const done = world();
  done.ctx.db = w.ctx.db;
  done.ctx.switchRail.getCharge = async () => ({ status: 'success', raw: 'COMPLETED', deposit: null });
  const first = await onramp.refresh(done.ctx, { userId: w.alice.id, reference: out.reference });
  assert.equal(first.status, 'completed');
  const again = await onramp.refresh(done.ctx, { userId: w.alice.id, reference: out.reference });
  assert.equal(again.status, 'completed');
  const tops = w.ctx.db.prepare("SELECT COUNT(*) n FROM activity WHERE user_id = ? AND kind = 'topup'").get(w.alice.id).n;
  assert.equal(tops, 1, 'a completed deposit is recorded exactly once');
});

test('expired is recognised, and another user cannot read the order', async () => {
  const w = world({ charge: { status: 'pending', raw: 'EXPIRED_NO_DEPOSIT', deposit: null } });
  const out = await onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: WALLET });
  const v = await onramp.refresh(w.ctx, { userId: w.alice.id, reference: out.reference });
  assert.equal(v.status, 'expired');
  const bob = user(w.ctx, 'x:7', [['x', '7', '@bob']]);
  await assert.rejects(onramp.refresh(w.ctx, { userId: bob.id, reference: out.reference }), (e) => e.code === 'not_found');
});

test('a bad wallet is refused before the partner is called', async () => {
  const w = world();
  await assert.rejects(onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: 'nope' }), (e) => e.code === 'bad_wallet');
  assert.equal(w.calls.filter((c) => c[0] === 'initCharge').length, 0);
});

test('any rail that can open an account will serve, in order, and the order records which one', async () => {
  const w = world();
  // A second rail, present but not preferred. The account opened by the first rail must not be
  // read by the second later, because only the rail holding it can say what happened.
  const calls = [];
  w.ctx.brails = {
    async initCharge(a) { calls.push(['brails-init', a]); return { account: { bankName: 'Safe Haven', accountNumber: '999', accountName: 'DOVI' } }; },
    async getCharge() { calls.push(['brails-get']); return { status: 'success', raw: 'COMPLETED' }; },
  };
  w.ctx.cfg.onramp = { rail: '' };
  const out = await onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: WALLET });
  assert.equal(out.rail, 'switch', 'the preferred default wins');
  assert.equal(out.direct, true, 'switch pays the payer directly');
  assert.equal(calls.length, 0);

  // Preference is configuration, not code.
  const forced = world();
  forced.ctx.brails = { async initCharge() { return { account: { bankName: 'Safe Haven', accountNumber: '999', accountName: 'DOVI' } }; }, async getCharge() { return { status: 'success', raw: 'COMPLETED' }; } };
  forced.ctx.cfg.onramp = { rail: 'brails' };
  forced.ctx.fetch = fxFetch();
  const b = await onramp.initiate(forced.ctx, { userId: forced.alice.id, amountNgn: 2000, walletAddress: WALLET });
  assert.equal(b.rail, 'brails');
  assert.equal(b.direct, false, 'a rail that cannot name a beneficiary is flagged, not hidden');
});

test('a refresh goes back to the rail that opened the account, not the preferred one', async () => {
  const w = world();
  const seen = [];
  w.ctx.brails = { async initCharge() { return { account: { bankName: 'Safe Haven', accountNumber: '999', accountName: 'DOVI' } }; }, async getCharge() { seen.push('brails'); return { status: 'success', raw: 'COMPLETED' }; } };
  w.ctx.cfg.onramp = { rail: 'brails' };
  w.ctx.fetch = fxFetch();
  const out = await onramp.initiate(w.ctx, { userId: w.alice.id, amountNgn: 2000, walletAddress: WALLET });
  // Now the preference moves back to switch: the open order still belongs to brails.
  w.ctx.cfg.onramp = { rail: '' };
  const v = await onramp.refresh(w.ctx, { userId: w.alice.id, reference: out.reference });
  assert.deepEqual(seen, ['brails']);
  assert.equal(v.status, 'completed');
});

test('with no capable rail the feature is off, and one rail is enough', async () => {
  const w = world();
  const only = { ...w.ctx, switchRail: null, brails: null };
  assert.equal(onramp.configured(only), false);
  await assert.rejects(onramp.terms(only), (e) => e.code === 'onramp_off');
  assert.equal(onramp.configured(w.ctx), true);
});

test('a rail with no rate of its own is priced from the live rate, with its basis', async () => {
  const w = world();
  w.ctx.switchRail = null;
  w.ctx.brails = {
    async initCharge() { return { account: { bankName: 'Safe Haven', accountNumber: '999', accountName: 'DOVI' } }; },
    async getCharge() { return { status: 'pending', raw: 'PENDING' }; },
  };
  // Our own reader, not the partner, supplies the rate in this case.
  w.ctx.fetch = fxFetch();
  const t = await onramp.terms(w.ctx);
  assert.equal(t.rate, 1501, 'the median, not a single ad');
  assert.equal(t.basis, 'parallel');
  assert.equal(t.minimumKobo, '160000');
});
