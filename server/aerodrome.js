'use strict';
/* Buying a tokenized stock with USDC, quoted and built entirely on chain.

   No aggregator API, no key, no third party service: we read Aerodrome pools over RPC, price
   the hop ourselves with the pool's own fee, and hand the person a transaction to sign.

   Aerodrome is the venue because it is where Base stock tokens actually trade, but the direct
   USDC/stock pools are dust (the NVDAc/USDC pool holds about half a cent), so the router tries
   one hop and then two: through AERO, and through WETH. Whichever returns more wins, and the
   best route is reported with its price impact against the Chainlink NAV price, so a thin pool
   cannot quietly hand someone a terrible fill.

   Nothing here is a typed-in number: reserves, fees and the NAV price are read live. */
const { createPublicClient, fallback, http, parseAbi, getAddress, encodeFunctionData, formatUnits } = require('viem');
const { base } = require('viem/chains');

const FACTORY = getAddress('0x420DD381b31aEf6683db6B902084cB0FFECe40Da'); // Aerodrome pool factory
const ROUTER = getAddress('0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43');  // Aerodrome router
const USDC = getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
const AERO = getAddress('0x940181a94A35A4569E4529A3CDfB74e38FD98631');
const WETH = getAddress('0x4200000000000000000000000000000000000006');
const ZERO = '0x0000000000000000000000000000000000000000';

// Aerodrome fees are expressed in hundredths of a basis point (1e6 = 100 percent). Read live,
// with this only as the fallback when the factory does not answer.
const FEE_SCALE = 1_000_000n;
const DEFAULT_FEE = 3_000n; // 0.30 percent, the volatile pool default
const MAX_HOPS = 2;

const FACTORY_ABI = parseAbi([
  'function getPool(address tokenA, address tokenB, bool stable) view returns (address)',
  'function getFee(address pool, bool stable) view returns (uint256)',
]);
const POOL_ABI = parseAbi([
  'function getReserves() view returns (uint256 reserve0, uint256 reserve1, uint256 blockTimestampLast)',
  'function token0() view returns (address)',
]);
const ROUTER_ABI = parseAbi([
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, (address from, address to, bool stable, address factory)[] routes, address to, uint256 deadline) returns (uint256[] amounts)',
]);
const ERC20_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
]);

let client = null, clientKey = '';
function rpc(cfg) {
  const urls = (cfg && cfg.base && Array.isArray(cfg.base.rpcs) && cfg.base.rpcs.length) ? cfg.base.rpcs : [String((cfg && cfg.base && cfg.base.rpc) || 'https://mainnet.base.org')];
  const key = urls.join(',');
  if (client && clientKey === key) return client;
  client = createPublicClient({ chain: base, transport: fallback(urls.map((u) => http(u, { timeout: 8_000 }))) });
  clientKey = key;
  return client;
}

// Pool lookups and fees change rarely; reserves change every block and are never cached.
const meta = new Map(); // key -> { at, pool, fee }
const META_TTL = 5 * 60 * 1000;

async function poolMeta(cfg, a, b) {
  const key = a.toLowerCase() + ':' + b.toLowerCase();
  const hit = meta.get(key);
  if (hit && Date.now() - hit.at < META_TTL) return hit;
  const c = rpc(cfg);
  // Aerodrome has both a volatile and a stable pool per pair; the stable one only makes sense
  // between two dollars, so volatile is tried first and stable kept as a fallback.
  for (const stable of [false, true]) {
    const pool = await c.readContract({ address: FACTORY, abi: FACTORY_ABI, functionName: 'getPool', args: [a, b, stable] }).catch(() => null);
    if (!pool || pool === ZERO) continue;
    const fee = await c.readContract({ address: FACTORY, abi: FACTORY_ABI, functionName: 'getFee', args: [pool, stable] }).catch(() => DEFAULT_FEE);
    const out = { at: Date.now(), pool: getAddress(pool), fee: BigInt(fee || DEFAULT_FEE), stable };
    meta.set(key, out);
    return out;
  }
  const none = { at: Date.now(), pool: null, fee: 0n, stable: false };
  meta.set(key, none);
  return none;
}

