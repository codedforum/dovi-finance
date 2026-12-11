'use strict';
/* Flash, the aggregated stock venue.

   The parts that matter and cannot be checked by eye: the amount conversion between base units and
   the decimal string Flash speaks, the impact normalisation, and the smart-wallet signature
   wrapper, which must match the CDP SDK byte for byte or the order is rejected as unsigned. */
const test = require('node:test');
const assert = require('node:assert/strict');
const flash = require('../server/flash');

const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';

function withFetch(reply, fn) {
  const calls = [];
  const real = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
    const r = typeof reply === 'function' ? reply(calls.length) : reply;
    return { ok: r.ok !== false, status: r.status || 200, json: async () => r.body };
  };
  return Promise.resolve(fn(calls)).finally(() => { global.fetch = real; });
}

test('a dollar amount becomes the decimal string Flash expects, in the spent asset', () => {
  assert.equal(flash.qtyText('1000000', 'buy', 8), '1');
  assert.equal(flash.qtyText('1500000', 'buy', 8), '1.5');
  assert.equal(flash.qtyText('12345678', 'sell', 8), '0.12345678');
  assert.equal(flash.qtyText('12345678', 'buy', 8), '12.345678', 'a buy is always USDC, 6 decimals');
});

test('a quote is normalised to DOVI units: percent impact, base-unit output, the signing material', async () => {
  const env = { DOVI_FLASH_KEY: 'test-key' };
  await withFetch({ body: {
    quoteId: 'q_1', estimatedPriceImpact: '-0.008396', recommendedSlippage: '0.05',
    from: { asset: 'contra', amount: '1', notional: '1' },
    to: { asset: 'target', amount: '0.00785416', notional: '0.9923' },
    fees: { estimatedFeeNotional: '0' },
    evm: { orderTypedData: '{"domain":{}}', approveTx: { to: USDC, data: '0xabcd', value: '0' } },
  } }, async (calls) => {
    const q = await flash.quote(env, { token: NVDA, usdc: USDC, amountInMicro: '1000000', direction: 'buy', decimals: 8, funder: '0xEa49c6c40E9Dc3f12b136d3Fc7A7cbA8aB9031e9' });
    assert.equal(q.impactPct, -0.84, 'a fraction becomes a percent');
    assert.equal(q.amountOut, '785416', 'the decimal output is read at the stock decimals');
    assert.equal(q.usable, true);
    assert.equal(q.venue, 'flash');
    assert.equal(q.approveTx.data, '0xabcd');
    assert.equal(q.orderTypedData, '{"domain":{}}');
    // The request: market order, funder present so the payload is real, key only in the header.
    const sent = calls[0];
    assert.equal(sent.url, 'https://flash.definitive.fi/v1/quote');
    assert.equal(sent.opts.headers['x-definitive-api-key'], 'test-key');
    assert.deepEqual(sent.body, { targetChain: 'base', contraChain: 'base', targetAsset: NVDA, contraAsset: USDC, side: 'buy', qty: '1', orderType: 'market', funderAddress: '0xEa49c6c40E9Dc3f12b136d3Fc7A7cbA8aB9031e9' });
  });
});

test('a thin or priceless route is not usable, and says which', async () => {
  const env = { DOVI_FLASH_KEY: 'k' };
  await withFetch({ body: { quoteId: 'q', estimatedPriceImpact: '-0.31', from: { notional: '1' }, to: { amount: '0.001', notional: '0.69' } } }, async () => {
    const q = await flash.quote(env, { token: NVDA, usdc: USDC, amountInMicro: '1000000', decimals: 8 });
    assert.equal(q.usable, false);
    assert.equal(q.reason, 'thin_liquidity');
  });
  await withFetch({ body: { quoteId: 'q', from: { notional: '1' }, to: { amount: '0.001', notional: '0.69' } } }, async () => {
    const q = await flash.quote(env, { token: NVDA, usdc: USDC, amountInMicro: '1000000', decimals: 8 });
    assert.equal(q.impactPct, null);
    assert.equal(q.reason, 'no_price');
  });
});

test('an order is only submitted with a signature, and carries the quote typed data back', async () => {
  const env = { DOVI_FLASH_KEY: 'k' };
  await assert.rejects(flash.order(env, { targetAsset: NVDA, contraAsset: USDC, side: 'buy', qty: '1', funderAddress: '0xabc' }), (e) => e.code === 'flash_unsigned');
  await withFetch({ body: { orderId: 'ord_1' } }, async (calls) => {
    const r = await flash.order(env, { targetAsset: NVDA, contraAsset: USDC, side: 'buy', qty: '1', funderAddress: '0xabc', quoteId: 'q_1', evmOrderTypedData: '{"a":1}', userSignature: '0xsig', maxSlippage: '0.01' });
    assert.equal(r.orderId, 'ord_1');
    assert.equal(calls[0].body.userSignature, '0xsig');
    assert.equal(calls[0].body.evmOrderTypedData, '{"a":1}');
    assert.equal(calls[0].body.quoteId, 'q_1');
  });
});

