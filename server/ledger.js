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
const MAX_SAFE_BI = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BI = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_INT64_BI = 9223372036854775807n;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newTxnId = () => 'ltx_' + randomBytes(8).toString('hex');
const newPotId = () => 'pot_' + randomBytes(7).toString('hex');

function parseBigUnits(value, { allowZero = false, allowNegative = false } = {}) {
  if (value == null) throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
  let bi;
  if (typeof value === 'bigint') {
    bi = value;
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
    try { bi = BigInt(value); } catch { throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.'); }
  } else if (typeof value === 'string') {
    const s = value.trim();
    const re = allowNegative ? /^-?\d+$/ : /^\d+$/;
    if (!s || !re.test(s)) throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
    try { bi = BigInt(s); } catch { throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.'); }
  } else {
    throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
  }
  if (!allowNegative && bi < 0n) throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
  if (!allowZero && bi === 0n) throw new LedgerError('bad_amount', 'Every ledger line needs a positive whole amount.');
  if (bi > MAX_INT64_BI || bi < -MAX_INT64_BI) throw new LedgerError('bad_amount', 'Amount exceeds supported integer range.');
  return bi;
}

const toUnits = (value) => parseBigUnits(value, { allowZero: false, allowNegative: false });
const toNonNegUnits = (value) => parseBigUnits(value, { allowZero: true, allowNegative: false });

function toOut(bi) {
  if (bi >= MIN_SAFE_BI && bi <= MAX_SAFE_BI) return Number(bi);
  return bi.toString();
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
    if (!p || typeof p !== 'object') throw new LedgerError('bad_postings', 'Invalid ledger line.');
    const side = p.side === 'credit' ? 'credit' : p.side === 'debit' ? 'debit' : null;
    if (!side) throw new LedgerError('bad_side', 'Every ledger line is a debit or a credit.');
    const currency = String(p.currency || 'USD').toUpperCase();
    return { code: String(p.code || ''), currency, side, amount: toUnits(p.amount) };
  });

  const net = new Map();
  for (const l of lines) {
    kindOf(l.code);
    net.set(l.currency, (net.get(l.currency) || 0n) + (l.side === 'debit' ? l.amount : -l.amount));
  }
  for (const [currency, drift] of net) {
    if (drift !== 0n) throw new LedgerError('unbalanced', 'Debits and credits do not match in ' + currency + '.');
  }

  const id = newTxnId();
  const t = nowMs(ctx);
  tx(ctx.db, () => {
    ctx.db.prepare('INSERT INTO ledger_txns (id, user_id, kind, description, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, userId, String(kind || 'entry').slice(0, 40), description ? String(description).slice(0, 200) : null, ref ? String(ref).slice(0, 120) : null, t);
    const ins = ctx.db.prepare('INSERT INTO ledger_postings (txn_id, account_id, side, amount, currency, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const l of lines) {
      const account = ensureAccount(ctx, userId, l.code, l.currency);
      ins.run(id, account.id, l.side, l.amount.toString(), l.currency, t);
    }
  });

  return { id, kind, description, ref, createdAt: t, lines: lines.map((l) => ({ ...l, amount: toOut(l.amount) })) };
}

/* books a transaction without letting a bookkeeping problem block the money path */
function tryBook(ctx, label, fn) {
  try { return fn(); } catch (e) { console.error('[dovi] ledger ' + label, e && e.message); return null; }
}

function accountRows(ctx, userId) {
  const accounts = ctx.db.prepare(`
    SELECT id, code, name, kind, currency, pot_id
    FROM ledger_accounts
    WHERE user_id = ?
    ORDER BY kind, code, currency
  `).all(userId);
  const postings = ctx.db.prepare(`
    SELECT p.account_id, p.side, CAST(p.amount AS TEXT) AS amount
    FROM ledger_postings p
    JOIN ledger_accounts a ON a.id = p.account_id
    WHERE a.user_id = ?
  `).all(userId);
  const sums = new Map();
  for (const p of postings) {
    let s = sums.get(p.account_id);
    if (!s) { s = { debits: 0n, credits: 0n }; sums.set(p.account_id, s); }
    const amt = BigInt(p.amount);
    if (p.side === 'debit') s.debits += amt;
    else s.credits += amt;
  }
  return accounts.map((a) => {
    const s = sums.get(a.id) || { debits: 0n, credits: 0n };
    return { ...a, debits: s.debits, credits: s.credits };
  });
}

function signedBig(row) {
  const debitPositive = row.kind === 'asset' || row.kind === 'expense';
  return debitPositive ? row.debits - row.credits : row.credits - row.debits;
}

function balances(ctx, userId) {
  return accountRows(ctx, userId).map((r) => ({
    code: r.code, name: r.name, kind: r.kind, currency: r.currency, potId: r.pot_id, amount: toOut(signedBig(r)),
  }));
}

function balanceOfBig(ctx, userId, code, currency = 'USD') {
  const acc = ctx.db.prepare('SELECT id, kind FROM ledger_accounts WHERE user_id = ? AND code = ? AND currency = ?')
    .get(userId, code, String(currency).toUpperCase());
  if (!acc) return 0n;
  const rows = ctx.db.prepare('SELECT side, CAST(amount AS TEXT) AS amount FROM ledger_postings WHERE account_id = ?').all(acc.id);
  let debits = 0n;
  let credits = 0n;
  for (const p of rows) {
    const amt = BigInt(p.amount);
    if (p.side === 'debit') debits += amt;
    else credits += amt;
  }
  return signedBig({ kind: acc.kind, debits, credits });
}

function balanceOf(ctx, userId, code, currency = 'USD') {
  return toOut(balanceOfBig(ctx, userId, code, currency));
}

function trialBalance(ctx, userId) {
  const drift = new Map();
  for (const r of accountRows(ctx, userId)) {
    drift.set(r.currency, (drift.get(r.currency) || 0n) + r.debits - r.credits);
  }
  const rows = [...drift.entries()].filter(([, v]) => v !== 0n);
  return { balanced: rows.length === 0, drift: rows.map(([currency, amount]) => ({ currency, amount: toOut(amount) })) };
}

function balanceSheet(ctx, userId) {
  const accs = accountRows(ctx, userId).map((r) => ({
    code: r.code, name: r.name, kind: r.kind, currency: r.currency, amount: signedBig(r),
  }));
  const group = (kind) => accs.filter((r) => r.kind === kind).map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: toOut(r.amount) }));
  const sumBig = (list, currency) => list.filter((r) => r.currency === currency).reduce((a, r) => a + r.amount, 0n);
  const currencies = [...new Set(accs.map((r) => r.currency))].sort();
  const revRows = accs.filter((r) => r.kind === 'revenue');
  const expRows = accs.filter((r) => r.kind === 'expense');
  const eqRows = accs.filter((r) => r.kind === 'equity');
  const retainedBig = currencies.map((currency) => ({
    code: 'retained', name: 'Retained earnings', currency,
    amount: sumBig(revRows, currency) - sumBig(expRows, currency),
  })).filter((r) => r.amount !== 0n);
  const allEqBig = [...eqRows, ...retainedBig];
  const assetRows = accs.filter((r) => r.kind === 'asset');
  const liabRows = accs.filter((r) => r.kind === 'liability');
  const totalsBig = currencies.map((currency) => ({
    currency,
    assets: sumBig(assetRows, currency),
    liabilities: sumBig(liabRows, currency),
    equity: sumBig(allEqBig, currency),
  }));
  return {
    asOf: nowMs(ctx),
    assets: group('asset'),
    liabilities: group('liability'),
    equity: allEqBig.map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: toOut(r.amount) })),
    revenue: group('revenue'),
    expense: group('expense'),
    totals: totalsBig.map((t) => ({ currency: t.currency, assets: toOut(t.assets), liabilities: toOut(t.liabilities), equity: toOut(t.equity) })),
    balanced: totalsBig.every((t) => t.assets === t.liabilities + t.equity),
    pots: listPots(ctx, userId).pots,
  };
}

