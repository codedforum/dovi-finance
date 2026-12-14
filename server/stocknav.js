'use strict';
/* USD prices for tokenized stocks, from Chainlink NAV feeds on Base with verified
   Aerodrome Slipstream spot mid-price fallback for listed Base stocks without a public
   Chainlink NAV aggregator yet. */
const { createPublicClient, fallback, http } = require('viem');
const { base } = require('viem/chains');

// Feed name to address. The token ticker carries a trailing "c" (NVDAc), the feed does not.
const FEEDS = {
  AAPL: '0x787f13dEa48Db0897CbCDD985de77809D837F988',
  AMZN: '0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295',
  ANT: '0xeEDc7412E991a3F2BD693eb2aC7fB0F27d4660dA',
  COIN: '0x408e44f504A7371a345F03a73dDC96A4b48e8aa7',
  CRCL: '0x0231cF2635D1E17bB5c2462cc7504Ba1fBd61f33',
  GOOGL: '0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2',
  INTC: '0xAB657C39bac0D5886250D70849e2E3E008F2EECB',
  META: '0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D',
  MSFT: '0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c',
  MSTR: '0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a',
  NVDA: '0x04689a41629776563E6822F76f2e57D148d28513',
  SNDK: '0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA',
  SPCX: '0x6A634B235903C4ad6376892180d6fF8612e3Fa68',
  TSLA: '0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4',
};

const ABI = [{
  name: 'latestRoundData', type: 'function', stateMutability: 'view',
  inputs: [], outputs: [
    { name: 'roundId', type: 'uint80' }, { name: 'answer', type: 'int256' },
    { name: 'startedAt', type: 'uint256' }, { name: 'updatedAt', type: 'uint256' },
    { name: 'answeredInRound', type: 'uint80' },
  ],
}];
const ROUND_ABI = [{
  name: 'getRoundData', type: 'function', stateMutability: 'view',
  inputs: [{ name: '_roundId', type: 'uint80' }], outputs: [
    { name: 'roundId', type: 'uint80' }, { name: 'answer', type: 'int256' },
    { name: 'startedAt', type: 'uint256' }, { name: 'updatedAt', type: 'uint256' },
    { name: 'answeredInRound', type: 'uint80' },
  ],
}];

const TTL_MS = 60_000;
const STALE_MS = 48 * 60 * 60 * 1000;
const POOL_PROBE_USD_MICRO = 10_000_000n;
const MAX_POOL_SPREAD_PCT = 3;
const SAMPLE_BUCKET_MS = 5 * 60 * 1000;

const SERIES_TTL_MS = 5 * 60 * 1000;
const SERIES_POINTS = 80;
const RANGE_MS = {
  '1H': 60 * 60 * 1000, '4H': 4 * 60 * 60 * 1000, '1D': 24 * 60 * 60 * 1000,
  '7D': 7 * 24 * 60 * 60 * 1000, '1M': 30 * 24 * 60 * 60 * 1000,
  ALL: 90 * 24 * 60 * 60 * 1000,
};
const GECKO_MAP = {
  '1H': { tf: 'minute', agg: 1, limit: 60 },
  '4H': { tf: 'minute', agg: 5, limit: 48 },
  '1D': { tf: 'minute', agg: 15, limit: 96 },
  '7D': { tf: 'hour', agg: 1, limit: 168 },
  '1M': { tf: 'hour', agg: 4, limit: 180 },
  ALL: { tf: 'day', agg: 1, limit: 90 },
};
const GAP_FALLBACK_MS = 20 * 60 * 1000;

let client = null;
let clientFor = '';
function rpcClient(cfg) {
  const urls = (cfg && Array.isArray(cfg.base && cfg.base.rpcs) && cfg.base.rpcs.length)
    ? cfg.base.rpcs
    : [String((cfg && cfg.base && cfg.base.rpc) || 'https://mainnet.base.org')];
  const key = urls.join(',');
  if (client && clientFor === key) return client;
  client = createPublicClient({ chain: base, transport: fallback(urls.map((u) => http(u, { timeout: 8_000 }))) });
  clientFor = key;
  return client;
}

