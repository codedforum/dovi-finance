'use strict';
/* Double entry books for each account holder. Every transaction posts at least two lines,
   debits equal credits in each currency, and nothing is written unless the transaction balances. */

const { randomBytes } = require('node:crypto');
const { tx } = require('./db');

class LedgerError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'LedgerError';
    this.code = code;
    this.status = status;
  }
}

const CHART = {
  wallet_usdc: { kind: 'asset', name: 'USDC wallet' },
  escrow_usdc: { kind: 'asset', name: 'USDC in escrow' },
  cash_ngn: { kind: 'asset', name: 'Naira collected' },
  receivable: { kind: 'asset', name: 'Receivable' },
  payable: { kind: 'liability', name: 'Payable' },
  external: { kind: 'equity', name: 'External funding' },
  revenue_sales: { kind: 'revenue', name: 'Sales' },
  revenue_fees: { kind: 'revenue', name: 'Fees' },
  expense_payouts: { kind: 'expense', name: 'Payouts' },
  expense_fees: { kind: 'expense', name: 'Fees paid' },
};

const KINDS = new Set(['asset', 'liability', 'equity', 'revenue', 'expense']);
const KINDS_LABEL = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', revenue: 'Revenue', expense: 'Expenses' };
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newTxnId = () => 'ltx_' + randomBytes(8).toString('hex');
const newPotId = () => 'pot_' + randomBytes(7).toString('hex');

function toUnits(value) {
  let n;
  try { n = typeof value === 'bigint' ? Number(value) : Number(value); } catch { n = NaN; }
  if (!Number.isSafeInteger(n) || n <= 0) throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
  return n;
}

function kindOf(code) {
  if (CHART[code]) return CHART[code].kind;
  if (String(code).startsWith('pot:')) return 'asset';
  throw new LedgerError('bad_account', 'Unknown ledger account ' + code + '.');
}

function nameOf(code) {
  if (CHART[code]) return CHART[code].name;
  if (String(code).startsWith('pot:')) return 'Pot';
  return code;
}