function profitAndLoss(ctx, userId, { from = 0, to = null } = {}) {
  const fromMs = from == null || from === '' ? 0 : Number(from);
  const safeFrom = Number.isFinite(fromMs) ? fromMs : 0;
  const rawEnd = to == null || to === '' ? nowMs(ctx) + 1 : Number(to);
  const end = Number.isFinite(rawEnd) ? rawEnd : nowMs(ctx) + 1;
  const postings = ctx.db.prepare(`
    SELECT a.id, a.code, a.name, a.kind, a.currency, p.side, CAST(p.amount AS TEXT) AS amount
    FROM ledger_accounts a
    JOIN ledger_postings p ON p.account_id = a.id
    WHERE a.user_id = ? AND a.kind IN ('revenue', 'expense') AND p.created_at >= ? AND p.created_at < ?
  `).all(userId, safeFrom, end);
  const byAcc = new Map();
  for (const p of postings) {
    let row = byAcc.get(p.id);
    if (!row) { row = { code: p.code, name: p.name, kind: p.kind, currency: p.currency, debits: 0n, credits: 0n }; byAcc.set(p.id, row); }
    const amt = BigInt(p.amount);
    if (p.side === 'debit') row.debits += amt;
    else row.credits += amt;
  }
  const rows = [...byAcc.values()];
  const revBig = rows.filter((r) => r.kind === 'revenue').map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: r.credits - r.debits }));
  const expBig = rows.filter((r) => r.kind === 'expense').map((r) => ({ code: r.code, name: r.name, currency: r.currency, amount: r.debits - r.credits }));
  const currencies = [...new Set([...revBig, ...expBig].map((r) => r.currency))].sort();
  const sumCur = (list, c) => list.filter((r) => r.currency === c).reduce((a, r) => a + r.amount, 0n);
  const net = currencies.map((currency) => {
    const rev = sumCur(revBig, currency);
    const exp = sumCur(expBig, currency);
    return { currency, revenue: toOut(rev), expense: toOut(exp), net: toOut(rev - exp) };
  });
  return {
    from: safeFrom,
    to: end,
    revenue: revBig.map((r) => ({ ...r, amount: toOut(r.amount) })),
    expense: expBig.map((r) => ({ ...r, amount: toOut(r.amount) })),
    net,
  };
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
  const targetVal = targetAmount == null ? null : toUnits(targetAmount).toString();
  const id = newPotId();
  const t = nowMs(ctx);
  ctx.db.prepare('INSERT INTO ledger_pots (id, user_id, name, purpose, currency, target_amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, clean, purpose ? String(purpose).slice(0, 120) : null, cur, targetVal, t);
  ensureAccount(ctx, userId, 'pot:' + id, cur);
  const account = ctx.db.prepare('SELECT id FROM ledger_accounts WHERE user_id = ? AND code = ? AND currency = ?').get(userId, 'pot:' + id, cur);
  ctx.db.prepare('UPDATE ledger_accounts SET name = ? WHERE id = ?').run(clean.slice(0, 60), account.id);
  return potView(ctx, userId, id);
}

