'use strict';
/* naira rail: pay naira, receive USDC in DOVI (buy), and send USDC to a Nigerian bank account as naira (sell).
   The fiat leg runs through Kora, or through a built-in simulator on the test network when no Kora key is set.
   The USDC leg is the executor treasury wallet. On a test key nothing real moves. */
const { encodeFunctionData, getAddress } = require('viem');
const { randomBytes } = require('node:crypto');
const { getAddress: userAddress } = require('./identity');
const { formatUsd } = require('./money');
const { audit } = require('./audit');
const { ngnQuote } = require('./fx');
const ledger = require('./ledger');
const { tx } = require('./db');

class NairaError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'NairaError'; this.code = code; this.status = status; }
}

const TRANSFER_ABI = [{ type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] }];
const FEE_BPS = 100;
const MIN_KOBO = 100000n;
const MAX_KOBO = 200000000n;
const MIN_USDC_MICRO = 1000000n;
const MAX_BUY_USDC_MICRO = 500000000n;
const MAX_OPEN = 3;
const MAX_PER_DAY = 10;
const BUY_WINDOW_MS = 30 * 60 * 1000;
const SIM_PAYOUT_MS = 15 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const TSQ_BACKOFF_MS = [60000, 5 * 60000, 15 * 60000, 3600000, 4 * 3600000, 12 * 3600000, 24 * 3600000];
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newId = () => 'n_' + randomBytes(7).toString('hex');
const kobo = (n) => BigInt(n);
const ngnText = (k) => { const v = BigInt(k); return '₦' + (v / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + String(v % 100n).padStart(2, '0'); };

const { BANKS, bankName } = require('./banks');

function activeRailProvider(ctx) {
  const env = ctx.env || {};
  const preferred = env.DOVI_RAIL_PROVIDER;
  if (preferred === 'nuvion' && ctx.nuvion) return ctx.nuvion;
  if (preferred === 'providus' && ctx.providus) return ctx.providus;
  if (preferred === 'brails' && ctx.brails) return ctx.brails;
  if (preferred === 'kora' && ctx.kora) return ctx.kora;
  if (preferred === 'switch' && ctx.switchRail) return ctx.switchRail;
  if (ctx.nuvion) return ctx.nuvion;
  if (ctx.providus) return ctx.providus;
  if (ctx.brails) return ctx.brails;
  if (ctx.kora) return ctx.kora;
  if (ctx.switchRail) return ctx.switchRail;
  return null;
}

/* payouts and collections can sit on different partners: Nuvion pays out, Kora collects in naira */
/* collections need per order virtual accounts. Nuvion provisions one account detail per account, so
   naira collection stays on whichever partner does per order accounts. */
function collectionProvider(ctx) {
  const env = ctx.env || {};
  const preferred = env.DOVI_COLLECT_PROVIDER;
  if (preferred) { const p = getRailById(ctx, preferred); if (p && p.initCharge) return p; }
  const p = activeRailProvider(ctx);
  return p && p.initCharge ? p : null;
}

function payoutProvider(ctx) {
  const env = ctx.env || {};
  const preferred = env.DOVI_PAYOUT_PROVIDER;
  if (preferred) { const p = getRailById(ctx, preferred); if (p) return p; }
  return activeRailProvider(ctx);
}

function getRailById(ctx, id) {
  if (id === 'nuvion') return ctx.nuvion;
  if (id === 'providus') return ctx.providus;
  if (id === 'brails') return ctx.brails;
  if (id === 'kora') return ctx.kora;
  if (id === 'switch') return ctx.switchRail;
  return null;
}

/* bank name resolution requires a provider that implements resolve(); Nuvion is payout-only so fall back to Kora/other capable rails */
function resolveProvider(ctx) {
  const env = ctx.env || {};
  const preferred = env.DOVI_RESOLVE_PROVIDER;
  if (preferred) {
    const p = getRailById(ctx, preferred);
    if (p && typeof p.resolve === 'function') return p;
  }
  for (const cand of [payoutProvider(ctx), collectionProvider(ctx), ctx.kora, ctx.providus, ctx.brails, ctx.nuvion]) {
    if (cand && typeof cand.resolve === 'function') return cand;
  }
  return null;
}

function policyLimits(ctx) {
  const env = ctx.env || {};
  const intOr = (k, def) => (env[k] && /^\d+$/.test(String(env[k])) ? BigInt(env[k]) : def);
  const feeBpsRaw = env.DOVI_NAIRA_FEE_BPS && /^\d+$/.test(String(env.DOVI_NAIRA_FEE_BPS)) ? Number(env.DOVI_NAIRA_FEE_BPS) : FEE_BPS;
  return {
    feeBps: Math.min(150, Math.max(0, feeBpsRaw)),
    minKobo: intOr('DOVI_NAIRA_MIN_KOBO', MIN_KOBO),
    maxKobo: intOr('DOVI_NAIRA_MAX_KOBO', MAX_KOBO),
    minUsdcMicro: intOr('DOVI_NAIRA_MIN_USDC_MICRO', MIN_USDC_MICRO),
    maxBuyUsdcMicro: intOr('DOVI_NAIRA_MAX_BUY_USDC_MICRO', MAX_BUY_USDC_MICRO),
    maxOpen: env.DOVI_NAIRA_MAX_OPEN && /^\d+$/.test(String(env.DOVI_NAIRA_MAX_OPEN)) ? Number(env.DOVI_NAIRA_MAX_OPEN) : MAX_OPEN,
    maxPerDay: env.DOVI_NAIRA_MAX_PER_DAY && /^\d+$/.test(String(env.DOVI_NAIRA_MAX_PER_DAY)) ? Number(env.DOVI_NAIRA_MAX_PER_DAY) : MAX_PER_DAY,
  };
}

function rail(ctx) {
  const env = ctx.env || {};
  if (env.DOVI_NAIRA !== '1' || !ctx.executor) return null;
  const p = activeRailProvider(ctx);
  const testnet = !!(ctx.cfg && ctx.cfg.base && ctx.cfg.base.testnet);
  if (p) {
    if (!p.test && env.DOVI_NAIRA_LIVE !== '1') return null;
    /* a sandbox key never runs against mainnet USDC: its charges auto-complete with no real naira,
       so a buy would credit real USDC and a sell would take real USDC for a fake payout */
    if (p.test && !testnet) return null;
    const id = p.id || (p === ctx.kora ? 'kora' : p === ctx.nuvion ? 'nuvion' : p === ctx.providus ? 'providus' : p === ctx.brails ? 'brails' : 'kora');
    return { id, simulated: !!p.test, provider: p };
  }
  if (testnet) return { id: 'sim', simulated: true };
  return null;
}
/* true when an order was paid through a sandbox or simulator but the app now settles on mainnet */
function testPaymentOnMainnet(ctx, o) {
  if (ctx.cfg && ctx.cfg.base && ctx.cfg.base.testnet) return false;
  if (o.rail === 'sim') return true;
  try { const pay = JSON.parse(o.pay_json || 'null'); if (pay && pay.simulated) return true; } catch { return true; }
  const p = getRailById(ctx, o.rail);
  return !!(p && p.test);
}

function parseNgn(text) {
  const t = String(text == null ? '' : text).trim().replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) throw new NairaError('bad_amount', 'Enter an amount in naira like 5000 or 5000.50.');
  const [w, f = ''] = t.split('.');
  return BigInt(w) * 100n + BigInt((f + '00').slice(0, 2));
}