function ensureAccount(ctx, userId, code, currency) {
  const cur = String(currency || 'USD').toUpperCase();
  if (!/^[A-Z]{2,6}$/.test(cur)) throw new LedgerError('bad_currency', 'Every ledger line needs a currency.');
  const found = ctx.db.prepare('SELECT * FROM ledger_accounts WHERE user_id = ? AND code = ? AND currency = ?').get(userId, code, cur);
  if (found) return found;
  const potId = String(code).startsWith('pot:') ? String(code).slice(4) : null;
  ctx.db.prepare('INSERT INTO ledger_accounts (user_id, code, name, kind, currency, pot_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, code, nameOf(code), kindOf(code), cur, potId, nowMs(ctx));
  return ctx.db.prepare('SELECT * FROM ledger_accounts WHERE user_id = ? AND code = ? AND currency = ?').get(userId, code, cur);
}

function post(ctx, { userId, kind, description = null, ref = null, postings }) {
  if (!userId) throw new LedgerError('unauthorized', 'User authentication required.', 401);
  if (!Array.isArray(postings) || postings.length < 2) throw new LedgerError('bad_postings', 'A transaction needs at least two lines.');
  if (postings.length > 40) throw new LedgerError('too_many_lines', 'A transaction can have at most 40 lines.');

  const lines = postings.map((p) => {
    const side = p.side === 'credit' ? 'credit' : p.side === 'debit' ? 'debit' : null;
    if (!side) throw new LedgerError('bad_side', 'Every ledger line is a debit or a credit.');
    const currency = String(p.currency || 'USD').toUpperCase();
    return { code: String(p.code || ''), currency, side, amount: toUnits(p.amount) };
  });

  const net = new Map();
  for (const l of lines) {
    kindOf(l.code);
    net.set(l.currency, (net.get(l.currency) || 0) + (l.side === 'debit' ? l.amount : -l.amount));
  }
  for (const [currency, drift] of net) {
    if (drift !== 0) throw new LedgerError('unbalanced', 'Debits and credits do not match in ' + currency + '.');
  }

  const id = newTxnId();
  const t = nowMs(ctx);
  tx(ctx.db, () => {
    ctx.db.prepare('INSERT INTO ledger_txns (id, user_id, kind, description, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, userId, String(kind || 'entry').slice(0, 40), description ? String(description).slice(0, 200) : null, ref ? String(ref).slice(0, 120) : null, t);
    const ins = ctx.db.prepare('INSERT INTO ledger_postings (txn_id, account_id, side, amount, currency, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const l of lines) {
      const account = ensureAccount(ctx, userId, l.code, l.currency);
      ins.run(id, account.id, l.side, l.amount, l.currency, t);
    }
  });

  return { id, kind, description, ref, createdAt: t, lines: lines.map((l) => ({ ...l })) };
}

/* books a transaction without letting a bookkeeping problem block the money path */
function tryBook(ctx, label, fn) {
  try { return fn(); } catch (e) { console.error('[dovi] ledger ' + label, e && e.message); return null; }
}

function accountRows(ctx, userId) {
  return ctx.db.prepare(`
    SELECT a.id, a.code, a.name, a.kind, a.currency, a.pot_id,
           COALESCE(SUM(CASE WHEN p.side = 'debit' THEN p.amount ELSE 0 END), 0) AS debits,
           COALESCE(SUM(CASE WHEN p.side = 'credit' THEN p.amount ELSE 0 END), 0) AS credits
    FROM ledger_accounts a
    LEFT JOIN ledger_postings p ON p.account_id = a.id
    WHERE a.user_id = ?
    GROUP BY a.id
    ORDER BY a.kind, a.code, a.currency
  `).all(userId);
}

function signed(row) {
  const debitPositive = row.kind === 'asset' || row.kind === 'expense';
  return debitPositive ? Number(row.debits) - Number(row.credits) : Number(row.credits) - Number(row.debits);
}

function balances(ctx, userId) {
  return accountRows(ctx, userId).map((r) => ({
    code: r.code, name: r.name, kind: r.kind, currency: r.currency, potId: r.pot_id, amount: signed(r),
  }));
}

function balanceOf(ctx, userId, code, currency = 'USD') {
  const r = ctx.db.prepare(`
    SELECT a.kind,
           COALESCE(SUM(CASE WHEN p.side = 'debit' THEN p.amount ELSE 0 END), 0) AS debits,
           COALESCE(SUM(CASE WHEN p.side = 'credit' THEN p.amount ELSE 0 END), 0) AS credits
    FROM ledger_accounts a LEFT JOIN ledger_postings p ON p.account_id = a.id
    WHERE a.user_id = ? AND a.code = ? AND a.currency = ?
    GROUP BY a.id
  `).get(userId, code, String(currency).toUpperCase());
  return r ? signed(r) : 0;
}

function trialBalance(ctx, userId) {
  const drift = new Map();
  for (const r of accountRows(ctx, userId)) {
    drift.set(r.currency, (drift.get(r.currency) || 0) + Number(r.debits) - Number(r.credits));
  }
  const rows = [...drift.entries()].filter(([, v]) => v !== 0);
  return { balanced: rows.length === 0, drift: rows.map(([currency, amount]) => ({ currency, amount })) };
}

function balanceSheet(ctx, userId) {
  const rows = balances(ctx, userId);
  const group = (kind) => rows.filter((r) => r.kind === kind).map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: r.amount }));
  const sum = (kind, currency) => rows.filter((r) => r.kind === kind && r.currency === currency).reduce((a, r) => a + r.amount, 0);
  const currencies = [...new Set(rows.map((r) => r.currency))].sort();
  const revenue = group('revenue');
  const expense = group('expense');
  const equityBase = group('equity');
  const retained = currencies.map((currency) => ({ currency, amount: revenue.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0) - expense.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0) }));
  const equity = [...equityBase, ...retained.filter((r) => r.amount !== 0).map((r) => ({ code: 'retained', name: 'Retained earnings', currency: r.currency, amount: r.amount }))];
  const assets = group('asset');
  const liabilities = group('liability');
  const totals = currencies.map((currency) => ({
    currency,
    assets: sum('asset', currency),
    liabilities: sum('liability', currency),
    equity: equity.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0),
  }));
  return {
    asOf: nowMs(ctx),
    assets, liabilities, equity, revenue, expense, totals,
    balanced: totals.every((t) => t.assets === t.liabilities + t.equity),
    pots: listPots(ctx, userId).pots,
  };
}

