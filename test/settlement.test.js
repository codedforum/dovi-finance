'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const { setAddress } = require('../server/identity');
const invoices = require('../server/invoices');
const naira = require('../server/naira');
const treasury = require('../server/treasury');
const ledger = require('../server/ledger');

function world({ env = {}, rail = null } = {}) {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia', DOVI_NAIRA: '1', ...env } });
  ctx.env = { DOVI_NAIRA: '1', ...env };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  if (rail) ctx.bankrail = rail;
  ctx.sent = [];
  ctx.executor = {
    async address() { return '0x00000000000000000000000000000000000e0ec1'; },
    async sendUsdc(a) { ctx.sent.push(a); return { txHash: '0x' + String(ctx.sent.length).padStart(64, '0') }; },
  };
  const u = user(ctx, 'x:9300', [['x', '9300', '@studio']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u };
}

function invoice(ctx, userId, amount = '150000') {
  return invoices.createInvoice(ctx, {
    userId,
    title: 'Brand sprint',
    customerName: 'Acme',
    currency: 'NGN',
    lineItems: [{ description: 'Design', quantity: 1, unitPrice: amount }],
    dueDays: 7,
  });
}

test('settlement: a naira payment on an invoice settles it and books the sale', async () => {
  const { ctx, u } = world();
  const inv = invoice(ctx, u.id);

  const session = await invoices.createPaySession(ctx, inv.code);
  assert.ok(session.session.bankDetails.accountNumber);
  assert.equal(session.session.status, 'awaiting_payment');

  const after = await naira.buyTestPaid(ctx, { userId: u.id, id: session.session.sessionId });
  assert.equal(after.status, 'completed');
  const settled = invoices.getInvoice(ctx, inv.code);
  assert.equal(settled.status, 'paid');
  assert.equal(settled.settledVia, 'naira');
  assert.equal(ctx.sent.length, 1);
  assert.equal(ledger.balanceOf(ctx, u.id, 'revenue_sales', 'USD'), Number(settled.amountMicro));
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });
});

test('settlement: with naira held, the treasury sweep is what turns the invoice into USDC', async () => {
  const { ctx, u } = world({ env: { DOVI_HOLD_INVOICE_NAIRA: '1' } });
  const inv = invoice(ctx, u.id);

  const session = await invoices.createPaySession(ctx, inv.code);
  const held = await naira.buyTestPaid(ctx, { userId: u.id, id: session.session.sessionId });
  assert.equal(held.status, 'held');
  assert.equal(ctx.sent.length, 0, 'nothing is credited until the sweep runs');
  assert.equal(invoices.getInvoice(ctx, inv.code).status, 'paid');
  const ngn = ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN');
  assert.ok(ngn > 0, 'the collected naira is on the books');
  assert.equal(ledger.balanceOf(ctx, u.id, 'revenue_sales', 'NGN'), ngn);

  await treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '1000', enabled: 1 });
  const swept = await treasury.tick(ctx);
  assert.equal(swept.length, 1);
  assert.equal(swept[0].status, 'completed');
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 0, 'the sweep clears the held naira');
  assert.ok(ledger.balanceOf(ctx, u.id, 'wallet_usdc', 'USD') > 0);
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });
  const sheet = ledger.balanceSheet(ctx, u.id);
  assert.equal(sheet.balanced, true);
});

test('settlement: the shield sweeps below the threshold when the naira has weakened', async () => {
  const { ctx, u } = world({ env: { DOVI_HOLD_INVOICE_NAIRA: '1' } });
  const inv = invoice(ctx, u.id, '20000');
  const session = await invoices.createPaySession(ctx, inv.code);
  await naira.buyTestPaid(ctx, { userId: u.id, id: session.session.sessionId });
  assert.equal(ctx.sent.length, 0);

  await treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '500000', enabled: 1, shield: true, shieldPct: 2 });
  const policy = ctx.db.prepare('SELECT * FROM treasury_sweeps WHERE user_id = ?').get(u.id);
  ctx.db.prepare('UPDATE treasury_sweeps SET last_rate_milli = 1500000 WHERE id = ?').run(policy.id);

  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1560 }, time_last_update_unix: 2 }) });
  ctx.fxCache = null;
  const swept = await treasury.tick(ctx);
  assert.equal(swept.length, 1);
  assert.equal(swept[0].why, 'shield');

  ctx.fxCache = null;
  ctx.db.prepare('UPDATE treasury_sweeps SET last_rate_milli = 1500000 WHERE user_id = ?').run(u.id);
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1510 }, time_last_update_unix: 3 }) });
  const again = await treasury.tick(ctx);
  assert.equal(again.length, 0, 'a move inside the shield band waits for the threshold');
});

test('settlement: a pay session is refused for a paid or cancelled invoice', async () => {
  const { ctx, u } = world();
  const inv = invoice(ctx, u.id);
  invoices.markPaid(ctx, { code: inv.code });
  await assert.rejects(async () => invoices.createPaySession(ctx, inv.code), { code: 'already_paid' });
  const other = invoice(ctx, u.id, '1000');
  invoices.cancelInvoice(ctx, { userId: u.id, id: other.id });
  await assert.rejects(async () => invoices.createPaySession(ctx, other.code), { code: 'cancelled' });
});
