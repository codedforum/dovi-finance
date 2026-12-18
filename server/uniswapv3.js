'use strict';
/* Buying a tokenized stock with USDC on Uniswap V3, quoted on chain.

   Same principle as server/aerodrome.js: no aggregator API, no key, no signature. We ask the
   protocol's own Quoter, and we hand over an approve plus one swap call, which is exactly what
   DOVI's smart-account wallet can already sign.

   This exists because Aerodrome's stock pools are dust (the AERO/NVDAc pool held one wei),
   while the Uniswap 0.3 percent pools carry real depth: 5 USDC quoted 0.0366 NVDAc, within a
   tenth of a percent of the venue that needs an EIP-712 signature we cannot produce. */
const { createPublicClient, fallback, http, parseAbi, getAddress, encodeFunctionData, formatUnits } = require('viem');
const { base } = require('viem/chains');

const QUOTER = getAddress('0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a');      // QuoterV2
const ROUTER = getAddress('0x2626664c2603336E57B271c5C0b26F421741e481');      // SwapRouter02
const USDC = getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
const ZERO = '0x0000000000000000000000000000000000000000';

const QUOTER_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);
const ROUTER_ABI = parseAbi([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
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

// Fee tiers worth asking about. A tier with no initialised pool throws, which is not an error.
const TIERS = [100, 500, 3000, 10000];

/* Which way the trade runs. Selling is the same pool walked backwards: the stock goes in and USDC
   comes out, so both the legs and the decimals swap over. */
function legs(token, direction, decimals = 8) {
  const dec = Number(decimals) || 8;
  return direction === 'sell'
    ? { tokenIn: getAddress(token), tokenOut: USDC, inDecimals: dec, outDecimals: 6 }
    : { tokenIn: USDC, tokenOut: getAddress(token), inDecimals: 6, outDecimals: dec };
}

async function quoteTier(cfg, pair, amountIn, fee) {
  try {
    const r = await rpc(cfg).readContract({
      address: QUOTER, abi: QUOTER_ABI, functionName: 'quoteExactInputSingle',
      args: [{ tokenIn: pair.tokenIn, tokenOut: pair.tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
    });
    const out = r[0];
    return out > 0n ? { fee, amountOut: out } : null;
  } catch (e) { return null; }
}

/** Best single-pool quote for `amountInMicro` USDC into `token`. */
async function quote(cfg, { token, amountInMicro, decimals = 8, navPrice, maxImpactPct, direction = 'buy' }) {
  const amountIn = BigInt(amountInMicro);
  if (amountIn <= 0n) throw new Error('swap_bad_amount');
  const pair = legs(token, direction, decimals);
  const found = [];
  for (const fee of TIERS) {
    const q = await quoteTier(cfg, pair, amountIn, fee);
    if (q) found.push(q);
  }
  if (!found.length) return { ok: false, error: 'no_route', venue: 'uniswap' };
  found.sort((a, b) => (a.amountOut > b.amountOut ? -1 : a.amountOut < b.amountOut ? 1 : 0));
  const best = found[0];
  const inUnits = Number(amountIn) / 10 ** pair.inDecimals;
  const outUnits = Number(best.amountOut) / 10 ** pair.outDecimals; // stock tokens carry 8 decimals
  // On a sell the dollars are on the way in and the stock is what leaves, so the two sides of the
  // impact calculation trade places. Getting this backwards marks every good sell as thin.
  const inUsd = direction === 'sell' ? (navPrice > 0 ? inUnits * navPrice : null) : inUnits;
  const outUsd = direction === 'sell' ? outUnits : (navPrice > 0 ? outUnits * navPrice : null);
  const impactPct = outUsd && inUsd > 0 ? Number((((outUsd - inUsd) / inUsd) * 100).toFixed(2)) : null;
  const cap = Number(maxImpactPct || process.env.DOVI_SWAP_MAX_IMPACT_PCT || 5);
  const usable = !!(impactPct !== null && impactPct >= -Math.abs(cap) && outUsd > 0);
  return {
    ok: true,
    venue: 'uniswap',
    path: [pair.tokenIn, pair.tokenOut],
    direction,
    hopsCount: 1,
    fee: best.fee,
    amountIn: String(amountIn),
    amountOut: String(best.amountOut),
    amountOutText: formatUnits(best.amountOut, pair.outDecimals),
    impactPct,
    usable,
    reason: usable ? null : (impactPct === null ? 'no_price' : 'thin_liquidity'),
    inUsd,
    outUsd,
    tiers: found.map((f) => ({ fee: f.fee, amountOut: String(f.amountOut) })),
  };
}

/** Approve plus one swap, ready to sign. Approval is exact, never unlimited. */
async function build(cfg, { token, amountInMicro, minOutMicro, recipient, quote: pre, direction = 'buy' }) {
  const pair = legs(token, direction);
  const owner = getAddress(recipient);
  const q = pre || await quote(cfg, { token, amountInMicro, direction });
  if (!q.ok) throw new Error(q.error || 'no_route');
  if (!q.usable) throw new Error(q.reason === 'thin_liquidity' ? 'swap_thin_liquidity' : 'swap_no_price');
  const amountIn = BigInt(amountInMicro);
  const minOut = minOutMicro ? BigInt(minOutMicro) : (BigInt(q.amountOut) * 99n) / 100n;
  if (minOut <= 0n) throw new Error('swap_bad_min_out');
  const c = rpc(cfg);
  const allowance = await c.readContract({ address: pair.tokenIn, abi: ERC20_ABI, functionName: 'allowance', args: [owner, ROUTER] }).catch(() => 0n);
  const txs = [];
  if (allowance < amountIn) {
    txs.push({ to: pair.tokenIn, value: '0', data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [ROUTER, amountIn] }), label: 'Approve ' + (direction === 'sell' ? 'the stock' : 'USDC') });
  }
  const data = encodeFunctionData({
    abi: ROUTER_ABI, functionName: 'exactInputSingle',
    args: [{ tokenIn: pair.tokenIn, tokenOut: pair.tokenOut, fee: q.fee, recipient: owner, amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }],
  });
  txs.push({ to: ROUTER, value: '0', data, label: direction === 'sell' ? 'Sell' : 'Buy' });
  return { quote: q, txs, router: ROUTER, quoter: QUOTER, minOut: String(minOut), venue: 'uniswap' };
}

module.exports = { quote, build, legs, TIERS, QUOTER, ROUTER, USDC };
