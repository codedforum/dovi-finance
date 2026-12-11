'use strict';
/* USD prices for tokenized stocks, from the Chainlink NAV feeds on Base.
   Each feed answers latestRoundData() with 8 decimals, total-return adjusted, and resumes only
   after Coinbase confirms both price and multiplier. Cached 60s: a stock price does not need
   to be fresher than that for a payment screen, and 13 feeds every request would be silly. */
const { createPublicClient, fallback, http } = require('viem');
const { base } = require('viem/chains');

// Feed name to address. The token ticker carries a trailing "c" (NVDAc), the feed does not.
const FEEDS = {
  AAPL: '0x787f13dEa48Db0897CbCDD985de77809D837F988',
  AMZN: '0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295',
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
// The feeds update on a 0.5% deviation or a 24h heartbeat, and US equities are closed at
// weekends, so anything inside two days is fresh enough to display.
const STALE_MS = 48 * 60 * 60 * 1000;

// A series is a chart, not a quote: five minutes of cache is fine and stops a screen that
// redraws on resize from hammering the RPC.
const SERIES_TTL_MS = 5 * 60 * 1000;
const SERIES_POINTS = 80;
const RANGE_MS = {
  '1H': 60 * 60 * 1000, '4H': 4 * 60 * 60 * 1000, '1D': 24 * 60 * 60 * 1000,
  '7D': 7 * 24 * 60 * 60 * 1000, '1M': 30 * 24 * 60 * 60 * 1000,
  // Everything the feed can reach back through inside one request budget. Long enough to be a
  // real chart, short enough not to walk thousands of rounds per open.
  ALL: 90 * 24 * 60 * 60 * 1000,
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
  // fallback() means a throttled host costs a retry, not a blank price.
  client = createPublicClient({ chain: base, transport: fallback(urls.map((u) => http(u, { timeout: 8_000 }))) });
  clientFor = key;
  return client;
}

const cache = new Map(); // symbol -> { at, priceUsd, updatedAt, stale }

function feedFor(symbol) {
  const s = String(symbol || '').trim().toUpperCase().replace(/C$/, '');
  return FEEDS[s] || null;
}

async function one(ctx, symbol, now) {
  const hit = cache.get(symbol);
  if (hit && now - hit.at < TTL_MS) return hit;
  const feed = feedFor(symbol);
  if (!feed) return null;
  try {
    const r = await rpcClient(ctx.cfg).readContract({ address: feed, abi: ABI, functionName: 'latestRoundData' });
    const answer = r[1];
    const updatedAt = Number(r[3]) * 1000;
    if (answer == null || answer <= 0n) return null;
    const out = {
      at: now,
      priceUsd: Number(answer) / 1e8,
      updatedAt,
      stale: !updatedAt || now - updatedAt > STALE_MS,
    };
    cache.set(symbol, out);
    return out;
  } catch (e) {
    // A dead feed must never take a payment screen down: the price is simply unknown.
    return hit || null;
  }
}

/** { SYMBOL: { priceUsd, updatedAt, stale } } for the symbols asked for. */
async function prices(ctx, symbols) {
  const now = Date.now();
  const list = Array.from(new Set((symbols || []).map(String)));
  const rows = await Promise.all(list.map((s) => one(ctx, s, now).then((p) => [s, p]).catch(() => [s, null])));
  const out = {};
  for (const [s, p] of rows) if (p) out[s] = { priceUsd: p.priceUsd, updatedAt: p.updatedAt, stale: p.stale };
  return out;
}

/** USD value of a human amount of a symbol, rounded for display, or null. */
function usdOf(amountText, priceUsd) {
  const n = Number(amountText);
  const p = Number(priceUsd);
  if (!Number.isFinite(n) || !Number.isFinite(p) || p <= 0) return null;
  return Math.round(n * p * 100) / 100;
}

/* History, read from the feed's own published rounds.

   A chart needs a past that this deployment did not have to live through, so it comes from the
   oracle rather than from a sampler that starts empty. Rounds are stepped rather than every id
   walked: a month of them is thousands, and eighty points draws the same line on a phone.

   The price is the feed's answer, which is the same number the quote and the cost basis use, so the
   chart cannot disagree with the trade screen. */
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

// How far apart rounds actually are for this feed, from the last three. Feeds idle overnight and
// over a weekend, so a stride taken from the newest gap alone would overshoot badly.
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
  /* Two passes, and then a widening pass that ignores the window.

     A feed does not publish all night, so a 1H window opened at 9am can contain no rounds at all
     and the first two passes come back with the tip alone, which draws a dot instead of a line.
     The widening pass takes the newest rounds whatever the clock says, so each pill still shows
     the shape of the price. `covered` tells the axis that the history runs past the window. */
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
  // Oldest first, and one point per timestamp: a phase change can repeat a second.
  const seen = new Set();
  out = out.filter((pt) => { if (seen.has(pt.t)) return false; seen.add(pt.t); return true; }).sort((a, b) => a.t - b.t);
  out.covered = covered;
  return out;
}

