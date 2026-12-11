'use strict';
/* Definitive Flash as a second stock venue.

   DOVI's own pools are read on chain, which is transparent and keyless, but the real depth for the
   tokenized stocks is spread across many venues and concentrated-liquidity pools. Flash aggregates
   them, so when our route is thin or clearly worse, this asks Flash for a price and offers it.

   The API key never leaves the server: the browser only ever sees a quote, the transactions it must
   send, and the EIP-712 payload it must sign. Execution is quote, approve, sign, submit, and the
   funder's own wallet signs the order. */

const { parseUnits, formatUnits } = require('viem');

const BASE = () => String(process.env.DOVI_FLASH_URL || 'https://flash.definitive.fi/v1').replace(/\/$/, '');
const TIMEOUT_MS = 9000;

class FlashError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'FlashError'; this.code = code; this.status = status; }
}

function key(env = process.env) {
  return env.DOVI_FLASH_KEY || env.FLASH_API_KEY || env.DEFINITIVE_API_KEY || null;
}
function enabled(env = process.env) { return !!key(env); }

async function call(env, path, body) {
  const k = key(env);
  if (!k) throw new FlashError('flash_off', 'The market venue is not switched on.', 503);
  let r;
  try {
    r = await fetch(BASE() + path, {
      method: 'POST',
      headers: { 'x-definitive-api-key': k, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new FlashError('flash_unreachable', 'The market venue did not answer. Try again.', 503);
  }
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    const err = (j && j.error) || {};
    // Their failures are the caller's only when they are about the request.
    const status = r.status === 401 || r.status === 403 ? 502 : (r.status === 429 ? 429 : 400);
    throw new FlashError(String(err.code || 'flash_' + r.status), String(err.message || 'The market venue refused that.'), status);
  }
  return j;
}

/** A buy is sized in USDC (6 decimals), a sell in the stock's own units (8). */
function qtyText(amountInMicro, direction, decimals) {
  return formatUnits(BigInt(amountInMicro), direction === 'sell' ? Number(decimals) : 6);
}

/**
 * Price a stock trade on Flash. `funder` is the wallet that will sign, and is what makes the
 * response carry the signing payloads: without it Flash returns an empty typed data.
 */
async function quote(env, { token, usdc, amountInMicro, direction = 'buy', decimals = 8, funder = null, slippage = null, maxImpact = null }) {
  const side = direction === 'sell' ? 'sell' : 'buy';
  const body = {
    targetChain: 'base', contraChain: 'base',
    targetAsset: String(token), contraAsset: String(usdc),
    side, qty: qtyText(amountInMicro, side, decimals), orderType: 'market',
  };
  if (funder) body.funderAddress = String(funder);
  if (slippage) body.maxSlippage = String(slippage);
  if (maxImpact) body.maxPriceImpact = String(maxImpact);
  const j = await call(env, '/quote', body);
  const outAmount = j && j.to && j.to.amount != null ? String(j.to.amount) : null;
  const outMicro = outAmount == null ? null : parseUnits(outAmount, side === 'sell' ? 6 : Number(decimals));
  const inUsd = j && j.from && j.from.notional != null ? Number(j.from.notional) : null;
  const outUsd = j && j.to && j.to.notional != null ? Number(j.to.notional) : null;
  const rawImpact = j && j.estimatedPriceImpact != null ? Number(j.estimatedPriceImpact) : null;
  // Flash states impact as a fraction (-0.0084); the rest of DOVI speaks percent.
  const impactPct = rawImpact == null || !Number.isFinite(rawImpact) ? null : Number((rawImpact * 100).toFixed(2));
  const cap = Number(maxImpact ? Number(maxImpact) * 100 : (process.env.DOVI_SWAP_MAX_IMPACT_PCT || 5));
  const usable = !!(impactPct !== null && impactPct >= -Math.abs(cap) && outMicro != null && outMicro > 0n);
  return {
    ok: true, venue: 'flash', quoteId: j.quoteId || null,
    symbol: null, direction: side,
    amountIn: String(amountInMicro), amountOut: outMicro == null ? null : outMicro.toString(),
    amountOutText: outAmount, inUsd, outUsd, impactPct, usable,
    reason: usable ? null : (impactPct === null ? 'no_price' : 'thin_liquidity'),
    feesUsd: j && j.fees && j.fees.estimatedFeeNotional != null ? Number(j.fees.estimatedFeeNotional) : null,
    recommendedSlippage: j && j.recommendedSlippage != null ? String(j.recommendedSlippage) : null,
    // What the wallet has to do, and what it has to sign. None of this is a secret.
    approveTx: j && j.evm && j.evm.approveTx ? { to: j.evm.approveTx.to, data: j.evm.approveTx.data, value: j.evm.approveTx.value ? String(j.evm.approveTx.value) : '0' } : null,
    orderTypedData: j && j.evm && j.evm.orderTypedData ? String(j.evm.orderTypedData) : null,
    permitTypedData: j && j.evm && j.evm.permitTypedData ? String(j.evm.permitTypedData) : null,
  };
}

/** Submit a signed order. The signature is over the typed data Flash itself returned. */
async function order(env, { targetChain = 'base', contraChain = 'base', targetAsset, contraAsset, side, qty, funderAddress, quoteId, evmOrderTypedData, userSignature, evmPermitTypedData = null, evmPermitSignature = null, maxSlippage = null, maxPriceImpact = null }) {
  if (!userSignature) throw new FlashError('flash_unsigned', 'The order was not signed.', 400);
  const body = {
    targetChain, contraChain, targetAsset, contraAsset, side, qty,
    orderType: 'market', funderAddress, userSignature,
    ...(quoteId ? { quoteId } : {}),
    ...(evmOrderTypedData ? { evmOrderTypedData } : {}),
    ...(evmPermitTypedData ? { evmPermitTypedData } : {}),
    ...(evmPermitSignature ? { evmPermitSignature } : {}),
    ...(maxSlippage ? { maxSlippage } : {}),
    ...(maxPriceImpact ? { maxPriceImpact } : {}),
  };
  const j = await call(env, '/order', body);
  return { ok: true, orderId: j && j.orderId ? String(j.orderId) : null };
}

module.exports = { FlashError, enabled, key, quote, order, qtyText };
