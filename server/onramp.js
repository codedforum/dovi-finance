'use strict';
/* Naira in, USDC out, using the Switch client the repo already had.

   The client (lib/switch.js) builds the requests; this module owns the order: a stable reference,
   the one-time account the payer transfers into, the order row, and the status walk. Because the
   pay-in names the payer's OWN Base address, Switch pays them directly and DOVI is never a
   custodian in between.

   Rate terms are cached for 30 seconds with a 10 minute stale fallback, the minimum is derived
   from the live rate (one dollar, rounded up to the nearest 100 naira), and an unrecognised
   status word never advances an order. */

const ERR = (code, message, status = 400) => { const e = new Error(message || code); e.status = status; e.code = code; return e; };
const TTL_MS = 30_000;
const STALE_MS = 10 * 60_000;

let cache = null;
function resetCache() { cache = null; }

/* Any rail that can open a one-time account will do. Order is configurable, then a fixed default,
   then whatever is present. Proxim does this with one provider (Nuvion); the point is that the
   order does not care WHICH, so a provider outage is a slower rail rather than a dead feature. */
const ORDER = ['switch', 'brails', 'providus', 'kora'];
const SLOT = { switch: 'switchRail', brails: 'brails', providus: 'providus', kora: 'kora' };

function candidates(ctx) {
  const pref = String(((ctx.cfg || {}).onramp || {}).rail || ((ctx.env || {}).DOVI_ONRAMP_RAIL || '')).trim();
  const order = pref ? [pref, ...ORDER.filter((x) => x !== pref)] : ORDER;
  return order.map((id) => ({ id, rail: ctx && ctx[SLOT[id]] })).filter((c) => c.rail && typeof c.rail.initCharge === 'function');
}
function pick(ctx) { const c = candidates(ctx)[0]; return c || null; }
function rail(ctx) { const c = pick(ctx); return c ? c.rail : null; }
function configured(ctx) { return !!pick(ctx); }

function minimumKoboFor(rate) {
  // One dollar worth, rounded UP to the next 100 naira, so a rate move cannot undercut it.
  return BigInt(Math.ceil((Number(rate) * 1.01) / 100)) * 100n * 100n;
}

async function terms(ctx) {
  const r = rail(ctx);
  if (!r) throw ERR('onramp_off', 'Adding money with naira is not switched on yet.', 503);
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.v;
  let out;
  try {
    // A rail that quotes its own rate is authoritative, because that is the rate it will honour.
    // A rail that does not (Brails, Providus) leaves the rate to the app, which reads the live
    // parallel market: the account is fixed-amount, so the rate only has to be honest, not theirs.
    let rate = 0; let basis = 'rail';
    if (typeof r.rate === 'function') {
      const got = await r.rate({ direction: 'ONRAMP' });
      rate = Number(got && got.rate);
    } else {
      const fx = await require('./fx').ngnQuote(ctx);
      if (fx.available) { rate = Number(fx.rate); basis = fx.basis; }
    }
    if (!(rate > 0)) throw ERR('onramp_bad_rate', 'No usable rate right now.', 502);
    out = { rate, basis, minimumKobo: String(minimumKoboFor(rate)), asset: 'base:usdc' };
  } catch (e) {
    if (cache && now - cache.at < STALE_MS) return Object.assign({}, cache.v, { stale: true });
    throw e.code ? e : ERR('onramp_unavailable', 'The bank partner did not answer. Try again in a moment.', 503);
  }
  cache = { at: now, v: out };
  return out;
}

function view(row) {
  return {
    reference: row.id,
    amountKobo: row.amount_kobo,
    rate: Number(row.rate),
    usdcMinor: row.usdc_minor,
    bank: { name: row.bank_name, code: row.bank_code, accountNumber: row.account_number, accountName: row.account_name },
    expiresAt: row.expires_at ? Number(row.expires_at) : null,
    status: row.status,
    rail: row.rail || null,
    // True only when the partner pays the payer directly. Otherwise the USDC lands centrally first.
    direct: row.rail === 'switch',
  };
}

function newReference() {
  return 'onr_' + require('crypto').randomBytes(6).toString('hex');
}

