'use strict';
/* Aero Slipstream, the concentrated-liquidity venue where the stock tokens actually have depth.

   The classic pools the rest of the stock path uses hold dust for most tickers, so a $1 buy can
   quote at a ten percent loss while the real market is a hundredth of that. Slipstream is the
   same protocol family as Uniswap v3: liquidity sits in ticks, and the pool is found by
   (tokenA, tokenB, tickSpacing). Aero's own MetaQuoter prices a route of pool addresses and its
   MetaRouter executes one, which is what this module speaks to.

   Addresses come from Aero's app configuration, not from a guess: the CL factory here is the one
   a live MSTRc/USDC pool reports as its own factory. */
const { createPublicClient, fallback, http, parseAbi, getAddress, encodeFunctionData, encodeAbiParameters } = require('viem');
const { base } = require('viem/chains');

const CL_FACTORY = getAddress('0x9CB220581b91b0C83223012FE69688b92aD07a76');
const META_QUOTER = getAddress('0x1dDfeC5058180C207F55BB77D95AcDd0d8227868');
const META_ROUTER = getAddress('0x0fEf9e88A7b76BCDBF451780C6774FE32965Ee98');
// Tick spacings the protocol can create. Ten is what the MSTRc pools use; the documented classes
// are 1, 50, 100, 200 and 2000, and asking about one that does not exist is free.
const SPACINGS = [10, 1, 50, 100, 200, 2000];

const FACTORY_ABI = parseAbi(['function getPool(address,address,int24) view returns (address)']);
const QUOTER_ABI = parseAbi(['function quoteExactInput(address[] pools, address tokenIn, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList)']);
const ROUTER_ABI = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']);

// The router's own struct for an exact-input swap, decoded from the command payload.
const SWAP_IN = {
  type: 'tuple',
  components: [
    { name: 'pools', type: 'address[]' },
    { name: 'tokenIn', type: 'address' },
    { name: 'amountIn', type: 'tuple', components: [{ name: 'mode', type: 'uint8' }, { name: 'value', type: 'uint256' }] },
    { name: 'payerIsUser', type: 'bool' },
    { name: 'minAmountOut', type: 'uint256' },
    { name: 'recipient', type: 'address' },
  ],
};
const CL_SWAP_EXACT_IN = 0x00;

let client = null; let clientKey = '';
function rpc(cfg) {
  const urls = (cfg && cfg.base && Array.isArray(cfg.base.rpcs) && cfg.base.rpcs.length) ? cfg.base.rpcs : [String((cfg && cfg.base && cfg.base.rpc) || 'https://mainnet.base.org')];
  const key = urls.join(',');
  if (client && clientKey === key) return client;
  client = createPublicClient({ chain: base, transport: fallback(urls.map((u) => http(u, { timeout: 8_000 }))) });
  clientKey = key;
  return client;
}

// Pool addresses change only when someone creates one, so they are cached per pair.
const pools = new Map();
async function poolsFor(cfg, a, b) {
  const key = String(a).toLowerCase() + ':' + String(b).toLowerCase();
  const hit = pools.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.list;
  const c = rpc(cfg);
  const found = [];
  for (const ts of SPACINGS) {
    const p = await c.readContract({ address: CL_FACTORY, abi: FACTORY_ABI, functionName: 'getPool', args: [a, b, ts] }).catch(() => null);
    if (p && p !== '0x0000000000000000000000000000000000000000') found.push({ pool: getAddress(p), tickSpacing: ts });
  }
  pools.set(key, { at: Date.now(), list: found });
  return found;
}

/**
 * Price a stock trade through Slipstream, in the same shape as the other venues.
 * Buying spends USDC (6 decimals), selling spends the stock (its own decimals).
 */