/** Constant product with the pool's own fee. Pure, exported for tests. */
function amountOutOf(amountIn, reserveIn, reserveOut, fee) {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  const f = FEE_SCALE - BigInt(fee);
  const inAfterFee = amountIn * f;
  return (inAfterFee * reserveOut) / (reserveIn * FEE_SCALE + inAfterFee);
}

async function hop(cfg, from, to, amountIn) {
  if (from.toLowerCase() === to.toLowerCase()) return { amountOut: amountIn, pool: null, fee: 0n, reserveIn: 0n, reserveOut: 0n };
  const m = await poolMeta(cfg, from, to);
  if (!m.pool) return null;
  const c = rpc(cfg);
  const [res, t0] = await Promise.all([
    c.readContract({ address: m.pool, abi: POOL_ABI, functionName: 'getReserves' }).catch(() => null),
    c.readContract({ address: m.pool, abi: POOL_ABI, functionName: 'token0' }).catch(() => null),
  ]);
  if (!res || !t0) return null;
  const fromIs0 = t0.toLowerCase() === from.toLowerCase();
  const reserveIn = fromIs0 ? res[0] : res[1];
  const reserveOut = fromIs0 ? res[1] : res[0];
  const amountOut = amountOutOf(amountIn, reserveIn, reserveOut, m.fee);
  if (amountOut <= 0n) return null;
  return { amountOut, pool: m.pool, fee: m.fee, reserveIn, reserveOut, stable: m.stable };
}

// Candidate paths. Two hops at most: more than that is a routing engine, not a payment app.
// Selling walks the same routes backwards, which is why both ends are named and not assumed.
function pathsFor(token, direction = 'buy') {
  if (direction === 'sell') {
    return [
      [token, USDC],
      [token, AERO, USDC],
      [token, WETH, USDC],
    ];
  }
  return [
    [USDC, token],
    [USDC, AERO, token],
    [USDC, WETH, token],
  ];
}

async function quotePath(cfg, path, amountIn) {
  let amount = amountIn;
  const hops = [];
  for (let i = 0; i < path.length - 1; i++) {
    const h = await hop(cfg, path[i], path[i + 1], amount);
    if (!h) return null;
    hops.push(Object.assign({ from: path[i], to: path[i + 1] }, h));
    amount = h.amountOut;
  }
  return { path, hops, amountOut: amount };
}

const ETH = (v) => Number(formatUnits(v, 18));

/**
 * Best route from USDC into `token` for `amountInMicro` USDC.
 * Returns the route, the expected out, the pool depth it will hit and the impact against NAV.
 */