/** { range, points: [{ t, p }], from, to, changePct } for the chart. */
async function series(ctx, symbol, range = '1D') {
  const r = RANGE_MS[range] ? range : '1D';
  const key = String(symbol).toUpperCase() + '|' + r;
  const hit = seriesCache.get(key);
  if (hit && Date.now() - hit.at < SERIES_TTL_MS) return hit.data;
  const points = await pointsFor(ctx, symbol, RANGE_MS[r], SERIES_POINTS);
  const from = points.length ? points[0].p : null;
  const to = points.length ? points[points.length - 1].p : null;
  const data = {
    range: r, points,
    from, to,
    // false when the feed had no rounds inside the window and the line had to reach further back,
    // so the axis can say so instead of quietly mislabelling the span.
    covered: points.covered !== false,
    changePct: from > 0 && to != null ? Math.round(((to - from) / from) * 10000) / 100 : null,
  };
  seriesCache.set(key, { at: Date.now(), data });
  if (seriesCache.size > 400) seriesCache.delete(seriesCache.keys().next().value);
  return data;
}

/** A day of closes per symbol for the list sparklines, in one multicall across every feed. */
async function sparks(ctx, symbols) {
  const hit = sparkCache.get('all');
  if (hit && Date.now() - hit.at < SERIES_TTL_MS) {
    const out = {};
    for (const s of symbols) if (hit.data[String(s).toUpperCase().replace(/C$/, '')]) out[s] = hit.data[String(s).toUpperCase().replace(/C$/, '')];
    return out;
  }
  const list = Array.from(new Set((symbols || []).map((s) => String(s).toUpperCase().replace(/C$/, '')))).filter(feedFor);
  const tips = await Promise.all(list.map((s) => tipOf(ctx, s)));
  const calls = [];
  const owner = [];
  for (let i = 0; i < list.length; i++) {
    const tip = tips[i];
    if (!tip) continue;
    const id = tip[0];
    for (let back = 1; back <= 24; back++) { calls.push({ address: feedFor(list[i]), abi: ROUND_ABI, functionName: 'getRoundData', args: [id - BigInt(back * 40)] }); owner.push(list[i]); }
  }
  const res = calls.length ? await rpcClient(ctx.cfg).multicall({ contracts: calls, allowFailure: true }).catch(() => []) : [];
  const data = {};
  for (let i = 0; i < res.length; i++) {
    const r = res[i];
    if (r.status !== 'success' || !r.result) continue;
    const price = Number(r.result[1]) / 1e8;
    const at = Number(r.result[3]) * 1000;
    if (!(price > 0) || !(at > 0)) continue;
    (data[owner[i]] = data[owner[i]] || []).push({ t: at, p: price });
  }
  for (const k of Object.keys(data)) data[k] = data[k].sort((a, b) => a.t - b.t).map((x) => x.p);
  sparkCache.set('all', { at: Date.now(), data });
  const out = {};
  for (const s of symbols || []) {
    const k = String(s).toUpperCase().replace(/C$/, '');
    if (data[k]) out[s] = data[k];
  }
  return out;
}

module.exports = { prices, usdOf, feedFor, FEEDS, TTL_MS, series, sparks, RANGE_MS };