/* The rate has to be the one the rail will settle at, not the market one.

   Our own reader is a parallel P2P median and a bank rail pays an interbank price. At the time of
   writing those were 1493 and 1375 on the same dollar: quoting a seller the market rate and settling
   with the rail loses about seven percent, and the one percent fee cannot cover it. So the rail that
   will move the money is asked first, and the market number is only the fallback and the sanity
   bound: a rail quoting wildly away from market is refused rather than filled.

   Direction matters and is not a detail. Offramp wants the MOST naira per dollar, onramp wants the
   FEWEST, so the same number is good on one side and bad on the other. */
function driftBps(ctx) {
  const v = Number((ctx.env || {}).DOVI_FX_MAX_DRIFT_BPS);
  return Number.isFinite(v) && v > 0 ? v : 800;
}

async function railRate(ctx, side) {
  const p = side === 'buy' ? collectionProvider(ctx) : payoutProvider(ctx);
  if (!p || typeof p.rate !== 'function') return null;
  try {
    const r = await p.rate({ direction: side === 'buy' ? 'ONRAMP' : 'OFFRAMP' });
    const rate = Number(r && r.rate);
    return rate > 0 ? rate : null;
  } catch (e) { return null; }
}

async function quoteFor(ctx, side, amount, lockedRateMilli = null, feeBpsOverride = null) {
  let rateMilli;
  let basis = 'lock';
  if (lockedRateMilli) rateMilli = BigInt(lockedRateMilli);
  else {
    const fx = await ngnQuote(ctx);
    const rail = await railRate(ctx, side);
    if (rail && fx.available) {
      const drift = Math.abs(rail - fx.rate) / fx.rate * 10000;
      if (drift > driftBps(ctx)) throw new NairaError('rate_off_market', 'The bank rate is ' + (drift / 100).toFixed(1) + ' percent away from the market right now. Try again in a moment.', 503);
    }
    if (rail) { rateMilli = BigInt(Math.round(rail * 1000)); basis = 'rail'; }
    else if (fx.available) { rateMilli = BigInt(Math.round(fx.rate * 1000)); basis = 'market'; }
    else throw new NairaError('rate_unavailable', 'The naira rate is not available right now. Try again in a moment.', 503);
  }
  const fee = BigInt(feeBpsOverride == null ? policyLimits(ctx).feeBps : feeBpsOverride);
  if (side === 'buy') { const raw = (amount * 10000000n / rateMilli) * (10000n - fee) / 10000n; return { rateMilli, basis, usdcMicro: raw / 10000n * 10000n, ngnKobo: amount, feeBps: Number(fee) }; }
  return { rateMilli, basis, ngnKobo: (amount * rateMilli / 10000000n) * (10000n - fee) / 10000n, usdcMicro: amount, feeBps: Number(fee) };
}

/* Converts a target NGN kobo payout into the USDC micro-amount to collect (ceiling division, grossed up for feeBps). */
async function quoteSellFromNgn(ctx, targetKobo, feeBpsOverride = null) {
  const k = BigInt(targetKobo);
  if (k <= 0n) throw new NairaError('bad_amount', 'Enter a valid amount.');
  const probe = await quoteFor(ctx, 'sell', MIN_USDC_MICRO, null, feeBpsOverride);
  const fee = BigInt(probe.feeBps);
  const denom = probe.rateMilli * (10000n - fee);
  const num = k * 10000000n * 10000n;
  const usdcMicro = (num + denom - 1n) / denom;
  return { rateMilli: probe.rateMilli, basis: probe.basis, ngnKobo: k, usdcMicro, feeBps: probe.feeBps };
}

async function options(ctx) {
  const r = rail(ctx);
  const lim = policyLimits(ctx);
  const out = { available: !!r, simulated: r ? r.simulated : false, rail: r ? r.id : null, feeBps: lim.feeBps, minNgnKobo: lim.minKobo.toString(), maxNgnKobo: lim.maxKobo.toString(), minUsdcMicro: lim.minUsdcMicro.toString(), banks: BANKS.map((b) => ({ code: b.code, name: b.name, words: b.words })) };
  if (r) { const fx = await ngnQuote(ctx); out.rate = fx.available ? fx.rate : null; }
  return out;
}