function profitAndLoss(ctx, userId, { from = 0, to = null } = {}) {
  const end = to == null ? nowMs(ctx) + 1 : Number(to);
  const rows = ctx.db.prepare(`
    SELECT a.code, a.name, a.kind, a.currency,
           COALESCE(SUM(CASE WHEN p.side = 'debit' THEN p.amount ELSE 0 END), 0) AS debits,
           COALESCE(SUM(CASE WHEN p.side = 'credit' THEN p.amount ELSE 0 END), 0) AS credits
    FROM ledger_accounts a
    JOIN ledger_postings p ON p.account_id = a.id
    WHERE a.user_id = ? AND a.kind IN ('revenue', 'expense') AND p.created_at >= ? AND p.created_at < ?
    GROUP BY a.id
  `).all(userId, Number(from) || 0, end);
  const revenue = rows.filter((r) => r.kind === 'revenue').map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: Number(r.credits) - Number(r.debits) }));
  const expense = rows.filter((r) => r.kind === 'expense').map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: Number(r.debits) - Number(r.credits) }));
  const currencies = [...new Set([...revenue, ...expense].map((r) => r.currency))].sort();
  const net = currencies.map((currency) => ({
    currency,
    revenue: revenue.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0),
    expense: expense.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0),
    net: revenue.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0) - expense.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0),
  }));
  return { from: Number(from) || 0, to: end, revenue, expense, net };
}

/* pots are named sub balances. They are asset accounts, so moving money between a pot and the
   wallet is one transaction with a debit and a credit and never changes the total. */
function createPot(ctx, { userId, name, purpose = null, targetAmount = null, currency = 'USD' }) {
  if (!userId) throw new LedgerError('unauthorized', 'User authentication required.', 401);
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (clean.length < 2) throw new LedgerError('bad_name', 'Give the pot a name of at least two characters.');
  const open = ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_pots WHERE user_id = ? AND closed_at IS NULL').get(userId).n;
  if (open >= 20) throw new LedgerError('too_many_pots', 'You can keep up to 20 open pots.');
  const cur = String(currency).toUpperCase() === 'NGN' ? 'NGN' : 'USD';
  const id = newPotId();
  const t = nowMs(ctx);
  ctx.db.prepare('INSERT INTO ledger_pots (id, user_id, name, purpose, currency, target_amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, clean, purpose ? String(purpose).slice(0, 120) : null, cur, targetAmount == null ? null : toUnits(targetAmount), t);
  ensureAccount(ctx, userId, 'pot:' + id, cur);
  const account = ctx.db.prepare('SELECT id FROM ledger_accounts WHERE user_id = ? AND code = ? AND currency = ?').get(userId, 'pot:' + id, cur);
  ctx.db.prepare('UPDATE ledger_accounts SET name = ? WHERE id = ?').run(clean.slice(0, 60), account.id);
  return potView(ctx, userId, id);
}

function potRows(ctx, userId) {
  return ctx.db.prepare(`
    SELECT pot.*, COALESCE(SUM(CASE WHEN p.side = 'debit' THEN p.amount ELSE 0 END), 0) AS debits,
           COALESCE(SUM(CASE WHEN p.side = 'credit' THEN p.amount ELSE 0 END), 0) AS credits
    FROM ledger_pots pot
    LEFT JOIN ledger_accounts a ON a.user_id = pot.user_id AND a.code = 'pot:' || pot.id AND a.currency = pot.currency
    LEFT JOIN ledger_postings p ON p.account_id = a.id
    WHERE pot.user_id = ?
    GROUP BY pot.id
    ORDER BY pot.created_at DESC
  `).all(userId);
}

function potShape(row) {
  const balance = Number(row.debits) - Number(row.credits);
  return {
    id: row.id, name: row.name, purpose: row.purpose, currency: row.currency,
    targetAmount: row.target_amount, balance, closed: !!row.closed_at,
    progress: row.target_amount ? Math.min(100, Math.round((balance / Number(row.target_amount)) * 100)) : null,
    createdAt: row.created_at,
  };
}

function potView(ctx, userId, potId) {
  const row = potRows(ctx, userId).find((r) => r.id === potId);
  if (!row) throw new LedgerError('not_found', 'That pot was not found.', 404);
  return potShape(row);
}

function listPots(ctx, userId) {
  const pots = potRows(ctx, userId).filter((r) => !r.closed_at).map(potShape);
  const currency = pots.length ? pots[0].currency : 'USD';
  const total = pots.filter((p) => p.currency === currency).reduce((a, p) => a + p.balance, 0);
  return { pots, total, currency };
}

function renamePot(ctx, { userId, potId, name, purpose }) {
  const pot = potView(ctx, userId, potId);
  const clean = name == null ? pot.name : String(name).replace(/\s+/g, ' ').trim().slice(0, 40);
  if (clean.length < 2) throw new LedgerError('bad_name', 'Give the pot a name of at least two characters.');
  ctx.db.prepare('UPDATE ledger_pots SET name = ?, purpose = ? WHERE id = ? AND user_id = ?')
    .run(clean, purpose == null ? pot.purpose : String(purpose).slice(0, 120), potId, userId);
  const acc = ctx.db.prepare('SELECT id FROM ledger_accounts WHERE user_id = ? AND code = ? AND currency = ?').get(userId, 'pot:' + potId, pot.currency);
  if (acc) ctx.db.prepare('UPDATE ledger_accounts SET name = ? WHERE id = ?').run(clean.slice(0, 60), acc.id);
  return potView(ctx, userId, potId);
}

function closePot(ctx, { userId, potId }) {
  const pot = potView(ctx, userId, potId);
  if (pot.balance !== 0) throw new LedgerError('pot_not_empty', 'Move the money out of the pot before closing it.', 409);
  ctx.db.prepare('UPDATE ledger_pots SET closed_at = ? WHERE id = ? AND user_id = ?').run(nowMs(ctx), potId, userId);
  return { id: potId, closed: true };
}

function move(ctx, { userId, fromCode, toCode, amount, currency = 'USD', ref = null, description = null, kind = 'pot_move' }) {
  if (fromCode === toCode) throw new LedgerError('same_account', 'Choose two different accounts.');
  const units = toUnits(amount);
  if (fromCode.startsWith('pot:') || toCode.startsWith('pot:')) {
    const potId = (fromCode.startsWith('pot:') ? fromCode : toCode).slice(4);
    potView(ctx, userId, potId);
  }
  if (String(fromCode).startsWith('pot:') && balanceOf(ctx, userId, fromCode, currency) < units) {
    throw new LedgerError('insufficient_pot', 'That pot does not hold enough.', 409);
  }
  /* a pot is a label on money the person holds, and some of that money arrived outside DOVI.
     When the wallet account cannot cover the move, the source is booked as external funding so the
     label still works and the books still balance. */
  const isPot = String(fromCode).startsWith('pot:') || String(toCode).startsWith('pot:');
  let source = fromCode;
  if (isPot && !String(fromCode).startsWith('pot:') && balanceOf(ctx, userId, fromCode, currency) < units) source = 'external';
  return post(ctx, {
    userId, kind, description, ref,
    postings: [
      { code: toCode, currency, side: 'debit', amount: units },
      { code: source, currency, side: 'credit', amount: units },
    ],
  });
}

/* the money paths call these. Each one is a single balanced transaction. */
function bookNairaBuy(ctx, { userId, ref, ngnKobo, usdcMicro }) {
  if (!userId) return null;
  const usd = Number(usdcMicro);
  return post(ctx, {
    userId, kind: 'naira_buy',
    description: 'Naira paid in and converted, ' + String(ngnKobo || 0) + ' kobo',
    ref,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: usd },
      { code: 'external', currency: 'USD', side: 'credit', amount: usd },
    ],
  });
}

