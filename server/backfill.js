'use strict';
/* One time backfill of the books from the tables that already hold the truth: activity, claims,
   naira orders, invoices and payout runs. Every entry is keyed by its source row, so running it
   twice adds nothing the second time. */

const ledger = require('./ledger');

const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

function already(ctx, kind, ref) {
  return !!ctx.db.prepare('SELECT 1 FROM ledger_txns WHERE kind = ? AND ref = ?').get(kind, ref);
}

function steps(ctx) {
  const out = [];
  const push = (kind, ref, fn, note) => out.push({ kind, ref, fn, note: note || kind });

  for (const r of ctx.db.prepare("SELECT * FROM activity WHERE kind = 'topup' AND status = 'done' AND amount_micro IS NOT NULL ORDER BY id").all()) {
    push('topup', 'activity:' + r.id, () => ledger.post(ctx, {
      userId: r.user_id, kind: 'topup', description: 'Money added', ref: 'activity:' + r.id,
      postings: [
        { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: Number(r.amount_micro) },
        { code: 'external', currency: 'USD', side: 'credit', amount: Number(r.amount_micro) },
      ],
    }));
  }

  for (const o of ctx.db.prepare("SELECT * FROM naira_orders WHERE status = 'completed' AND side = 'buy' ORDER BY created_at").all()) {
    push('naira_buy', 'naira:' + o.id, () => ledger.bookNairaBuy(ctx, { userId: o.user_id, ref: 'naira:' + o.id, ngnKobo: Number(o.ngn_kobo), usdcMicro: Number(o.usdc_micro) }));
  }
  for (const o of ctx.db.prepare("SELECT * FROM naira_orders WHERE status = 'held' AND side = 'buy' ORDER BY created_at").all()) {
    push('naira_collected', 'naira:' + o.id, () => ledger.bookNairaCollected(ctx, { userId: o.user_id, ref: 'naira:' + o.id, ngnKobo: Number(o.ngn_kobo) }));
  }

  for (const r of ctx.db.prepare("SELECT * FROM activity WHERE kind = 'send' AND status = 'done' AND amount_micro IS NOT NULL ORDER BY id").all()) {
    push('send', 'activity:' + r.id, () => ledger.post(ctx, {
      userId: r.user_id, kind: 'send', description: 'Sent to an address', ref: 'activity:' + r.id,
      postings: [
        { code: 'external', currency: 'USD', side: 'debit', amount: Number(r.amount_micro) },
        { code: 'wallet_usdc', currency: 'USD', side: 'credit', amount: Number(r.amount_micro) },
      ],
    }));
  }

  for (const c of ctx.db.prepare("SELECT * FROM claims WHERE status IN ('funded', 'claimed', 'returned') AND pot_id IS NULL ORDER BY created_at").all()) {
    push('claim_funded', 'claim:' + c.id + ':out', () => ledger.bookClaimFunded(ctx, { userId: c.sender_user_id, ref: 'claim:' + c.id + ':out', amountMicro: Number(c.amount_micro), feeMicro: Number(c.fee_micro) }));
    if (c.status === 'claimed') {
      push('claim_spent', 'claim:' + c.id + ':spent', () => ledger.bookClaimSpent(ctx, { userId: c.sender_user_id, ref: 'claim:' + c.id + ':spent', amountMicro: Number(c.amount_micro) }));
      if (c.claimed_by_user_id && c.claimed_by_user_id !== c.sender_user_id) {
        push('claim_received', 'claim:' + c.id + ':in:' + c.claimed_by_user_id, () => ledger.bookClaimReceived(ctx, { userId: c.claimed_by_user_id, ref: 'claim:' + c.id + ':in:' + c.claimed_by_user_id, amountMicro: Number(c.amount_micro) }));
      }
    }
    if (c.status === 'returned') {
      push('claim_returned', 'claim:' + c.id + ':back', () => ledger.bookClaimReturned(ctx, { userId: c.sender_user_id, ref: 'claim:' + c.id + ':back', amountMicro: Number(c.amount_micro), feeMicro: Number(c.fee_micro) }));
    }
  }

  for (const i of ctx.db.prepare("SELECT * FROM invoices WHERE status = 'paid' ORDER BY id").all()) {
    if (i.settled_via === 'naira') continue;
    push('invoice_paid', 'invoice:' + i.code, () => ledger.bookInvoicePaid(ctx, { userId: i.user_id, ref: 'invoice:' + i.code, amountMicro: Number(i.amount_micro) }));
  }

  for (const r of ctx.db.prepare("SELECT * FROM activity WHERE kind = 'withdraw' AND status = 'done' AND amount_micro IS NOT NULL ORDER BY id").all()) {
    push('withdraw', 'activity:' + r.id, () => ledger.post(ctx, {
      userId: r.user_id, kind: 'withdraw', description: 'Withdrawn to a wallet', ref: 'activity:' + r.id,
      postings: [
        { code: 'external', currency: 'USD', side: 'debit', amount: Number(r.amount_micro) },
        { code: 'wallet_usdc', currency: 'USD', side: 'credit', amount: Number(r.amount_micro) },
      ],
    }));
  }

  for (const o of ctx.db.prepare("SELECT * FROM naira_orders WHERE status = 'completed' AND side = 'sell' ORDER BY created_at").all()) {
    push('naira_sell', 'naira:' + o.id, () => ledger.bookNairaSell(ctx, { userId: o.user_id, ref: 'naira:' + o.id, ngnKobo: Number(o.ngn_kobo), usdcMicro: Number(o.usdc_micro) }));
  }

  const paidItems = ctx.db.prepare(`
    SELECT i.*, r.user_id FROM payout_run_items i JOIN payout_runs r ON r.id = i.run_id WHERE i.status = 'paid' ORDER BY i.id
  `).all();
  for (const i of paidItems) {
    push('payout', 'payout:' + i.id, () => ledger.bookPayout(ctx, { userId: i.user_id, ref: 'payout:' + i.id, amountMicro: Number(i.usdc_micro) }));
  }

  return out;
}

function run(ctx, { dryRun = false } = {}) {
  const list = steps(ctx);
  const counts = {};
  const skipped = {};
  const errors = [];
  for (const s of list) {
    const key = s.kind;
    if (already(ctx, s.kind, s.ref)) { skipped[key] = (skipped[key] || 0) + 1; continue; }
    if (dryRun) { counts[key] = (counts[key] || 0) + 1; continue; }
    try { s.fn(); counts[key] = (counts[key] || 0) + 1; }
    catch (e) { errors.push({ kind: s.kind, ref: s.ref, error: e && e.code || String(e && e.message) }); }
  }
  const users = ctx.db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM ledger_accounts').get().n;
  return { dryRun: !!dryRun, at: nowMs(ctx), posted: counts, skipped, errors, totalPosted: Object.values(counts).reduce((a, b) => a + b, 0), accountsFor: Number(users) };
}

module.exports = { run, steps, already };