const cache = new Map(); // UPPER_SYMBOL -> { at, priceUsd, updatedAt, stale, source, pool }

function feedFor(symbol) {
  const s = String(symbol || '').trim().toUpperCase().replace(/C$/, '');
  return FEEDS[s] || null;
}

function tokenFor(ctx, symbol) {
  const want = String(symbol || '').trim().toUpperCase();
  const list = (ctx && ctx.cfg && Array.isArray(ctx.cfg.tokens)) ? ctx.cfg.tokens : [];
  return list.find((t) => !t.test && String(t.symbol || '').toUpperCase() === want) || null;
}

function recordSample(ctx, symbol, priceUsd, now, source = 'pool') {
  if (!ctx || !ctx.db || !(priceUsd > 0)) return;
  try {
    const bucket = Math.floor(now / SAMPLE_BUCKET_MS) * SAMPLE_BUCKET_MS;
    ctx.db.prepare('INSERT OR IGNORE INTO stock_price_samples (symbol, ts, price_usd, source) VALUES (?, ?, ?, ?)')
      .run(String(symbol).toUpperCase(), bucket, priceUsd, source);
  } catch { /* sample storage is best-effort */ }
}

async function poolSpot(ctx, token, now) {
  if (typeof ctx.poolPriceFn === 'function') return ctx.poolPriceFn(token, now);
  if (ctx && ctx.cfg && ctx.cfg.doviEnv === 'test') return null;
  if (!token || !token.address || !(Number(token.decimals) >= 0)) return null;
  const slip = require('./slipstream');
  const usdc = (ctx.cfg && ctx.cfg.base && ctx.cfg.base.usdc) || '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
  const dec = Number(token.decimals);
  const buyQ = await slip.quote(ctx.cfg, {
    token: token.address, usdc, amountInMicro: POOL_PROBE_USD_MICRO, decimals: dec, navPrice: 1, direction: 'buy',
  }).catch(() => null);
  if (!buyQ || !buyQ.ok || !(BigInt(buyQ.amountOut || 0) > 0n)) return null;
  const outUnits = BigInt(buyQ.amountOut);
  const sellQ = await slip.quote(ctx.cfg, {
    token: token.address, usdc, amountInMicro: outUnits, decimals: dec, navPrice: 1, direction: 'sell',
  }).catch(() => null);
  if (!sellQ || !sellQ.ok || !(BigInt(sellQ.amountOut || 0) > 0n)) return null;
  const shares = Number(outUnits) / (10 ** dec);
  const usdcBack = Number(BigInt(sellQ.amountOut)) / 1e6;
  if (!(shares > 0) || !(usdcBack > 0)) return null;
  const spreadPct = Math.abs(((usdcBack - 10) / 10) * 100);
  if (spreadPct > MAX_POOL_SPREAD_PCT) return null;
  const buyPx = 10 / shares;
  const sellPx = usdcBack / shares;
  const priceUsd = Math.round(((buyPx + sellPx) / 2) * 1e6) / 1e6;
  if (!(priceUsd > 0)) return null;
  const out = { at: now, priceUsd, updatedAt: now, stale: false, source: 'pool', pool: buyQ.pool || null };
  recordSample(ctx, token.symbol, priceUsd, now, 'pool');
  return out;
}

async function one(ctx, symbol, now) {
  const key = String(symbol || '').trim().toUpperCase();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit;
  const feed = feedFor(symbol);
  if (feed) {
    try {
      const r = await rpcClient(ctx.cfg).readContract({ address: feed, abi: ABI, functionName: 'latestRoundData' });
      const answer = r[1];
      const updatedAt = Number(r[3]) * 1000;
      if (answer == null || answer <= 0n) return hit || null;
      const out = {
        at: now,
        priceUsd: Number(answer) / 1e8,
        updatedAt,
        stale: !updatedAt || now - updatedAt > STALE_MS,
        source: 'chainlink',
      };
      cache.set(key, out);
      return out;
    } catch {
      return hit || null;
    }
  }
  const tok = tokenFor(ctx, symbol);
  if (!tok) return null;
  try {
    const out = await poolSpot(ctx, tok, now);
    if (!out) return hit || null;
    cache.set(key, out);
    return out;
  } catch {
    return hit || null;
  }
}