function bookNairaSell(ctx, { userId, ref, ngnKobo, usdcMicro }) {
  if (!userId) return null;
  const usd = Number(usdcMicro);
  return post(ctx, {
    userId, kind: 'naira_sell',
    description: 'USDC paid out as naira, ' + String(ngnKobo || 0) + ' kobo',
    ref,
    postings: [
      { code: 'external', currency: 'USD', side: 'debit', amount: usd },
      { code: 'wallet_usdc', currency: 'USD', side: 'credit', amount: usd },
    ],
  });
}

/* naira collected and still held, such as a bank transfer that settled an invoice */
function bookNairaCollected(ctx, { userId, ref, ngnKobo }) {
  if (!userId) return null;
  const ngn = Number(ngnKobo);
  return post(ctx, {
    userId, kind: 'naira_collected', description: 'Naira collected and held', ref,
    postings: [
      { code: 'cash_ngn', currency: 'NGN', side: 'debit', amount: ngn },
      { code: 'revenue_sales', currency: 'NGN', side: 'credit', amount: ngn },
    ],
  });
}

function bookInvoicePaid(ctx, { userId, ref, amountMicro }) {
  if (!userId) return null;
  const usd = Number(amountMicro);
  return post(ctx, {
    userId, kind: 'invoice_paid', description: 'Invoice settled', ref,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: usd },
      { code: 'revenue_sales', currency: 'USD', side: 'credit', amount: usd },
    ],
  });
}

/* an invoice settled by a rail that keeps a fee. The gross sale is revenue, the fee is an expense,
   and the wallet only gains what actually landed. */