/** Open one order and hand back the account to transfer into. */
async function initiate(ctx, { userId, amountNgn, walletAddress }) {
  const chosen = pick(ctx);
  if (!chosen) throw ERR('onramp_off', 'Adding money with naira is not switched on yet.', 503);
  const r = chosen.rail;
  const ngn = Number(amountNgn);
  if (!(ngn > 0)) throw ERR('bad_amount', 'Enter the amount in naira.');
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(walletAddress || ''))) throw ERR('bad_wallet', 'That is not a valid Base address.');
  const t = await terms(ctx);
  const kobo = BigInt(Math.round(ngn * 100));
  if (kobo < BigInt(t.minimumKobo)) {
    throw ERR('below_minimum', 'The minimum is ' + (Number(t.minimumKobo) / 100).toLocaleString('en-NG') + ' naira.');
  }

  const reference = newReference();
  // Switch pays the payer's own address. A rail that cannot name a beneficiary still opens an
  // account, but the USDC then has to be forwarded, and the order says which case it is.
  const out = await r.initCharge({ reference, amountKobo: Number(kobo), walletAddress: String(walletAddress) });
  const account = (out && out.account) || {};
  if (!account.accountNumber) throw ERR('onramp_no_account', 'The bank partner named no account. Nothing was created.', 502);

  ctx.db.prepare(`INSERT INTO onramp_orders
    (id, user_id, amount_kobo, rate, usdc_minor, bank_name, bank_code, account_number, account_name, expires_at, rail, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?, 'awaiting_deposit', ?, ?)`).run(
    reference, userId, String(kobo), String(out.rate || t.rate), null,
    String(account.bankName || ''), String(account.bankCode || ''), String(account.accountNumber),
    String(account.accountName || ''), account.expiresAt ? String(account.expiresAt) : null, chosen.id, Date.now(), Date.now());

  return view(ctx.db.prepare('SELECT * FROM onramp_orders WHERE id = ?').get(reference));
}

/** Walk one order. An unknown word leaves it where it is. */
async function refresh(ctx, { userId, reference }) {
  const row = ctx.db.prepare('SELECT * FROM onramp_orders WHERE id = ? AND user_id = ?').get(String(reference), userId);
  if (!row) throw ERR('not_found', 'That deposit was not found.', 404);
  // The account was opened by one rail, so only that rail can say what happened to it.
  const r = (ctx[SLOT[row.rail]] && typeof ctx[SLOT[row.rail]].getCharge === 'function') ? ctx[SLOT[row.rail]] : rail(ctx);
  if (!r || typeof r.getCharge !== 'function') throw ERR('onramp_off', 'Adding money with naira is not switched on yet.', 503);
  if (['completed', 'failed', 'expired'].includes(row.status)) return view(row);

  let got;
  try { got = await r.getCharge(row.id); } catch (e) { return Object.assign(view(row), { checked: false }); }
  const raw = String((got && got.raw) || '').toUpperCase();
  // lib/switch.js maps settled states, but "expired" is a business state it does not know.
  let status = got && got.status === 'success' ? 'completed' : (got && got.status === 'failed' ? 'failed' : null);
  if (!status && raw.includes('EXPIRE')) status = 'expired';
  if (!status) status = 'awaiting_deposit'; // pending, or a word nobody has seen: do not advance

  if (status !== row.status) {
    const won = ctx.db.prepare('UPDATE onramp_orders SET status = ?, usdc_minor = COALESCE(?, usdc_minor), updated_at = ? WHERE id = ? AND status = ?')
      .run(status, got && got.destination ? String(got.destination) : null, Date.now(), row.id, row.status);
    if (Number(won.changes) && status === 'completed') {
      try { require('./activity').recordActivity(ctx.db, { userId, kind: 'topup', ref: row.id, counterparty: 'Naira deposit', amountText: null, now: Date.now() }); } catch (e) {}
    }
  }
  return view(ctx.db.prepare('SELECT * FROM onramp_orders WHERE id = ?').get(row.id));
}

function listFor(ctx, userId) {
  return ctx.db.prepare('SELECT * FROM onramp_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 10').all(userId).map(view);
}

module.exports = { configured, terms, initiate, refresh, listFor, view, resetCache, minimumKoboFor };