/** { SYMBOL: { priceUsd, updatedAt, stale, source } } for the symbols asked for. */
async function prices(ctx, symbols) {
  const now = ctx && ctx.now ? ctx.now() : Date.now();
  const list = Array.from(new Set((symbols || []).map(String)));
  const rows = await Promise.all(list.map((s) => one(ctx, s, now).then((p) => [s, p]).catch(() => [s, null])));
  const out = {};
  for (const [s, p] of rows) if (p) out[s] = { priceUsd: p.priceUsd, updatedAt: p.updatedAt, stale: p.stale, source: p.source || 'chainlink' };
  return out;
}

/** USD value of a human amount of a symbol, rounded for display, or null. */
function usdOf(amountText, priceUsd) {
  const n = Number(amountText);
  const p = Number(priceUsd);
  if (!Number.isFinite(n) || !Number.isFinite(p) || p <= 0) return null;
  return Math.round(n * p * 100) / 100;
}

const seriesCache = new Map(); // symbol|range -> { at, data }
const sparkCache = new Map(); // 'all' -> { at, data }

function roundAt(ctx, feed, id) {
  return rpcClient(ctx.cfg).readContract({ address: feed, abi: ROUND_ABI, functionName: 'getRoundData', args: [id] });
}

function tipOf(ctx, symbol) {
  const feed = feedFor(symbol);
  if (!feed) return Promise.resolve(null);
  return rpcClient(ctx.cfg).readContract({ address: feed, abi: ABI, functionName: 'latestRoundData' }).catch(() => null);
}

async function roundGap(ctx, feed, latestId, latestAt) {
  const probes = await Promise.all([1n, 2n, 3n].map((b) => roundAt(ctx, feed, latestId - b).catch(() => null)));
  const times = [latestAt, ...probes.filter(Boolean).map((r) => Number(r[3]) * 1000)].filter((t) => t > 0);
  const uniq = [...new Set(times)].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < uniq.length; i++) if (uniq[i] > uniq[i - 1]) gaps.push(uniq[i] - uniq[i - 1]);
  if (!gaps.length) return GAP_FALLBACK_MS;
  gaps.sort((a, b) => a - b);
  return Math.max(60_000, gaps[Math.floor(gaps.length / 2)]);
}

async function pointsFor(ctx, symbol, windowMs, points) {
  const feed = feedFor(symbol);
  if (!feed) return [];
  const tip = await tipOf(ctx, symbol);
  if (!tip) return [];
  const tipAt = Number(tip[3]) * 1000;
  const tipPrice = Number(tip[1]) / 1e8;
  if (!(tipPrice > 0) || !(tipAt > 0)) return [];
  const gap = await roundGap(ctx, feed, tip[0], tipAt);
  const wanted = Math.max(2, Math.min(SERIES_POINTS, points));
  const stride = BigInt(Math.max(1, Math.round((windowMs / gap) / wanted)));
  const start = tipAt - windowMs;
  let out = [{ t: tipAt, p: tipPrice }];
  let use = stride;
  let covered = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ids = [];
    for (let i = 1; i <= wanted; i++) ids.push(tip[0] - use * BigInt(i));
    const res = await rpcClient(ctx.cfg).multicall({
      contracts: ids.map((id) => ({ address: feed, abi: ROUND_ABI, functionName: 'getRoundData', args: [id] })),
      allowFailure: true,
    }).catch(() => []);
    const got = [];
    for (const r of res) {
      if (r.status !== 'success' || !r.result) continue;
      const at = Number(r.result[3]) * 1000;
      const price = Number(r.result[1]) / 1e8;
      const inWindow = at >= start && at < tipAt;
      if (price > 0 && at > 0 && at < tipAt && (inWindow || attempt === 2)) got.push({ t: at, p: price });
    }
    out = out.concat(got);
    if (attempt < 2 && got.length >= Math.min(10, wanted)) break;
    if (attempt === 2) covered = got.every((g) => g.t >= start);
    use = attempt === 1 ? 1n : use / 2n || 1n;
  }
  const seen = new Set();
  out = out.filter((pt) => { if (seen.has(pt.t)) return false; seen.add(pt.t); return true; }).sort((a, b) => a.t - b.t);
  out.covered = covered;
  return out;
}

