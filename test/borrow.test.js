'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const b = require('../server/borrow');

/* one stock token worth $100: collateral 1e8 (8 decimals), oracle price 1e30 so that
   1e8 * 1e30 / 1e36 = 1e2 = $100 in USDC base units (6 decimals is 1e8, see below) */
const ONE_STOCK = 100000000n;
const PRICE_100 = 10n ** 36n; // the oracle's 1e36 scale, so 1e8 collateral units read as $100
const USDC = (d) => BigInt(Math.round(d * 1e6));

test('collateral value follows collateral * price / 1e36', () => {
  assert.equal(b.collateralValue({ collateral: ONE_STOCK, oraclePrice: PRICE_100 }), 100n * 10n ** 6n);
});

test('health factor is value * lltv / debt, and null with no debt', () => {
  const hf = b.healthFactor({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: USDC(50) });
  assert.equal(hf, 1540000000000000000n, '1.54 at 77% with $50 of debt on $100');
  assert.equal(b.healthFactor({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: 0n }), null);
});

test('liquidation price is the price where health is exactly 1', () => {
  const p = b.liquidationPrice({ collateral: ONE_STOCK, lltv: 770000000000000000n, debt: USDC(50) });
  const hf = b.healthFactor({ collateral: ONE_STOCK, oraclePrice: p, lltv: 770000000000000000n, debt: USDC(50) });
  assert.ok(hf >= 9999n * 10n ** 14n && hf <= 10n ** 18n, 'at that price the health factor is 1, got ' + hf);
});

test('headroom keeps the 1.5 floor', () => {
  const room = b.headroom({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: 0n });
  assert.equal(room, USDC(51.333333), '$77 / 1.5, rounded down');
});

test('debt in shares rounds up with Morpho\'s virtual shares', () => {
  assert.equal(b.borrowAssetsUp({ shares: 0n, totalAssets: 0n, totalShares: 0n }), 0n);
  assert.equal(b.borrowAssetsUp({ shares: 1500000n, totalAssets: 2000000n, totalShares: 3000000n }), 750001n);
  const down = (1500000n * 2000001n) / 4000000n;
  assert.ok(b.borrowAssetsUp({ shares: 1500000n, totalAssets: 2000000n, totalShares: 3000000n }) > down, 'rounding up, never down');
});

test('one position view carries value, health, ltv and the liquidation price', () => {
  const v = b.positionView({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: USDC(50) });
  assert.equal(v.collateralValue, 100n * 10n ** 6n);
  assert.equal(v.healthWad, 1540000000000000000n);
  assert.equal(v.ltvWad, 500000000000000000n, 'half of the collateral value borrowed');
  assert.ok(v.liquidationPrice > 0n);
  assert.equal(b.positionView({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: 0n }).healthWad, null);
  assert.equal(b.liquidationPrice({ collateral: ONE_STOCK, lltv: 770000000000000000n, debt: 0n }), null, 'no debt, no liquidation price');
});

test('the oracle price becomes a plain dollar price per whole token', () => {
  // the live NVDAc 77 percent market oracle, 8 decimal stock, USDC loan
  assert.equal(b.oracleUsdMicro({ oraclePrice: 1279878156324642128312990668283233773n, collateralDecimals: 8 }), 127987815n);
  assert.equal(b.oracleUsdMicro({ oraclePrice: 10n ** 36n, collateralDecimals: 8 }), 100000000n);
  assert.throws(() => b.oracleUsdMicro({ oraclePrice: 1n, collateralDecimals: 99 }), (e) => e.code === 'bad_decimals');
});

test('a what-if borrow reports the new health and refuses what checkBorrow refuses', () => {
  const w = b.whatIfBorrow({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: 0n, amountMicro: USDC(25) });
  assert.equal(w.debtAfter, USDC(25));
  assert.equal(w.healthWad, 3080000000000000000n, '77 / 25 = 3.08');
  assert.throws(() => b.whatIfBorrow({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: 0n, amountMicro: USDC(51) }), (e) => e.code === 'above_cap');
});

test('a borrow is refused above the cap, the outstanding limit, the lltv cap or the floor', () => {
  const base = { lltv: 770000000000000000n, amountMicro: USDC(10), outstandingMicro: 0n, collateral: ONE_STOCK, oraclePrice: PRICE_100, debt: 0n };
  assert.equal(b.checkBorrow(base).ok, true);
  assert.throws(() => b.checkBorrow({ ...base, amountMicro: USDC(51) }), (e) => e.code === 'above_cap');
  assert.throws(() => b.checkBorrow({ ...base, outstandingMicro: USDC(195) }), (e) => e.code === 'above_outstanding');
  assert.throws(() => b.checkBorrow({ ...base, lltv: 980000000000000000n }), (e) => e.code === 'lltv_too_high');
  assert.equal(b.checkBorrow({ ...base, amountMicro: USDC(50), debt: 0n }).ok, true, 'exactly the cap is allowed');
  const tight = b.checkBorrow({ ...base, amountMicro: USDC(20), debt: USDC(30) });
  assert.equal(tight.ok, true);
  assert.throws(() => b.checkBorrow({ ...base, amountMicro: USDC(25), debt: USDC(30) }), (e) => e.code === 'too_risky');
});

