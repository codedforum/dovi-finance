'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const backfill = require('../server/backfill');
const ledger = require('../server/ledger');
const { setAddress } = require('../server/identity');

function seed() {
  const ctx = makeCtx();
  const alice = user(ctx, 'x:9500', [['x', '9500', '@alice']]);
  const bob = user(ctx, 'x:9501', [['x', '9501', '@bob']]);
  setAddress(ctx.db, alice.id, 'base', ADDR.alice, ctx.now());
  const t = ctx.now();

  ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(alice.id, 'topup', '0xadd1', 'Coinbase', '50000000', 'done', t);
  ctx.db.prepare("INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, 'send', '0xsend1', 'bob', '2000000', 'done', ?)").run(alice.id, t);

  ctx.db.prepare(`INSERT INTO claims (id, sender_user_id, sender_address, recipient_kind, recipient_hash, recipient_provider_id, recipient_label, amount_micro, fee_micro, chain, status, expiry, claimed_by_user_id, created_at, updated_at)
    VALUES (?, ?, ?, 'x', '0xhash', '9501', '@bob', ?, ?, 'base', 'claimed', ?, ?, ?, ?)`)
    .run('0x' + 'ab'.repeat(32), alice.id, ADDR.alice, '5000000', '50000', t + 86400000, bob.id, t, t);

  ctx.db.prepare(`INSERT INTO naira_orders (id, user_id, side, rail, status, ngn_kobo, usdc_micro, rate_milli, fee_bps, created_at, updated_at)
    VALUES ('n_seed1', ?, 'buy', 'sim', 'completed', '1500000', '990000', '1500000', 100, ?, ?)`).run(alice.id, t, t);

  ctx.db.prepare(`INSERT INTO invoices (invoice_number, code, user_id, customer_name, title, currency, amount_micro, line_items_json, status, payment_method, paid_at, created_at, updated_at)
    VALUES ('INV-SEED', 'seedcode12', ?, 'Acme', 'Work', 'USD', '3000000', '[]', 'paid', 'any', ?, ?, ?)`).run(alice.id, t, t, t);

  ctx.db.prepare(`INSERT INTO payout_runs (id, user_id, title, rail, status, total_ngn_kobo, total_usdc_micro, rate_milli, fee_bps, deposit_address, item_count, created_at, updated_at)
    VALUES ('pr_seed', ?, 'Payroll', 'sim', 'paid', '500000', '333333', '1500000', 100, ?, 1, ?, ?)`).run(alice.id, ADDR.alice, t, t);
  ctx.db.prepare(`INSERT INTO payout_run_items (run_id, position, bank_code, bank_name, account_number, account_name, amount_ngn_kobo, usdc_micro, status, paid_at, created_at, updated_at)
    VALUES ('pr_seed', 0, '058', 'GTBank', '0123456789', 'Ada Obi', '500000', '333333', 'paid', ?, ?, ?)`).run(t, t, t);

  return { ctx, alice, bob };
}

test('backfill: a dry run posts nothing and the real run posts every source once', () => {
  const { ctx, alice, bob } = seed();
  const dry = backfill.run(ctx, { dryRun: true });
  assert.ok(dry.totalPosted > 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_txns').get().n, 0);

  const real = backfill.run(ctx, {});
  assert.equal(real.errors.length, 0, JSON.stringify(real.errors));
  assert.equal(real.totalPosted, dry.totalPosted);
  assert.ok(real.posted.claim_funded >= 1);
  assert.ok(real.posted.claim_received >= 1);
  assert.ok(real.posted.topup >= 1);
  assert.ok(real.posted.naira_buy >= 1);
  assert.ok(real.posted.invoice_paid >= 1);
  assert.ok(real.posted.payout >= 1);

  assert.equal(ledger.balanceOf(ctx, alice.id, 'wallet_usdc', 'USD'), 50000000 - 2000000 - 5050000 + 990000 + 3000000 - 333333);
  assert.equal(ledger.balanceOf(ctx, alice.id, 'escrow_usdc', 'USD'), 0, 'a claimed escrow is spent');
  assert.equal(ledger.balanceOf(ctx, bob.id, 'wallet_usdc', 'USD'), 5000000, 'bob got the escrow payment');
  assert.deepEqual(ledger.trialBalance(ctx, alice.id), { balanced: true, drift: [] });
  assert.deepEqual(ledger.trialBalance(ctx, bob.id), { balanced: true, drift: [] });

  const again = backfill.run(ctx, {});
  assert.equal(again.totalPosted, 0, 'a second run adds nothing');
  assert.ok(again.skipped.topup >= 1);
});