function bookInvoiceSettled(ctx, { userId, ref, grossMicro, netMicro }) {
  if (!userId) return null;
  const gross = Number(grossMicro); const net = Number(netMicro);
  const fee = gross - net;
  const postings = [{ code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: net }];
  postings.push({ code: 'revenue_sales', currency: 'USD', side: 'credit', amount: gross });
  if (fee > 0) postings.push({ code: 'expense_fees', currency: 'USD', side: 'debit', amount: fee });
  if (fee < 0) postings.push({ code: 'expense_fees', currency: 'USD', side: 'credit', amount: -fee });
  return post(ctx, { userId, kind: 'invoice_paid', description: 'Invoice settled with a rail fee', ref, postings });
}

/* claim escrow: funding holds the sender's USDC in the contract, a claim spends it, a return puts it back */
function bookClaimFunded(ctx, { userId, ref, amountMicro, feeMicro }) {
  if (!userId) return null;
  const amount = Number(amountMicro); const fee = Number(feeMicro) || 0;
  const postings = [
    { code: 'escrow_usdc', currency: 'USD', side: 'debit', amount: amount },
    { code: 'wallet_usdc', currency: 'USD', side: 'credit', amount: amount + fee },
  ];
  if (fee > 0) postings.push({ code: 'expense_fees', currency: 'USD', side: 'debit', amount: fee });
  return post(ctx, { userId, kind: 'claim_funded', description: 'Payment locked in escrow', ref, postings });
}

function bookClaimSpent(ctx, { userId, ref, amountMicro }) {
  if (!userId) return null;
  const amount = Number(amountMicro);
  return post(ctx, {
    userId, kind: 'claim_spent', description: 'Escrow paid to the recipient', ref,
    postings: [
      { code: 'external', currency: 'USD', side: 'debit', amount },
      { code: 'escrow_usdc', currency: 'USD', side: 'credit', amount },
    ],
  });
}

function bookClaimReturned(ctx, { userId, ref, amountMicro, feeMicro }) {
  if (!userId) return null;
  const amount = Number(amountMicro); const fee = Number(feeMicro) || 0;
  return post(ctx, {
    userId, kind: 'claim_returned', description: 'Payment taken back', ref,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: amount + fee },
      { code: 'escrow_usdc', currency: 'USD', side: 'credit', amount },
      { code: 'expense_fees', currency: 'USD', side: 'credit', amount: fee },
    ],
  });
}

function bookClaimReceived(ctx, { userId, ref, amountMicro }) {
  if (!userId) return null;
  const amount = Number(amountMicro);
  return post(ctx, {
    userId, kind: 'claim_received', description: 'Payment claimed', ref,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount },
      { code: 'external', currency: 'USD', side: 'credit', amount },
    ],
  });
}

function bookPayout(ctx, { userId, ref, amountMicro }) {
  if (!userId) return null;
  const usd = Number(amountMicro);
  return post(ctx, {
    userId, kind: 'payout', description: 'Bank payout', ref,
    postings: [
      { code: 'expense_payouts', currency: 'USD', side: 'debit', amount: usd },
      { code: 'wallet_usdc', currency: 'USD', side: 'credit', amount: usd },
    ],
  });
}

function bookSweep(ctx, { userId, ref, ngnKobo, usdcMicro }) {
  if (!userId) return null;
  const ngn = Number(ngnKobo); const usd = Number(usdcMicro);
  const postings = [{ code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: usd }, { code: 'external', currency: 'USD', side: 'credit', amount: usd }];
  if (ngn > 0) postings.push({ code: 'external', currency: 'NGN', side: 'debit', amount: ngn }, { code: 'cash_ngn', currency: 'NGN', side: 'credit', amount: ngn });
  return post(ctx, { userId, kind: 'sweep', description: 'Idle naira swept to USDC', ref, postings });
}

function bookFee(ctx, { userId, ref, amountMicro, currency = 'USD' }) {
  if (!userId) return null;
  const units = Number(amountMicro);
  return post(ctx, {
    userId, kind: 'fee', description: 'Fee charged', ref,
    postings: [
      { code: 'external', currency, side: 'debit', amount: units },
      { code: 'revenue_fees', currency, side: 'credit', amount: units },
    ],
  });
}

module.exports = {
  LedgerError, CHART, KINDS, KINDS_LABEL,
  ensureAccount, post, tryBook, balances, balanceOf, trialBalance, balanceSheet, profitAndLoss,
  createPot, listPots, potView, renamePot, closePot, move,
  bookNairaBuy, bookNairaSell, bookNairaCollected, bookInvoicePaid, bookInvoiceSettled, bookClaimFunded, bookClaimSpent, bookClaimReturned, bookClaimReceived, bookPayout, bookSweep, bookFee,
};