function potRows(ctx, userId) {
  const pots = ctx.db.prepare(`
    SELECT id, user_id, name, purpose, currency, CAST(target_amount AS TEXT) AS target_amount, created_at, closed_at
    FROM ledger_pots
    WHERE user_id = ?
    ORDER BY created_at DESC
  `).all(userId);
  const postings = ctx.db.prepare(`
    SELECT a.pot_id, p.side, CAST(p.amount AS TEXT) AS amount
    FROM ledger_postings p
    JOIN ledger_accounts a ON a.id = p.account_id
    WHERE a.user_id = ? AND a.pot_id IS NOT NULL
  `).all(userId);
  const sums = new Map();
  for (const p of postings) {
    let s = sums.get(p.pot_id);
    if (!s) { s = { debits: 0n, credits: 0n }; sums.set(p.pot_id, s); }
    const amt = BigInt(p.amount);
    if (p.side === 'debit') s.debits += amt;
    else s.credits += amt;
  }
  return pots.map((pot) => {
    const s = sums.get(pot.id) || { debits: 0n, credits: 0n };
    return { ...pot, debits: s.debits, credits: s.credits };
  });
}

function potShape(row) {
  const balanceBig = row.debits - row.credits;
  const targetBig = row.target_amount != null ? BigInt(row.target_amount) : null;
  let progress = null;
  if (targetBig != null && targetBig > 0n) {
    if (balanceBig <= 0n) progress = 0;
    else progress = Math.min(100, Number((balanceBig * 200n + targetBig) / (2n * targetBig)));
  }
  return {
    id: row.id, name: row.name, purpose: row.purpose, currency: row.currency,
    targetAmount: targetBig != null ? toOut(targetBig) : null,
    balance: toOut(balanceBig),
    closed: !!row.closed_at,
    progress,
    createdAt: row.created_at,
  };
}

function potView(ctx, userId, potId) {
  const row = potRows(ctx, userId).find((r) => r.id === potId);
  if (!row) throw new LedgerError('not_found', 'That pot was not found.', 404);
  return potShape(row);
}

