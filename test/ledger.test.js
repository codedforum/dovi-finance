'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const ledger = require('../server/ledger');

const world = () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:9101', [['x', '9101', '@books']]);
  return { ctx, u };
};

test('ledger: a balanced transaction posts and the balances read back signed', () => {
  const { ctx, u } = world();
  const t = ledger.post(ctx, {
    userId: u.id, kind: 'naira_buy', ref: 'n_1',
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: 5000000 },
      { code: 'external', currency: 'USD', side: 'credit', amount: 5000000 },
      { code: 'cash_ngn', currency: 'NGN', side: 'debit', amount: 7500000 },
      { code: 'external', currency: 'NGN', side: 'credit', amount: 7500000 },
    ],
  });
  assert.ok(t.id.startsWith('ltx_'));
  assert.equal(ledger.balanceOf(ctx, u.id, 'wallet_usdc', 'USD'), 5000000);
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 7500000, 'a held naira posting stays on the books');
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });
});

test('ledger: an unbalanced or non positive transaction is refused and writes nothing', () => {
  const { ctx, u } = world();
  assert.throws(() => ledger.post(ctx, {
    userId: u.id,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: 100 },
      { code: 'external', currency: 'USD', side: 'credit', amount: 90 },
    ],
  }), { code: 'unbalanced' });
  assert.throws(() => ledger.post(ctx, {
    userId: u.id,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: 0 },
      { code: 'external', currency: 'USD', side: 'credit', amount: 0 },
    ],
  }), { code: 'bad_amount' });
  assert.throws(() => ledger.post(ctx, { userId: u.id, postings: [{ code: 'nope', currency: 'USD', side: 'debit', amount: 1 }, { code: 'external', currency: 'USD', side: 'credit', amount: 1 }] }), { code: 'bad_account' });
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_txns').get().n, 0);
});

test('ledger: pots hold money, move it and refuse to close while funded', () => {
  const { ctx, u } = world();
  ledger.bookNairaBuy(ctx, { userId: u.id, ref: 'n_2', ngnKobo: 1500000, usdcMicro: 1000000 });
  const pot = ledger.createPot(ctx, { userId: u.id, name: 'Tax set aside', purpose: 'VAT', targetAmount: 500000 });
  assert.equal(pot.balance, 0);
  assert.equal(pot.progress, 0);

  ledger.move(ctx, { userId: u.id, fromCode: 'wallet_usdc', toCode: 'pot:' + pot.id, amount: 200000, currency: 'USD' });
  const funded = ledger.potView(ctx, u.id, pot.id);
  assert.equal(funded.balance, 200000);
  assert.equal(funded.progress, 40);
  assert.equal(ledger.balanceOf(ctx, u.id, 'wallet_usdc', 'USD'), 800000);
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });

  assert.throws(() => ledger.closePot(ctx, { userId: u.id, potId: pot.id }), { code: 'pot_not_empty' });
  assert.throws(() => ledger.move(ctx, { userId: u.id, fromCode: 'pot:' + pot.id, toCode: 'wallet_usdc', amount: 900000, currency: 'USD' }), { code: 'insufficient_pot' });
  assert.throws(() => ledger.move(ctx, { userId: u.id, fromCode: 'wallet_usdc', toCode: 'pot:' + pot.id, amount: 900000, currency: 'USD' }), { code: 'insufficient_funds' }, 'a move the source cannot cover is refused, never booked as external funding');
  assert.equal(ledger.potView(ctx, u.id, pot.id).balance, 200000, 'the refused move changed nothing');
  assert.equal(ledger.balanceOf(ctx, u.id, 'wallet_usdc', 'USD'), 800000);
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });
  ledger.move(ctx, { userId: u.id, fromCode: 'pot:' + pot.id, toCode: 'wallet_usdc', amount: 200000, currency: 'USD' });
  assert.equal(ledger.potView(ctx, u.id, pot.id).balance, 0);
  assert.equal(ledger.closePot(ctx, { userId: u.id, potId: pot.id }).closed, true);
  assert.equal(ledger.listPots(ctx, u.id).pots.length, 0);
});

test('ledger: a balance sheet stays balanced across a buy, an invoice and a payout', () => {
  const { ctx, u } = world();
  ledger.bookNairaBuy(ctx, { userId: u.id, ref: 'n_3', ngnKobo: 1500000, usdcMicro: 1000000 });
  ledger.bookInvoicePaid(ctx, { userId: u.id, ref: 'inv_1', amountMicro: 250000 });
  ledger.bookPayout(ctx, { userId: u.id, ref: 'pr_1', amountMicro: 100000 });
  const sheet = ledger.balanceSheet(ctx, u.id);
  assert.equal(sheet.balanced, true);
  const usd = sheet.totals.find((t) => t.currency === 'USD');
  assert.equal(usd.assets, 1150000);
  assert.equal(usd.equity, 1150000);
  const pnl = ledger.profitAndLoss(ctx, u.id);
  const net = pnl.net.find((n) => n.currency === 'USD');
  assert.equal(net.revenue, 250000);
  assert.equal(net.expense, 100000);
  assert.equal(net.net, 150000);
});

test('ledger: the user is required and pots belong to their owner', () => {
  const { ctx, u } = world();
  const other = user(ctx, 'x:9102', [['x', '9102', '@otherbooks']]);
  assert.throws(() => ledger.post(ctx, { userId: null, postings: [] }), { code: 'unauthorized' });
  const pot = ledger.createPot(ctx, { userId: u.id, name: 'Rent' });
  assert.throws(() => ledger.potView(ctx, other.id, pot.id), { code: 'not_found' });
  assert.throws(() => ledger.createPot(ctx, { userId: u.id, name: 'x' }), { code: 'bad_name' });
});

test('ledger: a pot cannot be used to mint money, the whole chain ends with no new spendable naira', () => {
  /* The exploit this guards: put money in a pot that you do not have, take it back out, then let the
     treasury sweep convert the "naira" and pay real USDC. Each step is checked, and the final
     property is the one that matters: the round trip leaves the spendable balance exactly where it
     started. */
  const { ctx, u } = world();
  const pot = ledger.createPot(ctx, { userId: u.id, name: 'Jar', currency: 'NGN' });
  const startNgn = ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN');
  const startPot = ledger.potView(ctx, u.id, pot.id).balance;
  assert.equal(startNgn, 0);
  assert.equal(startPot, 0);
  assert.throws(() => ledger.move(ctx, { userId: u.id, fromCode: 'cash_ngn', toCode: 'pot:' + pot.id, amount: 100, currency: 'NGN' }), { code: 'insufficient_funds' });
  assert.throws(() => ledger.move(ctx, { userId: u.id, fromCode: 'pot:' + pot.id, toCode: 'cash_ngn', amount: 100, currency: 'NGN' }), { code: 'insufficient_pot' });
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), startNgn, 'no spendable naira was created');
  assert.equal(ledger.potView(ctx, u.id, pot.id).balance, startPot, 'the pot stayed empty');
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });
});