test('the protect plan says what it takes to get back to the floor, capped by the wallet', () => {
  // one stock at $100, 77 percent, $70 owed: health 1.1, under the 1.5 floor
  const base = { collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: USDC(70) };
  const need = b.protectPlan({ ...base, usdc: USDC(100), stock: 0n });
  assert.ok(need.repayNeed > 0n);
  assert.equal(need.canRepay, true);
  assert.equal(need.repay, need.repayNeed, 'the whole need when the wallet covers it');
  const hf = b.healthFactor({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: USDC(70) - need.repay });
  assert.ok(hf >= 1500000000000000000n, 'at the floor or above it, never under');
  // the wallet is the cap, and the plan is honest that it does not reach the floor
  const short = b.protectPlan({ ...base, usdc: USDC(5), stock: 0n });
  assert.equal(short.repay, USDC(5));
  assert.equal(short.canRepay, false);
  assert.ok(short.repayHealth < 1500000000000000000n);
  // collateral instead: half a token is more than enough for the same position
  const more = b.protectPlan({ ...base, usdc: 0n, stock: ONE_STOCK / 2n });
  assert.ok(more.supplyNeed > 0n);
  assert.equal(more.canSupply, true);
  const hf2 = b.healthFactor({ collateral: ONE_STOCK + more.supply, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: USDC(70) });
  assert.ok(hf2 >= 1500000000000000000n);
  // already healthy: nothing to do
  const fine = b.protectPlan({ collateral: ONE_STOCK, oraclePrice: PRICE_100, lltv: 770000000000000000n, debt: USDC(40), usdc: USDC(1), stock: 1n });
  assert.equal(fine.repayNeed, 0n);
  assert.equal(fine.supplyNeed, 0n);
  assert.equal(fine.canRepay, false);
  assert.equal(b.protectPlan({ ...base, debt: 0n }), null, 'no debt, nothing to protect');
});

test('interest accrues with Morpho\'s own compounded series', () => {
  const r = 10n ** 10n; // 1e-8 per second, about 31.5 percent a year
  assert.equal(b.taylorCompounded(r, 0n), 0n);
  assert.equal(b.taylorCompounded(r, 1n), r + (r * r) / (2n * 10n ** 18n), 'the series, not just the first term');
  assert.equal(b.taylorCompounded(r, 2n), 2n * r + ((2n * r) * (2n * r)) / (2n * 10n ** 18n), 'first plus first squared over two');
  const oneYear = b.taylorCompounded(r, b.SECONDS_PER_YEAR);
  const closed = Math.expm1((Number(r) / 1e18) * Number(b.SECONDS_PER_YEAR));
  assert.ok(Math.abs(Number(oneYear) / 1e18 - closed) < 0.02, 'near (1+r)^n-1, got ' + Number(oneYear) / 1e18 + ' vs ' + closed);
});

test('accrued debt adds the interest and keeps the shares', () => {
  const flat = b.accrueBorrow({ totalBorrowAssets: 1000n * 10n ** 6n, totalBorrowShares: 1000n * 10n ** 12n, rateWad: 10n ** 10n, elapsed: 0n });
  assert.equal(flat.borrowAssets, 1000n * 10n ** 6n, 'no time, no interest');
  const oneYear = b.accrueBorrow({ totalBorrowAssets: 1000n * 10n ** 6n, totalBorrowShares: 1000n * 10n ** 12n, rateWad: 10n ** 10n, elapsed: b.SECONDS_PER_YEAR });
  assert.equal(oneYear.borrowShares, 1000n * 10n ** 12n, 'shares never change from interest');
  assert.ok(oneYear.borrowAssets > 1360n * 10n ** 6n && oneYear.borrowAssets < 1380n * 10n ** 6n, 'about 37 percent more compounded, got ' + oneYear.borrowAssets);
});

test('a per second rate reads as APR and the compounded APY', () => {
  const { aprPct, apyPct } = b.ratePct(10n ** 10n);
  assert.equal(aprPct, 31.53, 'truncated, never rounded up');
  assert.ok(apyPct > aprPct && Math.abs(apyPct - 37.03) < 0.1, String(apyPct));
  assert.deepEqual(b.ratePct(0n), { aprPct: 0, apyPct: 0 });
});

test('supplying earns the borrow rate spread over the supply, minus the fee', () => {
  const half = b.supplyRate({ borrowRateWad: 10n ** 10n, totalBorrowAssets: 500n * 10n ** 6n, totalSupplyAssets: 1000n * 10n ** 6n });
  assert.equal(half.utilizationWad, 5n * 10n ** 17n, 'half of the supply is lent out');
  assert.equal(half.rateWad, 5n * 10n ** 9n, 'half the borrow rate');
  assert.ok(Math.abs(b.ratePct(half.rateWad).aprPct - 15.76) < 0.01, 'about 15.76 percent');
  const withFee = b.supplyRate({ borrowRateWad: 10n ** 10n, totalBorrowAssets: 500n * 10n ** 6n, totalSupplyAssets: 1000n * 10n ** 6n, feeWad: 10n ** 17n });
  assert.equal(withFee.rateWad, (5n * 10n ** 9n * 9n) / 10n, 'a tenth of the interest goes to the fee');
  assert.deepEqual(b.supplyRate({ borrowRateWad: 10n ** 10n, totalBorrowAssets: 0n, totalSupplyAssets: 0n }), { rateWad: 0n, utilizationWad: 0n });
});
