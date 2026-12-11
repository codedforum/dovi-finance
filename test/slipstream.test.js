'use strict';
/* Slipstream, the concentrated-liquidity venue.

   Its quoting needs a chain, so what is tested here is the part that would silently send money
   to the wrong place: the exact payload the MetaRouter decodes. A wrong field order or a wrong
   spend mode is a revert at best, and a swap of the wrong size at worst. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeAbiParameters } = require('viem');
const slip = require('../server/slipstream');

const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const POOL = '0x66DCd42E6314B287110922AE36cB2a8bdEECc153';
const ME = '0xEa49c6c40E9Dc3f12b136d3Fc7A7cbA8aB9031e9';

const SHAPE = [{
  type: 'tuple',
  components: [
    { name: 'pools', type: 'address[]' },
    { name: 'tokenIn', type: 'address' },
    { name: 'amountIn', type: 'tuple', components: [{ name: 'mode', type: 'uint8' }, { name: 'value', type: 'uint256' }] },
    { name: 'payerIsUser', type: 'bool' },
    { name: 'minAmountOut', type: 'uint256' },
    { name: 'recipient', type: 'address' },
  ],
}];

test('the swap payload decodes back to exactly what was asked for', () => {
  const data = slip.swapInput({ pools: [POOL], tokenIn: USDC, amountIn: 250000n, minOut: 3500n, recipient: ME });
  const [v] = decodeAbiParameters(SHAPE, data);
  assert.deepEqual(v.pools, [POOL]);
  assert.equal(v.tokenIn, USDC);
  assert.equal(v.amountIn.mode, 0, 'an exact amount, never a percentage of the wallet');
  assert.equal(v.amountIn.value, 250000n);
  assert.equal(v.payerIsUser, true, 'the user pays the pool, so the router pulls from them');
  assert.equal(v.minAmountOut, 3500n);
  assert.equal(v.recipient, ME);
});

test('the venue is described with the addresses it will actually use', () => {
  assert.equal(slip.CL_FACTORY, '0x9CB220581b91b0C83223012FE69688b92aD07a76');
  assert.equal(slip.META_ROUTER, '0x0fEf9e88A7b76BCDBF451780C6774FE32965Ee98');
  assert.equal(slip.META_QUOTER, '0x1dDfeC5058180C207F55BB77D95AcDd0d8227868');
  assert.ok(slip.SPACINGS.includes(10), 'the spacing the stock pools use is asked about');
});

test('the stock route is a first-class venue in the app', () => {
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  assert.match(app, /require\('\.\/slipstream'\)\.quote\(ctx\.cfg/);
  assert.match(app, /r\.best\.venue === 'aero-cl' \? await require\('\.\/slipstream'\)\.build/);
});