test('their errors are reported, not swallowed, and a bad key is not the caller\'s fault', async () => {
  const env = { DOVI_FLASH_KEY: 'k' };
  await withFetch({ ok: false, status: 400, body: { error: { code: 'bad_qty', message: 'qty too small' } } }, async () => {
    await assert.rejects(flash.quote(env, { token: NVDA, usdc: USDC, amountInMicro: '1', decimals: 8 }), (e) => e.code === 'bad_qty' && e.status === 400 && /qty too small/.test(e.message));
  });
  await withFetch({ ok: false, status: 401, body: { error: { code: 'unauthorized', message: 'nope' } } }, async () => {
    await assert.rejects(flash.quote(env, { token: NVDA, usdc: USDC, amountInMicro: '1', decimals: 8 }), (e) => e.status === 502);
  });
});

test('with no key the venue is simply off', async () => {
  assert.equal(flash.enabled({}), false);
  assert.equal(flash.enabled({ DOVI_FLASH_KEY: 'k' }), true);
  await assert.rejects(flash.quote({}, { token: NVDA, usdc: USDC, amountInMicro: '1', decimals: 8 }), (e) => e.code === 'flash_off');
});

// --- the smart wallet signature, which must match the CDP SDK exactly ---------------------

const sdk = require('../node_modules/@coinbase/cdp-sdk/_cjs/actions/evm/signAndWrapTypedDataForSmartAccount.js');
const { hashTypedData } = require('viem');

// The same function the client ships (public/js/wallet.js), kept in step by this test.
function wrapSmartSignature(sig, ownerIndex) {
  const hex = String(sig || '').replace(/^0x/, '');
  const data = hex.slice(0, 130);
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const padded = data.padEnd(Math.ceil(data.length / 64) * 64, '0');
  // abi.encode of one tuple: the tuple is dynamic (it holds bytes), so it sits behind an offset.
  return '0x' + word(0x20) + word(ownerIndex) + word(0x40) + word(data.length / 2) + padded;
}

test('the signature wrapper is byte for byte what the CDP SDK produces', () => {
  const sig = '0x' + Array.from({ length: 65 }, (_, i) => ((i * 37 + 11) % 256).toString(16).padStart(2, '0')).join('');
  for (const idx of [0, 1, 3]) {
    assert.equal(wrapSmartSignature(sig, idx), sdk.createSmartAccountSignatureWrapper({ signatureHex: sig, ownerIndex: idx }), 'owner index ' + idx);
  }
});

test('the replay-safe typed data is the one the wallet validates', () => {
  const typed = { domain: { name: 'Flash', version: '1', chainId: 8453, verifyingContract: '0x00000000000000000000000000000000000000f1' }, types: { Order: [{ name: 'amount', type: 'uint256' }] }, primaryType: 'Order', message: { amount: 123n } };
  const smart = '0xEa49c6c40E9Dc3f12b136d3Fc7A7cbA8aB9031e9';
  const fromSdk = sdk.createReplaySafeTypedData({ typedData: typed, chainId: 8453n, smartAccountAddress: smart });
  const mine = {
    domain: { name: 'Coinbase Smart Wallet', version: '1', chainId: 8453, verifyingContract: smart },
    types: {
      EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }].map((x) => x),
      CoinbaseSmartWalletMessage: [{ name: 'hash', type: 'bytes32' }],
    },
    primaryType: 'CoinbaseSmartWalletMessage',
    message: { hash: hashTypedData(typed) },
  };
  assert.deepEqual(mine, JSON.parse(JSON.stringify(fromSdk, (k, v) => (typeof v === 'bigint' ? v.toString() : v)), (k, v) => v));
  assert.equal(hashTypedData(mine), hashTypedData(fromSdk), 'and hashes the same');
});

test('the client and the routes are wired: sign, then submit', () => {
  const fs = require('node:fs');
  const w = fs.readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'wallet.js'), 'utf8');
  assert.match(w, /export async function signTypedData/);
  assert.match(w, /sdk\.signEvmTypedData\(\{ evmAccount: String\(owner\), typedData: prep\.replaySafe \}\)/, 'signs the replay-safe message with the owner');
  assert.match(w, /function wrapSmartSignature/, 'and wraps it the way the smart wallet validates');
  const app = fs.readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  for (const r of ['/api/wallet/typed-data', '/api/stocks/flash/quote', '/api/stocks/flash/order', '/api/stocks/flash/allowance']) assert.ok(app.includes("'" + r + "'"), r);
  assert.match(app, /qty: flash\.qtyText\(amountInMicro, direction, t\.decimals\)/, 'the size is rebuilt server side');
});