/* looks up the account holder name. Test mode only knows a few sandbox accounts, so a miss there is not an error. */
async function lookupName(ctx, code, acct) {
  const p = resolveProvider(ctx);
  if (!p) return { found: false, simulated: true };
  try {
    const r = await p.resolve({ bank: code, account: acct });
    return r && r.accountName ? { found: true, accountName: r.accountName, simulated: p.test } : { found: false, simulated: p.test };
  } catch (e) {
    if (e && e.unknown) return { found: false, down: true, simulated: p.test };
    return { found: false, simulated: p.test };
  }
}

async function resolveAccount(ctx, { bankCode, accountNumber }) {
  if (!rail(ctx)) throw new NairaError('unavailable', 'Naira is not switched on yet.', 409);
  const code = String(bankCode || ''); const acct = String(accountNumber || '').replace(/\s/g, '');
  if (!bankName(code)) throw new NairaError('bad_bank', 'Choose your bank.');
  if (!/^\d{10}$/.test(acct)) throw new NairaError('bad_account', 'Enter your 10 digit account number.');
  const r = await lookupName(ctx, code, acct);
  return { found: r.found, accountName: r.found ? r.accountName : null, lookupDown: !!r.down, simulated: !!r.simulated };
}

function guardLimits(ctx, userId) {
  const t = nowMs(ctx);
  const lim = policyLimits(ctx);
  const open = ctx.db.prepare("SELECT COUNT(*) n FROM naira_orders WHERE user_id = ? AND (status IN ('awaiting_payment','processing','crediting') OR (status = 'prepared' AND (expires_at IS NULL OR expires_at > ?)))").get(userId, t).n;
  if (open >= lim.maxOpen) throw new NairaError('too_many_open', 'You have ' + lim.maxOpen + ' naira orders in progress. Finish or wait for them first.', 409);
  const day = ctx.db.prepare("SELECT COUNT(*) n FROM naira_orders WHERE user_id = ? AND created_at > ? AND status <> 'expired'").get(userId, t - DAY_MS).n;
  if (day >= lim.maxPerDay) throw new NairaError('daily_limit', 'You reached today\'s limit of ' + lim.maxPerDay + ' naira orders. Try again tomorrow.', 429);
}

function view(o) {
  const pay = o.pay_json ? JSON.parse(o.pay_json) : null;
  const bank = o.bank_json ? JSON.parse(o.bank_json) : null;
  return {
    id: o.id, side: o.side, status: o.status, detail: o.detail || null, simulated: o.rail === 'sim' || !!(pay && pay.simulated) || !!(bank && bank.simulated),
    ngnKobo: o.ngn_kobo, usdcMicro: o.usdc_micro, rateMilli: o.rate_milli, feeBps: o.fee_bps,
    pay: pay ? { bankName: pay.bankName, accountNumber: pay.accountNumber, accountName: pay.accountName, amountExpectedKobo: pay.amountExpectedKobo, expiresAt: pay.expiresAt, simulated: !!pay.simulated } : null,
    bank: bank ? { bankName: bank.bankName, last4: bank.accountNumber.slice(-4), accountName: bank.accountName, nameResolved: !!bank.nameResolved } : null,
    txHash: o.tx_hash || null, refundTx: o.refund_tx || null, expiresAt: o.expires_at || null, createdAt: o.created_at, updatedAt: o.updated_at,
  };
}

const load = (ctx, id) => ctx.db.prepare('SELECT * FROM naira_orders WHERE id = ?').get(id);
const setStatus = (ctx, id, status, detail = null, extra = {}) => {
  const cols = ['status = ?', 'detail = ?', 'updated_at = ?']; const args = [status, detail, nowMs(ctx)];
  for (const [k, v] of Object.entries(extra)) { cols.push(k + ' = ?'); args.push(v); }
  ctx.db.prepare('UPDATE naira_orders SET ' + cols.join(', ') + ' WHERE id = ?').run(...args, id);
};
const needsAttention = (ctx, o, detail) => {
  setStatus(ctx, o.id, 'needs_attention', detail);
  audit(ctx.db, { actor: 'system', action: 'naira.needs_attention', subject: o.id, data: { detail } });
  if (!ctx.notify) return;
  const sell = o.side === 'sell';
  const body = {
    underpaid: 'The amount received was short, so it was not completed.',
    credit_stuck: 'It is taking longer than expected. Check Activity before you try again.',
    credit_failed: 'It could not be added to your account.',
    credit_unconfirmed: 'It may still arrive. Check Activity before you try again.',
    refund_failed: 'The return could not be sent yet.',
    refund_unconfirmed: 'The return may still arrive. Check Activity before you try again.',
    payout_unknown: 'The cash out did not confirm. Check Activity before you try again.',
  }[detail] || 'Check Activity before you try again.';
  try { ctx.notify(o.user_id, { type: 'send_failed', ref: o.id, title: sell ? 'A cash out needs attention' : 'A naira payment needs attention', privateTitle: sell ? 'A cash out needs attention' : 'A payment needs attention', body, amountMicro: o.usdc_micro, action: { label: 'View', href: '/app#activity' } }); } catch { /* the order is already flagged */ }
};

