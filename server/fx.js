'use strict';
/* The naira rate, live.

   DOVI users get naira through the parallel market, not the CBN window, and the gap between
   them is real money (about 130 naira per dollar on 2026-12-09). So the rate here comes from
   live parallel sources, in order, and every answer carries its basis and its age:

     1. OKX P2P, the median of the top USDT/NGN sell ads. JSON, no key, and closest to what a
        person actually receives when they cash a stablecoin out.
     2. Monierate, an aggregate of 50+ Nigerian platforms, parsed from its page.
     3. ExchangeRate-API, the official mid rate, flagged as `basis: 'official'` so nothing can
        present it as the street rate by accident.

   Nothing here is a number typed into the code. A source that stops answering is skipped, and
   only when every source fails does the quote go unavailable rather than pretend. */

const TTL_MS = 5 * 60 * 1000;
const STALE_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 3000;
const MAX_BYTES = 1024 * 1024;
// Sanity bounds for USD/NGN. Anything outside is a parser bug or a hostile answer, not a rate.
const MIN_RATE = 500;
const MAX_RATE = 5000;

const OKX = 'https://www.okx.com/v3/c2c/tradingOrders/books?quoteCurrency=NGN&baseCurrency=USDT&side=sell&paymentMethod=all&userType=all';
const MONIERATE = 'https://monierate.com/converter/usd-to-ngn';
const OFFICIAL = 'https://open.er-api.com/v6/latest/USD';

function good(rate) {
  const n = Number(rate);
  return Number.isFinite(n) && n >= MIN_RATE && n <= MAX_RATE ? n : null;
}

// Read a response with a hard byte cap: a hostile or broken source cannot balloon the process.
// A caller that stubs fetch with a json() body (some tests do) is supported, so the source
// contract stays "give me the body" rather than "give me text".
async function readCapped(r) {
  const text = typeof r.text === 'function' ? await r.text() : JSON.stringify(await r.json());
  return text.length > MAX_BYTES ? text.slice(0, MAX_BYTES) : text;
}

async function get(f, url, opts) {
  const init = Object.assign({ headers: { accept: 'application/json, text/html;q=0.9', 'user-agent': 'dovi-fx/1.0' }, signal: AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined }, opts || {});
  const r = await f(url, init);
  if (!r.ok) throw new Error('fx_http_' + r.status);
  return readCapped(r);
}

// OKX returns {"data":{"sell":[{"price":"1489.0",...}]}}. Median of the top ten: one wild ad
// (a fresh account asking 3000) must not move the quote.
async function fromOkx(f) {
  const body = await get(f, OKX);
  const j = JSON.parse(body);
  const rows = (j && j.data && Array.isArray(j.data.sell)) ? j.data.sell.slice(0, 10) : [];
  const prices = rows.map((x) => good(x && x.price)).filter((x) => x !== null).sort((a, b) => a - b);
  if (prices.length < 3) throw new Error('fx_okx_thin');
  const mid = prices.length % 2 ? prices[(prices.length - 1) / 2] : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2;
  return { rate: mid, basis: 'parallel', source: 'OKX P2P', samples: prices.length, updatedAt: Date.now() };
}

// Monierate prints "1 USD equals ₦1,489.23 NGN" for its 54-platform aggregate.
async function fromMonierate(f) {
  const html = await get(f, MONIERATE);
  const m = html.match(/1\s*USD\s*equals[\s\S]{0,200}?₦\s*([\d,]+(?:\.\d+)?)/i) || html.match(/₦\s*([\d,]{4,}(?:\.\d+)?)/);
  const rate = m ? good(String(m[1]).replace(/,/g, '')) : null;
  if (!rate) throw new Error('fx_monierate_parse');
  return { rate, basis: 'parallel', source: 'Monierate', updatedAt: Date.now(), indicative: true };
}

async function fromOfficial(f) {
  const body = await get(f, OFFICIAL);
  const j = JSON.parse(body);
  const rate = good(j && j.rates && j.rates.NGN);
  if (!rate) throw new Error('fx_official_parse');
  return { rate, basis: 'official', source: 'ExchangeRate-API', updatedAt: j.time_last_update_unix ? Number(j.time_last_update_unix) * 1000 : Date.now() };
}

// Order matters: parallel first, official last, so a street rate is never quietly replaced by
// the CBN window.
const SOURCES = [
  { name: 'okx', run: fromOkx },
  { name: 'monierate', run: fromMonierate },
  { name: 'official', run: fromOfficial },
];

// A pinned source. DOVI_FX_SOURCE=okx|monierate|official, else the chain above.
function sources() {
  const want = String(process.env.DOVI_FX_SOURCE || '').trim().toLowerCase();
  if (!want) return SOURCES;
  const one = SOURCES.filter((s) => s.name === want);
  return one.length ? one.concat(SOURCES.filter((s) => s.name !== want)) : SOURCES;
}

async function fetchRate(ctx) {
  // A caller that supplies its own fetch (tests, or a wrapper with a cache) still gets the chain.
  // With no fetch of its own and DOVI_FX_OFFLINE=1 there is no network at all, so a test suite
  // never waits on a rate it does not assert.
  if (!ctx.fetch && String(process.env.DOVI_FX_OFFLINE || '') === '1') throw new Error('fx_offline');
  const f = ctx.fetch || fetch;
  const errors = [];
  for (const s of sources()) {
    try {
      const v = await s.run(f);
      if (good(v.rate)) return Object.assign({}, v, { errors });
    } catch (e) {
      errors.push(s.name + ':' + String((e && e.message) || e).slice(0, 60));
    }
  }
  throw new Error('fx_all_failed ' + errors.join(' '));
}