function listPots(ctx, userId) {
  const rows = potRows(ctx, userId).filter((r) => !r.closed_at);
  const pots = rows.map(potShape);
  const currency = pots.length ? pots[0].currency : 'USD';
  const totalBig = rows.filter((r) => r.currency === currency).reduce((a, r) => a + (r.debits - r.credits), 0n);
  return { pots, total: toOut(totalBig), currency };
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
  const row = potRows(ctx, userId).find((r) => r.id === potId);
  if (!row) throw new LedgerError('not_found', 'That pot was not found.', 404);
  if (row.debits - row.credits !== 0n) throw new LedgerError('pot_not_empty', 'Move the money out of the pot before closing it.', 409);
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
  if (String(fromCode).startsWith('pot:') && balanceOfBig(ctx, userId, fromCode, currency) < units) {
    throw new LedgerError('insufficient_pot', 'That pot does not hold enough.', 409);
  }
  /* a pot is a label on money the person holds, and some of that money arrived outside DOVI.
     When the wallet account cannot cover the move, the source is booked as external funding so the
     label still works and the books still balance. */
  const isPot = String(fromCode).startsWith('pot:') || String(toCode).startsWith('pot:');
  let source = fromCode;
  if (isPot && !String(fromCode).startsWith('pot:') && balanceOfBig(ctx, userId, fromCode, currency) < units) source = 'external';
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
  const usd = toUnits(usdcMicro);
  const ngn = ngnKobo == null ? 0n : toNonNegUnits(ngnKobo);
  return post(ctx, {
    userId, kind: 'naira_buy',
    description: 'Naira paid in and converted, ' + ngn.toString() + ' kobo',
    ref,
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: usd },
      { code: 'external', currency: 'USD', side: 'credit', amount: usd },
    ],
  });
}

function bookNairaSell(ctx, { userId, ref, ngnKobo, usdcMicro }) {
  if (!userId) return null;
  const usd = toUnits(usdcMicro);
  const ngn = ngnKobo == null ? 0n : toNonNegUnits(ngnKobo);
  return post(ctx, {
    userId, kind: 'naira_sell',
    description: 'USDC paid out as naira, ' + ngn.toString() + ' kobo',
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
  const ngn = toUnits(ngnKobo);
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
  const usd = toUnits(amountMicro);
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
  const gross = toUnits(grossMicro);
  const net = toUnits(netMicro);
  const fee = gross - net;
  const postings = [{ code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: net }];
  postings.push({ code: 'revenue_sales', currency: 'USD', side: 'credit', amount: gross });
  if (fee > 0n) postings.push({ code: 'expense_fees', currency: 'USD', side: 'debit', amount: fee });
  if (fee < 0n) postings.push({ code: 'expense_fees', currency: 'USD', side: 'credit', amount: -fee });
  return post(ctx, { userId, kind: 'invoice_paid', description: 'Invoice settled with a rail fee', ref, postings });
}

/* claim escrow: funding holds the sender's USDC in the contract, a claim spends it, a return puts it back */
function bookClaimFunded(ctx, { userId, ref, amountMicro, feeMicro }) {
  if (!userId) return null;
  const amount = toUnits(amountMicro);
  const fee = feeMicro == null ? 0n : toNonNegUnits(feeMicro);
  const postings = [
    { code: 'escrow_usdc', currency: 'USD', side: 'debit', amount },
    { code: 'wallet_usdc', currency: 'USD', side: 'credit', amount: amount + fee },
  ];
  if (fee > 0n) postings.push({ code: 'expense_fees', currency: 'USD', side: 'debit', amount: fee });
  return post(ctx, { userId, kind: 'claim_funded', description: 'Payment locked in escrow', ref, postings });
}

function bookClaimSpent(ctx, { userId, ref, amountMicro }) {
  if (!userId) return null;
  const amount = toUnits(amountMicro);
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
  const amount = toUnits(amountMicro);
  const fee = feeMicro == null ? 0n : toNonNegUnits(feeMicro);
  const postings = [
    { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: amount + fee },
    { code: 'escrow_usdc', currency: 'USD', side: 'credit', amount },
  ];
  if (fee > 0n) postings.push({ code: 'expense_fees', currency: 'USD', side: 'credit', amount: fee });
  return post(ctx, {
    userId, kind: 'claim_returned', description: 'Payment taken back', ref, postings,
  });
}

function bookClaimReceived(ctx, { userId, ref, amountMicro }) {
  if (!userId) return null;
  const amount = toUnits(amountMicro);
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
  const usd = toUnits(amountMicro);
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
  const usd = toUnits(usdcMicro);
  const ngn = ngnKobo == null ? 0n : toNonNegUnits(ngnKobo);
  const postings = [{ code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: usd }, { code: 'external', currency: 'USD', side: 'credit', amount: usd }];
  if (ngn > 0n) postings.push({ code: 'external', currency: 'NGN', side: 'debit', amount: ngn }, { code: 'cash_ngn', currency: 'NGN', side: 'credit', amount: ngn });
  return post(ctx, { userId, kind: 'sweep', description: 'Idle naira swept to USDC', ref, postings });
}

function bookFee(ctx, { userId, ref, amountMicro, currency = 'USD' }) {
  if (!userId) return null;
  const units = toUnits(amountMicro);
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