/* buy: pay naira into a single-use account, get USDC */
async function buyStart(ctx, { userId, amountNgn, invoiceCode = null, quoteId = null }) {
  const r = rail(ctx); if (!r) throw new NairaError('unavailable', 'Naira is not switched on yet.', 409);
  const lim = policyLimits(ctx);
  const amount = parseNgn(amountNgn);
  if (amount < lim.minKobo || amount > lim.maxKobo) throw new NairaError('amount_range', 'Pay between ' + ngnText(lim.minKobo).replace('.00', '') + ' and ' + ngnText(lim.maxKobo).replace('.00', '') + ' per order.');
  if (!userAddress(ctx.db, userId, 'base')) throw new NairaError('no_wallet', 'Your wallet is still being created. Try again in a moment.', 409);
  guardLimits(ctx, userId);
  const locked = quoteId ? require('./rates').consume(ctx, { userId, quoteId, side: 'buy' }) : null;
  const q = await quoteFor(ctx, 'buy', amount, locked ? locked.rateMilli : null, lim.feeBps);
  if (q.usdcMicro > lim.maxBuyUsdcMicro) throw new NairaError('amount_range', 'That is more than ' + formatUsd(lim.maxBuyUsdcMicro) + ' of USDC for one order. Try a smaller amount.');
  const dayCap = BigInt(ctx.env && ctx.env.DOVI_NAIRA_DAY_MICRO || '2000000000');
  const used = BigInt(ctx.db.prepare("SELECT COALESCE(SUM(CAST(usdc_micro AS INTEGER)), 0) n FROM naira_orders WHERE side = 'buy' AND status IN ('awaiting_payment','crediting','completed') AND created_at > ?").get(nowMs(ctx) - DAY_MS).n);
  if (used + q.usdcMicro > dayCap) throw new NairaError('capacity', 'Naira orders are at their daily limit across DOVI. Try again tomorrow.', 429);
  const id = newId(); const t = nowMs(ctx);
  let pay;
  const p = collectionProvider(ctx);
  if (!p && !r.simulated) throw new NairaError('no_collection', 'Naira collection needs a partner with per order virtual accounts. Set DOVI_COLLECT_PROVIDER.', 409);
  if (p) {
    const email = (ctx.env && ctx.env.DOVI_NAIRA_EMAIL) || 'naira@dovi.finance';
    let c;
    try { c = await p.initCharge({ reference: id, amountKobo: amount, name: 'DOVI user', email, autoComplete: true }); }
    catch (e) { throw new NairaError('provider_down', 'The naira partner could not set up a payment account. Try again in a moment.', 502); }
    pay = { ...c.account, amountExpectedKobo: c.amountExpectedKobo, simulated: p.test };
  } else {
    const num = '9' + String(BigInt('0x' + id.slice(2)) % 1000000000n).padStart(9, '0');
    pay = { bankName: 'DOVI Test Bank', accountNumber: num, accountName: 'DOVI TEST NAIRA', amountExpectedKobo: amount.toString(), expiresAt: t + BUY_WINDOW_MS, simulated: true };
  }
  /* Store the collection rail id so refreshBuy polls the partner that issued this virtual account. */
  const orderRailId = p ? (p.id || r.id) : r.id;
  const expires = pay.expiresAt || t + BUY_WINDOW_MS;
  ctx.db.prepare('INSERT INTO naira_orders (id, user_id, side, rail, status, ngn_kobo, usdc_micro, rate_milli, fee_bps, pay_json, provider_ref, expires_at, invoice_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, 'buy', orderRailId, 'awaiting_payment', amount.toString(), q.usdcMicro.toString(), q.rateMilli.toString(), q.feeBps, JSON.stringify(pay), id, expires, invoiceCode ? String(invoiceCode) : null, t, t);
  audit(ctx.db, { actor: 'user:' + userId, action: 'naira.buy_start', subject: id, data: { rail: orderRailId, ngnKobo: amount.toString() } });
  return view(load(ctx, id));
}

function settleInvoice(ctx, o, txHash) {
  if (!o.invoice_code) return;
  try { require('./invoices').markPaid(ctx, { code: o.invoice_code, paymentRef: txHash || o.id, method: 'naira', book: false }); }
  catch (e) { console.error('[dovi] invoice settle', o.invoice_code, e && e.message); }
}

async function creditBuy(ctx, o) {
  if (testPaymentOnMainnet(ctx, o)) {
    const won = ctx.db.prepare("UPDATE naira_orders SET status = 'failed', detail = 'test_payment_not_credited', updated_at = ? WHERE id = ? AND status = 'awaiting_payment'").run(nowMs(ctx), o.id);
    if (Number(won.changes)) audit(ctx.db, { actor: 'system', action: 'naira.test_payment_refused', subject: o.id, data: { rail: o.rail } });
    return;
  }
  const to = userAddress(ctx.db, o.user_id, 'base');
  const won = ctx.db.prepare("UPDATE naira_orders SET status = 'crediting', updated_at = ? WHERE id = ? AND status = 'awaiting_payment'").run(nowMs(ctx), o.id);
  if (!Number(won.changes)) return;
  const hold = !!(o.invoice_code && ctx.env && ctx.env.DOVI_HOLD_INVOICE_NAIRA === '1');
  if (hold) {
    setStatus(ctx, o.id, 'held', 'held_for_sweep');
    ledger.tryBook(ctx, 'naira held', () => ledger.bookNairaCollected(ctx, { userId: o.user_id, ref: o.id, ngnKobo: o.ngn_kobo }));
    settleInvoice(ctx, o, null);
    if (ctx.notify) ctx.notify(o.user_id, { type: 'send_confirmed', title: 'Invoice paid in naira', privateTitle: 'Your invoice was paid', body: 'The naira is held and your sweep rule moves it to USDC.', amountMicro: o.usdc_micro, action: { label: 'View', href: '/app#activity' } });
    audit(ctx.db, { actor: 'system', action: 'naira.buy_held', subject: o.id, data: { invoiceCode: o.invoice_code } });
    return;
  }
  try {
    const t = await ctx.executor.sendUsdc({ to, amountMicro: o.usdc_micro });
    setStatus(ctx, o.id, 'completed', null, { tx_hash: t.txHash });
    ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(o.user_id, 'topup', t.txHash, 'Naira', o.usdc_micro, 'done', nowMs(ctx));
    if (o.invoice_code) {
      const inv = require('./invoices').getInvoice(ctx, o.invoice_code);
      const gross = inv ? inv.amountMicro : o.usdc_micro;
      ledger.tryBook(ctx, 'invoice paid', () => ledger.bookInvoiceSettled(ctx, { userId: o.user_id, ref: o.invoice_code, grossMicro: gross, netMicro: o.usdc_micro }));
      settleInvoice(ctx, o, t.txHash);
    } else {
      ledger.tryBook(ctx, 'naira buy', () => ledger.bookNairaBuy(ctx, { userId: o.user_id, ref: o.id, ngnKobo: o.ngn_kobo, usdcMicro: o.usdc_micro }));
    }
    if (ctx.notify) ctx.notify(o.user_id, { type: 'send_confirmed', title: 'Added ' + formatUsd(BigInt(o.usdc_micro)), privateTitle: 'Your naira payment arrived', body: 'Your naira payment arrived as USDC in your DOVI account.', amountMicro: o.usdc_micro, action: { label: 'View', href: '/app#activity' } });
    audit(ctx.db, { actor: 'system', action: 'naira.buy_completed', subject: o.id, data: { txHash: t.txHash } });
  } catch (e) { needsAttention(ctx, o, e && e.broadcast ? 'credit_unconfirmed' : 'credit_failed'); }
}

async function refreshBuy(ctx, o) {
  if (o.status === 'crediting') { if (nowMs(ctx) - o.updated_at > 5 * 60 * 1000) needsAttention(ctx, o, 'credit_stuck'); return; }
  if (o.status !== 'awaiting_payment') return;
  const byId = getRailById(ctx, o.rail);
  const p = (byId && typeof byId.getCharge === 'function') ? byId : collectionProvider(ctx);
  if (p && typeof p.getCharge === 'function') {
    let c; try { c = await p.getCharge(o.provider_ref); } catch { return; }
    if (c.status === 'success') {
      if (BigInt(c.amountPaidKobo) < BigInt(o.ngn_kobo)) return needsAttention(ctx, o, 'underpaid');
      return creditBuy(ctx, o);
    }
    if (c.status === 'failed') return setStatus(ctx, o.id, 'failed', 'payment_failed');
  }
  if (nowMs(ctx) > o.expires_at) setStatus(ctx, o.id, 'expired');
}

/* simulator only: marks the test payment as received */
async function buyTestPaid(ctx, { userId, id }) {
  const o = load(ctx, id);
  if (!o || o.user_id !== userId) throw new NairaError('not_found', 'That order was not found.', 404);
  if (o.rail !== 'sim' || !ctx.cfg.base.testnet) throw new NairaError('not_simulated', 'This order is paid by bank transfer.', 409);
  if (o.status === 'awaiting_payment' && nowMs(ctx) > o.expires_at) { setStatus(ctx, o.id, 'expired'); return view(load(ctx, id)); }
  if (o.status === 'awaiting_payment') await creditBuy(ctx, o);
  return view(load(ctx, id));
}

/* sell: send USDC to DOVI, receive naira in a bank account */
async function sellPrepare(ctx, { userId, amountMicro, bank, quoteId = null, idempotencyKey = null }) {
  const r = rail(ctx); if (!r) throw new NairaError('unavailable', 'Naira is not switched on yet.', 409);
  const idem = idempotencyKey ? String(idempotencyKey).trim().slice(0, 80) : null;
  if (idem) {
    const dup = ctx.db.prepare("SELECT * FROM naira_orders WHERE user_id = ? AND idempotency_key = ? AND side = 'sell'").get(userId, idem);
    if (dup) {
      const b = dup.bank_json ? JSON.parse(dup.bank_json) : {};
      return {
        orderId: dup.id, simulated: dup.rail === 'sim' || !!b.simulated, ngnKobo: dup.ngn_kobo, usdcMicro: dup.usdc_micro,
        tx: { to: ctx.cfg.base.usdc, value: '0', data: encodeFunctionData({ abi: TRANSFER_ABI, functionName: 'transfer', args: [dup.deposit_address, BigInt(dup.usdc_micro)] }) },
        preview: { lines: [{ label: 'You send', value: formatUsd(BigInt(dup.usdc_micro)) }, { label: 'Rate', value: '₦' + (Number(dup.rate_milli) / 1000).toFixed(2) + ' per $1' }, { label: 'Fee', value: (dup.fee_bps / 100).toFixed(1) + '%' }, { label: 'Bank', value: (b.bankName || '') + ' ending ' + String(b.accountNumber || '').slice(-4) }, { label: 'Account name', value: b.accountName || '' }, { label: 'You receive', value: ngnText(dup.ngn_kobo) }],
          note: (dup.rail === 'sim' || b.simulated) ? 'Test mode: no real naira reaches a bank yet. Confirm your amount carefully before sending USDC on Base.' : 'The naira goes to this bank account. Make sure the details are right, because a wrong account cannot be reversed by DOVI.' },
      };
    }
  }
  const lim = policyLimits(ctx);
  let amount; try { amount = BigInt(amountMicro); } catch { throw new NairaError('bad_amount', 'Enter a valid amount.'); }
  if (amount < lim.minUsdcMicro) throw new NairaError('below_minimum', 'The minimum is ' + formatUsd(lim.minUsdcMicro) + '.');
  const code = String(bank && bank.bankCode || ''); const name = bankName(code);
  const acct = String(bank && bank.accountNumber || '').replace(/\s/g, '');
  const holder = String(bank && bank.accountName || '').trim().replace(/\s+/g, ' ');
  if (!name) throw new NairaError('bad_bank', 'Choose your bank.');
  if (!/^\d{10}$/.test(acct)) throw new NairaError('bad_account', 'Enter your 10 digit account number.');
  const from = userAddress(ctx.db, userId, 'base');
  if (!from) throw new NairaError('no_wallet', 'Your wallet is still being created. Try again in a moment.', 409);
  guardLimits(ctx, userId);
  const ratesMod = require('./rates');
  let lockedRateMilli = null;
  if (quoteId) {
    const qRow = ctx.db.prepare('SELECT rate_milli, side, expires_at, used_at, user_id FROM rate_quotes WHERE id = ?').get(String(quoteId));
    if (qRow && (!qRow.user_id || qRow.user_id === userId) && qRow.side === 'sell' && !qRow.used_at && Number(qRow.expires_at) > nowMs(ctx)) {
      lockedRateMilli = qRow.rate_milli;
    } else {
      ratesMod.consume(ctx, { userId, quoteId, side: 'sell' });
    }
  }
  const q = await quoteFor(ctx, 'sell', amount, lockedRateMilli, lim.feeBps);
  try { require('./limits').checkFiatPayoutAccess(ctx.db, ctx.env, userId, q.ngnKobo); }
  catch (e) { throw new NairaError(e.code || 'kyc_required', e.message || 'Verification required for bank payouts.', e.status || 403); }
  try { await require('./rails').checkLimits(ctx, { totalKobo: q.ngnKobo, userId }); }
  catch (e) { if (e instanceof NairaError) throw e; throw new NairaError(e.code || 'rail_limits', e.message || 'That amount is outside the rail limits.', e.status || 409); }
  if (q.ngnKobo < lim.minKobo || q.ngnKobo > lim.maxKobo) throw new NairaError('amount_range', 'That converts to ' + ngnText(q.ngnKobo) + '. Cash out between ' + ngnText(lim.minKobo).replace('.00', '') + ' and ' + ngnText(lim.maxKobo).replace('.00', '') + ' per order.');
  const bal = await (ctx.chain || ctx.reader).usdcBalance(from);
  if (BigInt(bal) < amount) throw new NairaError('insufficient', 'You have ' + formatUsd(bal) + ' available.', 409);
  const p = payoutProvider(ctx) || r.provider;
  const sellRailId = p ? (p.id || r.id) : r.id;
  const resProv = resolveProvider(ctx);
  const live = p && !p.test;
  const looked = await lookupName(ctx, code, acct);
  let resolvedName = holder;
  if (looked.found) resolvedName = looked.accountName;
  else if (!live && !/^[\p{L} .'-]{2,80}$/u.test(holder)) throw new NairaError('bad_name', 'Enter the account name exactly as the bank shows it.');
  else if (live && resProv) throw new NairaError('account_not_found', looked.down ? 'We could not check that bank account right now. Try again in a moment.' : 'We could not verify that bank account. Check the bank and number.', looked.down ? 502 : 400);
  else if (live && !/^[\p{L} .'-]{2,80}$/u.test(holder)) throw new NairaError('bad_name', 'Enter the account name exactly as the bank shows it.');
  if (quoteId) ratesMod.consume(ctx, { userId, quoteId, side: 'sell' });
  const deposit = getAddress(await ctx.executor.address());
  const id = newId(); const t = nowMs(ctx);
  const prepExpiresAt = t + 30 * 60 * 1000;
  // Whether the bank confirmed the name travels with the order, so the screen can say a name is
  // unverified rather than presenting a typed one as checked.
  const bankJson = JSON.stringify({ bankCode: code, bankName: name, accountNumber: acct, accountName: resolvedName, nameResolved: !!looked.found, simulated: r.simulated });
  ctx.db.prepare('INSERT INTO naira_orders (id, user_id, side, rail, status, ngn_kobo, usdc_micro, rate_milli, fee_bps, bank_json, deposit_address, provider_ref, idempotency_key, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, 'sell', sellRailId, 'prepared', q.ngnKobo.toString(), amount.toString(), q.rateMilli.toString(), q.feeBps, bankJson, deposit, id, idem, prepExpiresAt, t, t);
  audit(ctx.db, { actor: 'user:' + userId, action: 'naira.sell_prepare', subject: id, data: { rail: sellRailId, usdcMicro: amount.toString() } });
  return {
    orderId: id, simulated: r.simulated, ngnKobo: q.ngnKobo.toString(), usdcMicro: amount.toString(),
    tx: { to: ctx.cfg.base.usdc, value: '0', data: encodeFunctionData({ abi: TRANSFER_ABI, functionName: 'transfer', args: [deposit, amount] }) },
    preview: { lines: [{ label: 'You send', value: formatUsd(amount) }, { label: 'Rate', value: '₦' + (Number(q.rateMilli) / 1000).toFixed(2) + ' per $1' }, { label: 'Fee', value: (q.feeBps / 100).toFixed(1) + '%' }, { label: 'Bank', value: name + ' ending ' + acct.slice(-4) }, { label: 'Account name', value: resolvedName }, { label: 'You receive', value: ngnText(q.ngnKobo) }],
      note: r.simulated ? (ctx.cfg.base.testnet ? 'Test mode: no real naira moves. Your test USDC is sent and a simulated payout follows.' : 'Test mode: no real naira reaches a bank yet. Confirm your amount carefully before sending USDC on Base.') : 'The naira goes to this bank account. Make sure the details are right, because a wrong account cannot be reversed by DOVI.' },
  };
}

async function sellConfirm(ctx, { userId, id, txHash }) {
  const o = load(ctx, id);
  if (!o || o.user_id !== userId || o.side !== 'sell') throw new NairaError('not_found', 'That order was not found.', 404);
  if (o.status !== 'prepared') return view(o);
  const from = userAddress(ctx.db, userId, 'base');
  const target = o.deposit_address.toLowerCase();
  const isUsed = (h) => !!ctx.db.prepare('SELECT 1 FROM consumed_transfers WHERE tx_hash = ? AND NOT (kind = ? AND ref = ?)').get(String(h).toLowerCase(), 'naira_sell', id);
  if (txHash) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash))) throw new NairaError('bad_tx', 'That transaction id is not valid.');
    const t = await ctx.chain.getTransfer(txHash).catch(() => null);
    if (!t || t.status !== 'success') throw new NairaError('not_confirmed', 'The transfer is not confirmed on Base yet.', 409);
    const hit = (t.transfers || []).find((x) => x.token.toLowerCase() === ctx.cfg.base.usdc.toLowerCase() && x.to.toLowerCase() === target && BigInt(x.value) === BigInt(o.usdc_micro) && x.from.toLowerCase() === String(from).toLowerCase());
    if (!hit) throw new NairaError('mismatch', 'That transaction does not match this order.', 409);
  } else {
    const found = await ctx.chain.findTransfer({ from, to: o.deposit_address, value: BigInt(o.usdc_micro), notBeforeMs: o.created_at, isUsed }).catch(() => null);
    if (!found) throw new NairaError('not_confirmed', 'The transfer is not confirmed on Base yet.', 409);
    txHash = found.txHash;
  }
  const hashLower = String(txHash).toLowerCase();
  const consumed = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
  if (consumed && !(consumed.kind === 'naira_sell' && consumed.ref === id)) throw new NairaError('mismatch', 'That transaction already settled another operation.', 409);
  if (ctx.db.prepare('SELECT 1 FROM naira_orders WHERE lower(tx_hash) = ? AND id <> ?').get(hashLower, id)) throw new NairaError('mismatch', 'That transaction already settled another order.', 409);
  let wonChanges = 0;
  const now = nowMs(ctx);
  tx(ctx.db, () => {
    const won = ctx.db.prepare("UPDATE naira_orders SET status = 'processing', tx_hash = ?, payout_at = ?, updated_at = ? WHERE id = ? AND status = 'prepared'").run(txHash, now + SIM_PAYOUT_MS, now, id);
    wonChanges = Number(won.changes);
    if (!wonChanges) return;
    const ins = ctx.db.prepare('INSERT OR IGNORE INTO consumed_transfers (tx_hash, kind, ref, created_at) VALUES (?, ?, ?, ?)').run(hashLower, 'naira_sell', id, now);
    if (!Number(ins.changes)) {
      const existing = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
      if (!existing || existing.kind !== 'naira_sell' || existing.ref !== id) {
        throw new NairaError('mismatch', 'That transaction already settled another operation.', 409);
      }
    }
  });
  if (!wonChanges) return view(load(ctx, id));
  audit(ctx.db, { actor: 'user:' + userId, action: 'naira.sell_confirm', subject: id, data: { txHash } });
  const cur = load(ctx, id);
  const p = getRailById(ctx, cur.rail) || payoutProvider(ctx);
  if (p) {
    const b = JSON.parse(cur.bank_json);
    try { await require('./rails').pay(ctx, p, { reference: cur.provider_ref, amountKobo: BigInt(cur.ngn_kobo), bank: b.bankCode, account: b.accountNumber, name: b.accountName, email: (ctx.env && ctx.env.DOVI_NAIRA_EMAIL) || 'naira@dovi.finance' }); }
    catch (e) { if (e && e.unknown) setStatus(ctx, id, 'processing', 'payout_unconfirmed'); else await refundSell(ctx, cur, 'payout_rejected'); }
  }
  return view(load(ctx, id));
}

function finishSell(ctx, o, nibssSessionId = null) {
  const sess = nibssSessionId ? String(nibssSessionId).trim().slice(0, 80) : null;
  const won = ctx.db.prepare("UPDATE naira_orders SET status = 'completed', detail = NULL, nibss_session_id = COALESCE(?, nibss_session_id), next_poll_at = NULL, updated_at = ? WHERE id = ? AND status = 'processing'").run(sess, nowMs(ctx), o.id);
  if (!Number(won.changes)) return;
  const b = JSON.parse(o.bank_json);
  ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(o.user_id, 'withdraw', o.tx_hash || o.id, 'naira at ' + b.bankName + ' ' + b.accountNumber.slice(-4), o.usdc_micro, 'done', nowMs(ctx));
  if (ctx.notify) ctx.notify(o.user_id, { type: 'send_confirmed', title: 'Cashed out ' + ngnText(o.ngn_kobo), privateTitle: 'Your naira payout was sent', body: 'Naira is on its way to ' + b.bankName + ' ending ' + b.accountNumber.slice(-4) + '.', amountMicro: o.usdc_micro, action: { label: 'View', href: '/app#activity' } });
  ledger.tryBook(ctx, 'naira sell', () => ledger.bookNairaSell(ctx, { userId: o.user_id, ref: o.id, ngnKobo: o.ngn_kobo, usdcMicro: o.usdc_micro }));
  audit(ctx.db, { actor: 'system', action: 'naira.sell_completed', subject: o.id, data: sess ? { nibssSessionId: sess } : {} });
}

/* a payout the partner could not make sends the USDC back to the user, once */
async function refundSell(ctx, o, reason) {
  const to = userAddress(ctx.db, o.user_id, 'base');
  const won = ctx.db.prepare("UPDATE naira_orders SET status = 'refunding', detail = ?, updated_at = ? WHERE id = ? AND status IN ('processing','needs_attention')").run(reason, nowMs(ctx), o.id);
  if (!Number(won.changes)) return;
  try {
    const t = await ctx.executor.sendUsdc({ to, amountMicro: o.usdc_micro });
    setStatus(ctx, o.id, 'refunded', reason, { refund_tx: t.txHash });
    ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(o.user_id, 'topup', t.txHash, 'a returned cash out', o.usdc_micro, 'done', nowMs(ctx));
    if (ctx.notify) ctx.notify(o.user_id, { type: 'send_confirmed', title: 'Cash out returned ' + formatUsd(BigInt(o.usdc_micro)), privateTitle: 'Your cash out was returned', body: 'The naira payout could not be made, so your USDC is back in your DOVI account.', amountMicro: o.usdc_micro, action: { label: 'View', href: '/app#activity' } });
    audit(ctx.db, { actor: 'system', action: 'naira.sell_refunded', subject: o.id, data: { reason, txHash: t.txHash } });
  } catch (e) { needsAttention(ctx, o, e && e.broadcast ? 'refund_unconfirmed' : 'refund_failed'); }
}

/* returns the USDC of an order whose payout failed or was rejected and was left for a person */
async function refundFailedPayout(ctx, { id }) {
  const o = load(ctx, id);
  if (!o || o.side !== 'sell') throw new NairaError('not_found', 'That order was not found.', 404);
  if (o.status !== 'needs_attention' || !['payout_failed', 'payout_rejected'].includes(o.detail)) throw new NairaError('not_refundable', 'That order cannot be refunded this way.', 409);
  await refundSell(ctx, o, o.detail);
  return view(load(ctx, id));
}

function scheduleNextPoll(ctx, o) {
  const n = Number(o.poll_count || 0);
  const delay = TSQ_BACKOFF_MS[Math.min(n, TSQ_BACKOFF_MS.length - 1)];
  const t = nowMs(ctx);
  ctx.db.prepare('UPDATE naira_orders SET poll_count = poll_count + 1, next_poll_at = ?, updated_at = ? WHERE id = ?').run(t + delay, t, o.id);
}

async function refreshSell(ctx, o) {
  if (o.status !== 'processing') return;
  if (o.rail === 'sim') { if (nowMs(ctx) >= o.payout_at) finishSell(ctx, o); return; }
  const p = getRailById(ctx, o.rail) || payoutProvider(ctx);
  if (p) {
    let payout;
    try { payout = await require('./rails').payoutStatus(ctx, p, o.provider_ref); }
    catch (e) {
      if (!e.unknown && o.detail === 'payout_unconfirmed' && nowMs(ctx) - o.updated_at > 10 * 60 * 1000) { needsAttention(ctx, o, 'payout_unknown'); return; }
      if (nowMs(ctx) - o.created_at > DAY_MS) { needsAttention(ctx, o, 'manual_review_24h'); return; }
      scheduleNextPoll(ctx, o);
      return;
    }
    if (!payout) {
      if (nowMs(ctx) - o.created_at > DAY_MS) { needsAttention(ctx, o, 'manual_review_24h'); return; }
      scheduleNextPoll(ctx, o);
      return;
    }
    if (payout.status === 'success') return finishSell(ctx, o, payout.sessionId || payout.nibssSessionId || (payout.raw && (payout.raw.session_id || payout.raw.nibss_session_id)) || null);
    if (payout.status === 'failed') { await refundSell(ctx, o, 'payout_failed'); return; }
    if (nowMs(ctx) - o.created_at > DAY_MS) { needsAttention(ctx, o, 'manual_review_24h'); return; }
    scheduleNextPoll(ctx, o);
  }
}

async function refresh(ctx, o) {
  if (o.side === 'buy') await refreshBuy(ctx, o); else await refreshSell(ctx, o);
  return load(ctx, o.id);
}

/* the webhook path: settle whatever order a rail reference points at, without a user in the room */
async function refreshByRef(ctx, reference) {
  const o = ctx.db.prepare('SELECT * FROM naira_orders WHERE provider_ref = ?').get(String(reference || ''));
  if (!o) return null;
  const fresh = await refresh(ctx, o);
  return view(fresh);
}

async function get(ctx, { userId, id }) {
  let o = load(ctx, id);
  if (!o || o.user_id !== userId) throw new NairaError('not_found', 'That order was not found.', 404);
  o = await refresh(ctx, o);
  return view(o);
}

function list(ctx, userId) {
  return ctx.db.prepare("SELECT * FROM naira_orders WHERE user_id = ? AND status <> 'prepared' ORDER BY created_at DESC LIMIT 30").all(userId).map(view);
}

/* background settle for orders nobody is watching */
async function tick(ctx) {
  if (!rail(ctx)) return;
  const t = nowMs(ctx);
  try {
    ctx.db.prepare("UPDATE naira_orders SET status = 'expired', updated_at = ? WHERE status = 'prepared' AND expires_at IS NOT NULL AND expires_at <= ?").run(t, t);
  } catch {}
  const rows = ctx.db.prepare("SELECT * FROM naira_orders WHERE status IN ('awaiting_payment','processing','crediting') AND created_at > ? AND (next_poll_at IS NULL OR next_poll_at <= ?) ORDER BY updated_at LIMIT 20").all(t - 2 * DAY_MS, t);
  for (const o of rows) { try { await refresh(ctx, o); } catch (e) { console.error('[dovi] naira tick', o.id, e.message); } }
}

module.exports = { testPaymentOnMainnet, refundFailedPayout, refreshByRef, payoutProvider, collectionProvider, resolveProvider, NairaError, FEE_BPS, MIN_KOBO, MIN_USDC_MICRO, BANKS, options, resolveAccount, buyStart, buyTestPaid, sellPrepare, sellConfirm, get, list, tick, quoteFor, quoteSellFromNgn, policyLimits, parseNgn, ngnText, rail, activeRailProvider, getRailById };