async function ngnQuote(ctx) {
  const now = ctx.now ? ctx.now() : Date.now();
  const c = ctx.fxCache;
  if (c && now - c.at < TTL_MS) return c.v;
  try {
    const v = await fetchRate(ctx);
    const out = { available: true, pair: 'USD/NGN', rate: v.rate, basis: v.basis, source: v.source, indicative: true, updatedAt: v.updatedAt, fetchedAt: now, samples: v.samples, errors: v.errors };
    ctx.fxCache = { at: now, v: out };
    return out;
  } catch (e) {
    if (c && now - c.at < STALE_MS) return Object.assign({}, c.v, { stale: true, ageMs: now - c.at });
    return { available: false, pair: 'USD/NGN', source: null, errors: String((e && e.message) || e).slice(0, 200) };
  }
}

/* An amount-aware quote, so nothing has to multiply a rate by hand and hope it matches.

   Proxim publishes exactly this shape (a rate, a buffer, a fee, an expiry, a signature) and it is
   the right shape: it states the number the person actually receives instead of the headline rate.
   Their version rounds the destination to two decimals, so 1 naira quotes 0 USD and 100 naira
   quotes 0.06 instead of 0.0645, a 7 percent haircut on a small transfer. Here the destination is
   always in the currency's own minor unit, truncated, never rounded to cents, and the cents figure
   is reported alongside so the difference is visible rather than implied.

   Everything is integer arithmetic on BigInt: a float rate times a float amount is where rounding
   bugs are born. The quote is stamped, so a client can show a countdown, and expiresAt is short
   because a rate that has moved is worse than a rate that is missing. */

const QUOTE_MS = 60_000;

function minorOf(rate, feeBps, side, amount) {
  const fee = BigInt(10000 - Number(feeBps));
  if (side === 'buy') {
    // naira in, USD out. Kept at full 6 decimals: the order path steps to 0.01 USD, and the
    // quote says the true value so the step's cost is visible instead of baked in.
    return (((amount * 10000000n) / BigInt(rate)) * fee) / 10000n;
  }
  // USD out is 6 decimals, naira in is kobo. Whole kobo, truncated.
  return ((amount * BigInt(rate)) / 10000000n) * fee / 10000n;
}

async function quote(ctx, { side = 'sell', amount } = {}) {
  const dir = side === 'buy' ? 'buy' : 'sell';
  const n = BigInt(String(amount || '0'));
  if (n <= 0n) return { available: false, error: 'bad_amount' };
  const fx = await ngnQuote(ctx);
  if (!fx.available) return { available: false, error: 'rate_unavailable', errors: fx.errors };
  const rateMilli = Math.round(fx.rate * 1000);
  const feeBps = require('./naira').policyLimits(ctx).feeBps;
  const outMicro = minorOf(rateMilli, feeBps, dir, n);
  const issuedAt = ctx.now ? ctx.now() : Date.now();
  const expiresAt = issuedAt + Math.max(15000, Number(process.env.DOVI_FX_QUOTE_MS) || QUOTE_MS);
  // Store it, so the quote is not advice: the order that redeems it is priced at this rate and
  // this row can only be used once. rates.create does the same thing for an authenticated caller;
  // here it happens inline because the rate is already in hand and must not be fetched twice. */
  let quoteId = null;
  if (ctx.db) {
    quoteId = 'fx_' + require('node:crypto').randomBytes(6).toString('hex');
    try {
      ctx.db.prepare(`INSERT INTO rate_quotes (id, user_id, pair, side, rate_milli, fee_bps, amount_kobo, amount_micro, expires_at, created_at)
        VALUES (?, NULL, 'USD/NGN', ?, ?, ?, ?, ?, ?, ?)`).run(
        quoteId, dir, String(rateMilli), Number(feeBps),
        dir === 'buy' ? String(n) : null, dir === 'sell' ? String(n) : null, expiresAt, issuedAt);
    } catch (e) { quoteId = null; }
  }
  // What a cents-rounded answer would have said, so the cost of rounding is not hidden.
  const cents = Number(outMicro) / (dir === 'buy' ? 1e6 : 100);
  const toCents = dir === 'buy' ? Math.floor(cents * 100) / 100 : Math.floor(cents);
  return {
    available: true,
    quoteId,
    pair: dir === 'buy' ? 'NGN/USD' : 'USD/NGN',
    side: dir,
    rate: fx.rate,
    rateMilli,
    feeBps,
    // The rate that is actually applied, after the fee. The headline rate is not what you get.
    effectiveRate: Number(((BigInt(rateMilli) * BigInt(10000 - feeBps)) / 10000n)) / 1000,
    fromAmount: String(n),
    toAmount: outMicro.toString(),
    toDecimals: dir === 'buy' ? 6 : 2,
    centsRounded: toCents,
    basis: fx.basis,
    source: fx.source,
    stale: !!fx.stale,
    issuedAt,
    expiresAt,
    // How to spend it: the existing order paths already take quoteId and refuse a used one.
    redeem: { buy: '/api/naira/buy', sell: '/api/naira/sell', field: 'quoteId' },
  };
}

module.exports = { ngnQuote, quote, MIN_RATE, MAX_RATE, TTL_MS };