async function quote(cfg, { token, usdc, amountInMicro, decimals = 8, navPrice = null, direction = 'buy' }) {
  const amountIn = BigInt(amountInMicro);
  if (amountIn <= 0n) throw new Error('swap_bad_amount');
  const to = getAddress(token);
  const usd = getAddress(usdc);
  const tokenIn = direction === 'sell' ? to : usd;
  const list = await poolsFor(cfg, usd, to);
  if (!list.length) return { ok: false, error: 'no_route', venue: 'aero-cl' };
  const c = rpc(cfg);
  const found = [];
  for (const p of list) {
    const r = await c.simulateContract({ address: META_QUOTER, abi: QUOTER_ABI, functionName: 'quoteExactInput', args: [[p.pool], tokenIn, amountIn] }).catch(() => null);
    if (r && r.result && r.result[0] > 0n) found.push({ pool: p.pool, tickSpacing: p.tickSpacing, amountOut: r.result[0] });
  }
  if (!found.length) return { ok: false, error: 'no_route', venue: 'aero-cl' };
  found.sort((x, y) => (x.amountOut > y.amountOut ? -1 : x.amountOut < y.amountOut ? 1 : 0));
  const best = found[0];
  const inDecimals = direction === 'sell' ? Number(decimals) : 6;
  const outDecimals = direction === 'sell' ? 6 : Number(decimals);
  const inUnits = Number(amountIn) / 10 ** inDecimals;
  const outUnits = Number(best.amountOut) / 10 ** outDecimals;
  const inUsd = direction === 'sell' ? (navPrice > 0 ? inUnits * navPrice : null) : inUnits;
  const outUsd = direction === 'sell' ? outUnits : (navPrice > 0 ? outUnits * navPrice : null);
  const impactPct = outUsd && inUsd > 0 ? Number((((outUsd - inUsd) / inUsd) * 100).toFixed(2)) : null;
  const cap = Number(process.env.DOVI_SWAP_MAX_IMPACT_PCT || 5);
  const usable = !!(impactPct !== null && impactPct >= -Math.abs(cap) && outUsd > 0);
  return {
    ok: true, venue: 'aero-cl',
    path: [tokenIn, direction === 'sell' ? usd : to],
    pool: best.pool, tickSpacing: best.tickSpacing, hopsCount: 1,
    amountIn: String(amountIn), amountOut: best.amountOut.toString(),
    amountOutText: (Number(best.amountOut) / 10 ** outDecimals).toString(),
    minOut: ((best.amountOut * 99n) / 100n).toString(),
    inUsd, outUsd, impactPct, usable,
    reason: usable ? null : (impactPct === null ? 'no_price' : 'thin_liquidity'),
    maxImpactPct: cap,
    alternatives: found.slice(1).map((f) => ({ pool: f.pool, tickSpacing: f.tickSpacing, amountOut: f.amountOut.toString() })),
  };
}

/** The exact-input payload the MetaRouter decodes. Mode 0 is an exact amount. */
function swapInput({ pools, tokenIn, amountIn, minOut, recipient }) {
  return encodeAbiParameters([SWAP_IN], [{
    pools: pools.map(getAddress), tokenIn: getAddress(tokenIn),
    amountIn: { mode: 0, value: BigInt(amountIn) },
    payerIsUser: true,
    minAmountOut: BigInt(minOut),
    recipient: getAddress(recipient),
  }]);
}

/** Approve plus one MetaRouter call, ready to sign. */
async function build(cfg, { token, usdc, amountInMicro, minOutMicro, recipient, direction = 'buy', decimals = 8, quote: pre = null, navPrice = null }) {
  const q = pre || await quote(cfg, { token, usdc, amountInMicro, decimals, navPrice, direction });
  if (!q.ok) throw new Error(q.error || 'no_route');
  if (!q.usable) throw new Error(q.reason === 'thin_liquidity' ? 'swap_thin_liquidity' : 'swap_no_price');
  const to = getAddress(token);
  const owner = getAddress(recipient);
  const tokenIn = direction === 'sell' ? to : getAddress(usdc);
  const amountIn = BigInt(amountInMicro);
  const minOut = minOutMicro ? BigInt(minOutMicro) : BigInt(q.minOut);
  if (minOut <= 0n) throw new Error('swap_bad_min_out');
  const c = rpc(cfg);
  const ERC20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)']);
  const allowance = await c.readContract({ address: tokenIn, abi: ERC20, functionName: 'allowance', args: [owner, META_ROUTER] }).catch(() => 0n);
  const txs = [];
  if (allowance < amountIn) txs.push({ to: tokenIn, value: '0', data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [META_ROUTER, amountIn] }), label: 'Approve ' + (direction === 'sell' ? 'the stock' : 'USDC') });
  const input = swapInput({ pools: [getAddress(q.pool)], tokenIn, amountIn, minOut, recipient: owner });
  // A deadline is part of the call, so a signed swap cannot sit around and fill later at a price
  // nobody agreed to.
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
  txs.push({ to: META_ROUTER, value: '0', data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'execute', args: ['0x' + CL_SWAP_EXACT_IN.toString(16).padStart(2, '0'), [input], deadline] }), label: (direction === 'sell' ? 'Sell ' : 'Buy ') + String(to).slice(0, 6) });
  return { quote: q, txs, router: META_ROUTER, quoter: META_QUOTER, factory: CL_FACTORY, minOut: String(minOut) };
}

module.exports = { quote, build, swapInput, poolsFor, CL_FACTORY, META_QUOTER, META_ROUTER, SPACINGS };
