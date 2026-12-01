'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const { setAddress } = require('../server/identity');
const invoices = require('../server/invoices');
const limits = require('../server/limits');
const naira = require('../server/naira');
const payouts = require('../server/payouts');

function invoiceCtx() {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia', DOVI_NAIRA: '1' } });
  ctx.env = { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.executor = {
    async address() { return '0x00000000000000000000000000000000000e0ec1'; },
    async sendUsdc() { return { txHash: '0x' + '11'.repeat(32) }; },
  };
  return ctx;
}

test('sec-invoice: repeated createPaySession calls are idempotent and do not create extra orders', async () => {
  const ctx = invoiceCtx();
  const u = user(ctx, 'x:8100', [['x', '8100', '@invspam']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());

  const inv = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Design retainer',
    customerName: 'Acme Ltd',
    currency: 'NGN',
    lineItems: [{ description: 'Design', quantity: 1, unitPrice: '50000' }],
  });

  const first = await invoices.createPaySession(ctx, inv.code);
  const second = await invoices.createPaySession(ctx, inv.code);
  const third = await invoices.createPaySession(ctx, inv.code);

  assert.equal(second.session.sessionId, first.session.sessionId);
  assert.equal(third.session.sessionId, first.session.sessionId);
  assert.equal(second.session.bankDetails.accountNumber, first.session.bankDetails.accountNumber);

  const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM naira_orders WHERE invoice_code = ?').get(inv.code).n;
  assert.equal(count, 1);
});

test('sec-invoice: creating more than 5 new pay sessions per rolling hour returns 429 too_many_sessions', async () => {
  const ctx = invoiceCtx();
  const u = user(ctx, 'x:8101', [['x', '8101', '@invcap']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());

  const inv = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Advisory',
    customerName: 'Beta Co',
    currency: 'NGN',
    lineItems: [{ description: 'Hours', quantity: 1, unitPrice: '25000' }],
  });

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const res = await invoices.createPaySession(ctx, inv.code);
    ids.push(res.session.sessionId);
    // Repeated call while open stays idempotent and does not consume cap
    const same = await invoices.createPaySession(ctx, inv.code);
    assert.equal(same.session.sessionId, res.session.sessionId);
    // Simulate order expiry within the same hour before requesting the next session
    ctx.db.prepare("UPDATE naira_orders SET expires_at = ? WHERE id = ?").run(ctx.now() - 1, res.session.sessionId);
  }

  assert.equal(new Set(ids).size, 5);

  await assert.rejects(
    async () => invoices.createPaySession(ctx, inv.code),
    (err) => err instanceof invoices.InvoiceError && err.code === 'too_many_sessions' && err.status === 429
  );

  const countBeforeReset = ctx.db.prepare('SELECT COUNT(*) AS n FROM naira_orders WHERE invoice_code = ?').get(inv.code).n;
  assert.equal(countBeforeReset, 5);

  // Advance past the 1-hour rolling window and verify a new session is allowed again
  ctx.clock.t += 60 * 60 * 1000 + 1000;
  const afterWindow = await invoices.createPaySession(ctx, inv.code);
  assert.ok(afterWindow.session.sessionId);
  assert.ok(!ids.includes(afterWindow.session.sessionId));
});

test('sec-kyc: checkFiatPayoutAccess fails closed when env is unset or in production even with opt-out', async () => {
  const ctx = invoiceCtx();
  const u = user(ctx, 'x:8102', [['x', '8102', '@kycuser']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());

  // Missing DOVI_KYC_REQUIRED_PAYOUT fails closed for tier 0
  assert.throws(
    () => limits.checkFiatPayoutAccess(ctx.db, {}, u.id, 100000n),
    (err) => err instanceof limits.LimitError && err.code === 'kyc_required' && err.status === 403
  );
  assert.throws(
    () => limits.checkFiatPayoutAccess(ctx.db, undefined, u.id, 100000n),
    { code: 'kyc_required' }
  );

  // Opt-out '0' is ignored in production
  assert.throws(
    () => limits.checkFiatPayoutAccess(ctx.db, { DOVI_ENV: 'production', DOVI_KYC_REQUIRED_PAYOUT: '0' }, u.id, 100000n),
    { code: 'kyc_required' }
  );

  // Invalid min tier values fall back to 1 and still fail closed for tier 0
  for (const badMin of ['abc', '0', '-2', '1.5', '', 'NaN']) {
    assert.throws(
      () => limits.checkFiatPayoutAccess(ctx.db, { DOVI_KYC_MIN_TIER_PAYOUT: badMin }, u.id, 100000n),
      { code: 'kyc_required' }
    );
  }

  // Opt-out '0' works only in non-production
  assert.deepEqual(
    limits.checkFiatPayoutAccess(ctx.db, { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0' }, u.id, 100000n),
    { tier: 0 }
  );

  // Tier 1 passes default min tier 1, fails when min tier is 2
  ctx.db.prepare('UPDATE users SET kyc_tier = 1 WHERE id = ?').run(u.id);
  assert.deepEqual(limits.checkFiatPayoutAccess(ctx.db, {}, u.id, 100000n), { tier: 1 });
  assert.throws(
    () => limits.checkFiatPayoutAccess(ctx.db, { DOVI_KYC_MIN_TIER_PAYOUT: '2' }, u.id, 100000n),
    { code: 'kyc_required' }
  );

  // End-to-end naira.sellPrepare and payouts.createRun reject tier 0 when KYC env is unset or production
  const u0 = user(ctx, 'x:8103', [['x', '8103', '@tier0']]);
  setAddress(ctx.db, u0.id, 'base', ADDR.bob, ctx.now());
  ctx.env = { DOVI_NAIRA: '1' };
  const bank = { bankCode: '058', accountNumber: '0123456789', accountName: 'Bob User' };
  await assert.rejects(
    naira.sellPrepare(ctx, { userId: u0.id, amountMicro: '5000000', bank }),
    { code: 'kyc_required' }
  );
  await assert.rejects(
    payouts.createRun(ctx, { userId: u0.id, items: [{ ...bank, amountNgn: '50000' }] }),
    { code: 'kyc_required' }
  );

  ctx.env = { DOVI_ENV: 'production', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1' };
  await assert.rejects(
    naira.sellPrepare(ctx, { userId: u0.id, amountMicro: '5000000', bank }),
    { code: 'kyc_required' }
  );
  await assert.rejects(
    payouts.createRun(ctx, { userId: u0.id, items: [{ ...bank, amountNgn: '50000' }] }),
    { code: 'kyc_required' }
  );
});