function downsample(pts, maxN = SERIES_POINTS) {
  if (pts.length <= maxN) return pts;
  const out = [];
  const step = (pts.length - 1) / (maxN - 1);
  for (let i = 0; i < maxN; i++) out.push(pts[Math.round(i * step)]);
  return out;
}

async function fetchPoolOhlcv(ctx, poolAddr, range, spotPriceUsd) {
  if (!poolAddr || !(spotPriceUsd > 0)) return [];
  if (ctx && ctx.cfg && ctx.cfg.doviEnv === 'test' && typeof ctx.ohlcvFetch !== 'function') return [];
  const spec = GECKO_MAP[range] || GECKO_MAP['1D'];
  const f = ctx.ohlcvFetch || fetch;
  const url = 'https://api.geckoterminal.com/api/v2/networks/base/pools/' + encodeURIComponent(poolAddr) + '/ohlcv/' + spec.tf + '?aggregate=' + spec.agg + '&limit=' + spec.limit;
  try {
    const r = await f(url, {
      headers: { accept: 'application/json', 'user-agent': 'dovi/1.0' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined,
    });
    if (!r || r.status !== 200) return [];
    const j = await r.json();
    const list = (j && j.data && j.data.attributes && Array.isArray(j.data.attributes.ohlcv_list)) ? j.data.attributes.ohlcv_list : [];
    if (!list.length) return [];
    const closes = list.map((x) => Number(x && x[4])).filter((n) => n > 0).sort((a, b) => a - b);
    if (!closes.length) return [];
    const med = closes[Math.floor(closes.length / 2)];
    let invert = false;
    if (med > 0 && (med < spotPriceUsd * 0.45 || med > spotPriceUsd * 2.2)) {
      const inv = 1 / med;
      if (inv >= spotPriceUsd * 0.45 && inv <= spotPriceUsd * 2.2) invert = true;
      else return [];
    }
    const pts = [];
    for (const row of list) {
      const ts = Number(row && row[0]) * 1000;
      const raw = Number(row && row[4]);
      const p = invert && raw > 0 ? (1 / raw) : raw;
      if (ts > 0 && p > 0) pts.push({ t: ts, p: Math.round(p * 1e6) / 1e6 });
    }
    return pts;
  } catch {
    return [];
  }
}

async function poolSeries(ctx, symbol, r) {
  const now = ctx && ctx.now ? ctx.now() : Date.now();
  const spot = await one(ctx, symbol, now);
  if (!spot || !(spot.priceUsd > 0)) return [];
  const start = now - RANGE_MS[r];
  let pts = [];
  if (ctx && ctx.db) {
    try {
      const rows = ctx.db.prepare('SELECT ts, price_usd FROM stock_price_samples WHERE symbol = ? AND ts >= ? ORDER BY ts ASC LIMIT 240')
        .all(String(symbol).toUpperCase(), start);
      pts = rows.map((x) => ({ t: Number(x.ts), p: Number(x.price_usd) })).filter((pt) => pt.t > 0 && pt.p > 0);
    } catch { /* ignore */ }
  }
  const ohlcv = await fetchPoolOhlcv(ctx, spot.pool, r, spot.priceUsd);
  pts = pts.concat(ohlcv);
  pts.push({ t: spot.updatedAt || now, p: spot.priceUsd });
  const seen = new Set();
  const dedup = pts.filter((pt) => { if (seen.has(pt.t)) return false; seen.add(pt.t); return true; }).sort((a, b) => a.t - b.t);
  const sliced = downsample(dedup);
  sliced.covered = sliced.length ? sliced[0].t >= start : true;
  return sliced;
}

/** { range, points: [{ t, p }], from, to, changePct } for the chart. */
async function series(ctx, symbol, range = '1D') {
  const r = RANGE_MS[range] ? range : '1D';
  const key = String(symbol).toUpperCase() + '|' + r;
  const hit = seriesCache.get(key);
  if (hit && Date.now() - hit.at < SERIES_TTL_MS) return hit.data;
  const points = feedFor(symbol)
    ? await pointsFor(ctx, symbol, RANGE_MS[r], SERIES_POINTS)
    : await poolSeries(ctx, symbol, r);
  const from = points.length ? points[0].p : null;
  const to = points.length ? points[points.length - 1].p : null;
  const data = {
    range: r, points,
    from, to,
    covered: points.covered !== false,
    changePct: from > 0 && to != null ? Math.round(((to - from) / from) * 10000) / 100 : null,
  };
  seriesCache.set(key, { at: Date.now(), data });
  if (seriesCache.size > 400) seriesCache.delete(seriesCache.keys().next().value);
  return data;
}

/** A day of closes per symbol for the list sparklines. */
async function sparks(ctx, symbols) {
  const reqList = Array.from(new Set((symbols || []).map(String)));
  const hit = sparkCache.get('all');
  const data = (hit && Date.now() - hit.at < SERIES_TTL_MS) ? { ...hit.data } : {};
  if (!hit || Date.now() - hit.at >= SERIES_TTL_MS) {
    const chainKeys = Array.from(new Set(reqList.map((s) => s.toUpperCase().replace(/C$/, '')))).filter(feedFor);
    const tips = await Promise.all(chainKeys.map((s) => tipOf(ctx, s)));
    const calls = [];
    const owner = [];
    for (let i = 0; i < chainKeys.length; i++) {
      const tip = tips[i];
      if (!tip) continue;
      const id = tip[0];
      for (let back = 1; back <= 24; back++) { calls.push({ address: feedFor(chainKeys[i]), abi: ROUND_ABI, functionName: 'getRoundData', args: [id - BigInt(back * 40)] }); owner.push(chainKeys[i]); }
    }
    const res = calls.length ? await rpcClient(ctx.cfg).multicall({ contracts: calls, allowFailure: true }).catch(() => []) : [];
    for (let i = 0; i < res.length; i++) {
      const r = res[i];
      if (r.status !== 'success' || !r.result) continue;
      const price = Number(r.result[1]) / 1e8;
      const at = Number(r.result[3]) * 1000;
      if (!(price > 0) || !(at > 0)) continue;
      (data[owner[i]] = data[owner[i]] || []).push({ t: at, p: price });
    }
    for (const k of Object.keys(data)) data[k] = data[k].sort((a, b) => a.t - b.t).map((x) => x.p);
  }
  const missingPool = reqList.filter((s) => !feedFor(s) && !data[s.toUpperCase()]);
  if (missingPool.length) {
    const built = await Promise.all(missingPool.map((s) => series(ctx, s, '1D').then((sr) => [s, sr]).catch(() => [s, null])));
    for (const [s, sr] of built) {
      if (sr && Array.isArray(sr.points) && sr.points.length >= 2) {
        data[s.toUpperCase()] = sr.points.map((x) => x.p);
      }
    }
  }
  sparkCache.set('all', { at: Date.now(), data });
  const out = {};
  for (const s of reqList) {
    const kFeed = s.toUpperCase().replace(/C$/, '');
    const kExact = s.toUpperCase();
    if (data[kFeed]) out[s] = data[kFeed];
    else if (data[kExact]) out[s] = data[kExact];
  }
  return out;
}

module.exports = { prices, usdOf, feedFor, FEEDS, TTL_MS, series, sparks, RANGE_MS };