async function quote(cfg, { token, amountInMicro, decimals = 8, navPrice, direction = 'buy' }) {
  const amountIn = BigInt(amountInMicro);
  if (amountIn <= 0n) throw new Error('swap_bad_amount');
  const dec = Number(decimals) || 8;
  const to = getAddress(token);
  const candidates = [];
  for (const path of pathsFor(to, direction)) {
    const q = await quotePath(cfg, path, amountIn).catch(() => null);
    if (q) candidates.push(q);
  }
  if (!candidates.length) return { ok: false, error: 'no_route', venue: 'aerodrome' };
  candidates.sort((a, b) => (a.amountOut > b.amountOut ? -1 : a.amountOut < b.amountOut ? 1 : 0));
  const best = candidates[0];
  const inUnits = Number(amountIn) / (direction === 'sell' ? 10 ** dec : 1e6);
  const outUnits = Number(best.amountOut) / (direction === 'sell' ? 1e6 : 10 ** dec);
  // Backwards on a sell: the stock is what leaves and the dollars are what arrive.
  const inUsd = direction === 'sell' ? (navPrice > 0 ? inUnits * navPrice : null) : inUnits;
  const outUsd = direction === 'sell' ? outUnits : (navPrice > 0 ? outUnits * navPrice : null);
  const impactPct = outUsd && inUsd > 0 ? Number((((outUsd - inUsd) / inUsd) * 100).toFixed(2)) : null;
  // 🚨 A pool can exist and hold almost nothing (the AERO/NVDAc pool held ONE wei when this was
  // written). "A route exists" is not "a route is usable", so the trade is only offered when the
  // fill is within a stated impact, and the reason is returned when it is not.
  const maxImpact = Number(process.env.DOVI_SWAP_MAX_IMPACT_PCT || 5);
  const usable = !!(impactPct !== null && impactPct >= -Math.abs(maxImpact) && outUsd > 0);
  const reason = usable ? null : (impactPct === null ? 'no_price' : 'thin_liquidity');
  // The thinnest pool on the route decides how much this trade moves the price.
  const thin = best.hops.reduce((m, h) => {
    if (!h.reserveIn || !h.reserveOut) return m;
    const ratio = Number(h.reserveIn) / Math.max(1, Number(h.reserveOut));
    return m === null || ratio < m.ratio ? { ratio, pool: h.pool, reserveIn: h.reserveIn, reserveOut: h.reserveOut } : m;
  }, null);
  return {
    ok: true,
    venue: 'aerodrome',
    path: best.path,
    hops: best.hops.map((h) => ({ pool: h.pool, from: h.from, to: h.to, stable: !!h.stable })),
    amountIn: String(amountIn),
    amountOut: String(best.amountOut),
    amountOutText: formatUnits(best.amountOut, direction === 'sell' ? 6 : dec),
    direction,
    minOut: String((best.amountOut * 99n) / 100n), // 1 percent slippage floor, signed into the tx
    inUsd,
    outUsd,
    impactPct,
    usable,
    reason,
    maxImpactPct: maxImpact,
    thinPool: thin && { pool: thin.pool, reserveIn: String(thin.reserveIn), reserveOut: String(thin.reserveOut) },
    hopsCount: best.path.length - 1,
    alternatives: candidates.slice(1).map((c) => ({ path: c.path, amountOut: String(c.amountOut) })),
  };
}

/** Approve plus swap, ready to sign. The approval is for exactly this trade. */
async function build(cfg, { token, amountInMicro, minOutMicro, recipient, deadlineSeconds = 900, direction = 'buy', quote: pre = null }) {
  const to = getAddress(token);
  const owner = getAddress(recipient);
  // Re-quoting here would price the trade a second time, and without the NAV price the re-quote
  // reads as "no price" and refuses a trade that was just shown as fine. The caller passes the
  // quote it displayed, so what was shown is what gets built.
  const q = pre || await quote(cfg, { token: to, amountInMicro, direction });
  if (!q.ok) throw new Error(q.error || 'no_route');
  if (!q.usable) throw new Error(q.reason === 'thin_liquidity' ? 'swap_thin_liquidity' : 'swap_no_price');
  const amountIn = BigInt(amountInMicro);
  const minOut = minOutMicro ? BigInt(minOutMicro) : BigInt(q.minOut);
  if (minOut <= 0n) throw new Error('swap_bad_min_out');
  const routes = q.hops.map((h) => ({ from: getAddress(h.from), to: getAddress(h.to), stable: !!h.stable, factory: FACTORY }));
  const deadline = BigInt(Math.floor(Date.now() / 1000) + Number(deadlineSeconds));
  const c = rpc(cfg);
  const tokenIn = direction === 'sell' ? to : USDC;
  const allowance = await c.readContract({ address: tokenIn, abi: ERC20_ABI, functionName: 'allowance', args: [owner, ROUTER] }).catch(() => 0n);
  const txs = [];
  if (allowance < amountIn) {
    txs.push({ to: tokenIn, value: '0', data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [ROUTER, amountIn] }), label: 'Approve ' + (direction === 'sell' ? 'the stock' : 'USDC') });
  }
  const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'swapExactTokensForTokens', args: [amountIn, minOut, routes, owner, deadline] });
  txs.push({ to: ROUTER, value: '0', data, label: (direction === 'sell' ? 'Sell ' : 'Buy ') + String(to).slice(0, 6) });
  return { quote: q, txs, router: ROUTER, factory: FACTORY, minOut: String(minOut), deadline: String(deadline) };
}

module.exports = { quote, build, amountOutOf, poolMeta, pathsFor, ROUTER, FACTORY, USDC, AERO, WETH, FEE_SCALE };
