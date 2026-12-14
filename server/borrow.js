'use strict';
/* Borrowing against stocks on Morpho Blue: the numbers only.

   Every figure here follows the documented Morpho formulas, in integers, so the
   screen can never show a health factor that disagrees with the contract:
     collateralValue = collateral * oraclePrice / 1e36
     healthFactor    = collateralValue * lltv / debt
     liquidationPrice (HF = 1) = 1e36 * debt * 1e18 / (collateral * lltv)   // lltv is WAD
   Interest accrues every second, so callers must pass the current debt, and the
   caps below are enforced again server side before anything is signed. */
const ORACLE_SCALE = 10n ** 36n;
const WAD = 10n ** 18n;
/* The loan asset is USDC and people read money in 6 decimal micro units. */
const USD_DECIMALS = 6;
/* Morpho's share math carries one virtual asset and a million virtual shares, so a share
   is worth (totalAssets + 1) / (totalShares + 1e6). Debt rounds UP: the screen must never
   show less than is owed. See SharesMathLib in the Morpho Blue repo. */
const VIRTUAL_ASSETS = 1n;
const VIRTUAL_SHARES = 10n ** 6n;
const SECONDS_PER_YEAR = 365n * 24n * 60n * 60n;

/* the limits the operator approved: 77% max loan to value, health factor 1.5 after
   a borrow, 50 dollars per borrow and 200 dollars of debt per account */
/* Below 1.25 there is still a quarter of the buffer between the position and the 1.00
   liquidation line, which is enough warning without crying wolf on every small move.
   It lives here, not in the watcher, because the screen and the alert say the same number. */
const ALERT_HEALTH_WAD = 1250000000000000000n;

const LIMITS = {
  maxLltvWad: 770000000000000000n,
  minHealthWad: 1500000000000000000n,
  perBorrowMicro: 50000000n,
  outstandingMicro: 200000000n,
};

class BorrowError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'BorrowError'; this.code = code; this.status = status; }
}

const big = (v, name) => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v);
  throw new BorrowError('bad_number', 'Expected a whole number for ' + name + '.');
};

function collateralValue({ collateral, oraclePrice }) {
  return (big(collateral, 'collateral') * big(oraclePrice, 'oraclePrice')) / ORACLE_SCALE;
}

/* health factor as a WAD: 1e18 is exactly at the liquidation threshold */
function healthFactor({ collateral, oraclePrice, lltv, debt }) {
  const d = big(debt, 'debt');
  if (d === 0n) return null;
  return (collateralValue({ collateral, oraclePrice }) * big(lltv, 'lltv')) / d;
}

/* the collateral price, in the market's oracle scale, at which the position is
   exactly liquidatable. A price at or below this means liquidation is possible. */
function liquidationPrice({ collateral, lltv, debt }) {
  const c = big(collateral, 'collateral');
  const l = big(lltv, 'lltv');
  const d = big(debt, 'debt');
  if (c === 0n || l === 0n || d === 0n) return null;
  return (ORACLE_SCALE * d * WAD) / (c * l);
}

/* A borrow share is not a dollar amount: it is a slice of everything borrowed in the
   market. Rounding up matches what the contract charges. */
function borrowAssetsUp({ shares, totalAssets, totalShares }) {
  const s = big(shares, 'shares');
  const a = big(totalAssets, 'totalAssets');
  const t = big(totalShares, 'totalShares');
  return (s * (a + VIRTUAL_ASSETS) + t + VIRTUAL_SHARES - 1n) / (t + VIRTUAL_SHARES);
}

/* Morpho's wTaylorCompounded, the first three terms of e^(n*x) - 1, which is how
   accrueInterest compounds the per second rate. The same terms, in the same order, is
   what makes our debt agree with the contract's:
     first = x*n, second = first^2 / 2, third = second*first / 3, each WAD scaled. */
function taylorCompounded(x, n) {
  const rate = big(x, 'rate');
  const secs = big(n, 'elapsed');
  if (secs <= 0n || rate === 0n) return 0n;
  const first = rate * secs;
  const second = (first * first) / (2n * WAD);
  const third = (second * first) / (3n * WAD);
  return first + second + third;
}

/* The market totals as the contract sees them now: stored borrow assets plus the interest
   since lastUpdate, compounded the way Morpho does it. Shares do not change. */
function accrueBorrow({ totalBorrowAssets, totalBorrowShares, rateWad, elapsed }) {
  const assets = big(totalBorrowAssets, 'totalBorrowAssets');
  const shares = big(totalBorrowShares, 'totalBorrowShares');
  const interest = (assets * taylorCompounded(rateWad, elapsed)) / WAD;
  return { borrowAssets: assets + interest, borrowShares: shares };
}

/* What supplying USDC to the market earns. Borrowers pay the borrow rate on what they
   owe, and that interest is spread over everything supplied, minus the protocol fee.
   Utilization is how much of the supply is lent out, in WAD. */
function supplyRate({ borrowRateWad, totalBorrowAssets, totalSupplyAssets, feeWad = 0n }) {
  const supplied = big(totalSupplyAssets, 'totalSupplyAssets');
  if (supplied === 0n) return { rateWad: 0n, utilizationWad: 0n };
  const utilizationWad = (big(totalBorrowAssets, 'totalBorrowAssets') * WAD) / supplied;
  const net = WAD - big(feeWad, 'fee');
  const rateWad = (((big(borrowRateWad, 'borrowRate') * utilizationWad) / WAD) * net) / WAD;
  return { rateWad, utilizationWad };
}

/* The per second rate as a yearly percentage: simple for APR, compounded for what it
   really costs. Two decimals, enough for a screen and never rounded up. */
function ratePct(rateWad) {
  const rate = big(rateWad, 'rate');
  const aprPct = Number((rate * SECONDS_PER_YEAR * 10000n) / WAD) / 100;
  const apyPct = Number((taylorCompounded(rate, SECONDS_PER_YEAR) * 10000n) / WAD) / 100;
  return { aprPct, apyPct };
}

/* The other direction of the same share math: USDC supplied to a market is worth its
   share of the supply, rounded down, because that is what the supplier can take out. */
function supplyAssetsDown({ shares, totalAssets, totalShares }) {
  const sh = big(shares, 'shares');
  const a = big(totalAssets, 'totalAssets');
  const t = big(totalShares, 'totalShares');
  return (sh * (a + VIRTUAL_ASSETS)) / (t + VIRTUAL_SHARES);
}

/* Everything one position shows, all of it from the market's own oracle: the value of the
   collateral in loan units, the health factor (1e18 is the liquidation line), the loan to
   value, and the price where health hits exactly 1. */
function positionView({ collateral, oraclePrice, lltv, debt }) {
  const value = collateralValue({ collateral, oraclePrice });
  const d = big(debt, 'debt');
  return {
    collateralValue: value,
    healthWad: d === 0n ? null : (value * big(lltv, 'lltv')) / d,
    ltvWad: value === 0n ? null : (d * WAD) / value,
    liquidationPrice: liquidationPrice({ collateral, lltv, debt: d }),
  };
}

/* The oracle's price in whole dollars for one whole collateral token. The oracle already
   folds in the token decimals: value = collateral * price / 1e36, so one token (10^c) is
   worth price * 10^c / 1e36 loan units, and USDC has 6 decimals. Returns micro dollars. */
function oracleUsdMicro({ oraclePrice, collateralDecimals, loanDecimals = USD_DECIMALS }) {
  const p = big(oraclePrice, 'oraclePrice');
  const c = Number(collateralDecimals);
  if (!Number.isInteger(c) || c < 0 || c > 36) throw new BorrowError('bad_decimals', 'Bad token decimals.');
  const loanScale = 10n ** BigInt(Math.max(0, Number(loanDecimals) - USD_DECIMALS));
  return (p * 10n ** BigInt(c)) / ORACLE_SCALE / loanScale;
}

/* What a borrow would do to the position, without moving anything. The caps are the same
   checkBorrow applies, so the preview can never offer what the prepare would refuse. */
function whatIfBorrow({ collateral, oraclePrice, lltv, debt, amountMicro, outstandingMicro = 0n, limits = LIMITS }) {
  const amount = big(amountMicro, 'amount');
  const d = big(debt, 'debt');
  checkBorrow({ lltv, amountMicro: amount, outstandingMicro, collateral, oraclePrice, debt: d, limits });
  const after = d + amount;
  return {
    debtAfter: after,
    healthWad: healthFactor({ collateral, oraclePrice, lltv, debt: after }),
    liquidationPrice: liquidationPrice({ collateral, lltv, debt: after }),
  };
}

/* What it takes to bring a position back to the health floor, by repaying USDC or by
   supplying more collateral. Both needs are rounded so the result never lands under the
   floor, and each suggestion is capped by what the wallet actually has:
     repay X  keeps health >= floor  when  (value * lltv) / (debt - X) >= floor
     supply Y keeps health >= floor  when  ((collateral + Y) * price / 1e36) * lltv >= debt * floor
   A need of zero means the position is already at or above the floor. */
function protectPlan({ collateral, oraclePrice, lltv, debt, stock = 0n, usdc = 0n, floor = LIMITS.minHealthWad }) {
  const c = big(collateral, 'collateral');
  const p = big(oraclePrice, 'oraclePrice');
  const l = big(lltv, 'lltv');
  const d = big(debt, 'debt');
  const f = big(floor, 'floor');
  const walletStock = big(stock, 'stock');
  const walletUsdc = big(usdc, 'usdc');
  if (d === 0n || l === 0n || p === 0n || f === 0n) return null;
  const value = collateralValue({ collateral: c, oraclePrice: p });
  /* Debt that the floor allows, rounded down, so repaying down to it is enough. */
  const debtAtFloor = (value * l) / f;
  const repayNeed = d > debtAtFloor ? d - debtAtFloor : 0n;
  const repay = repayNeed < walletUsdc ? repayNeed : walletUsdc;
  /* Collateral the floor needs, rounded up, so the result is never a hair short. */
  const collateralNeed = (d * f * ORACLE_SCALE + p * l - 1n) / (p * l);
  const supplyNeed = collateralNeed > c ? collateralNeed - c : 0n;
  const supply = supplyNeed < walletStock ? supplyNeed : walletStock;
  const repayDebt = d > repay ? d - repay : 0n;
  const repayHealth = repay > 0n ? healthFactor({ collateral: c, oraclePrice: p, lltv: l, debt: repayDebt }) : null;
  const supplyHealth = supply > 0n ? healthFactor({ collateral: c + supply, oraclePrice: p, lltv: l, debt: d }) : null;
  return {
    floor: f,
    repayNeed,
    repay,
    repayHealth,
    canRepay: repayNeed > 0n && walletUsdc >= repayNeed,
    supplyNeed,
    supply,
    supplyHealth,
    canSupply: supplyNeed > 0n && walletStock >= supplyNeed,
  };
}

/* how much more may be borrowed and still keep the floor, ignoring caps */
function headroom({ collateral, oraclePrice, lltv, debt, floor = LIMITS.minHealthWad }) {
  const value = collateralValue({ collateral, oraclePrice });
  const allowedDebt = (value * big(lltv, 'lltv')) / big(floor, 'floor');
  const d = big(debt, 'debt');
  return allowedDebt > d ? allowedDebt - d : 0n;
}

const usdText = (micro) => '$' + (Number(micro) / 10 ** Number(USD_DECIMALS)).toFixed(2);
const pctText = (wad) => Number(wad / 10n ** 16n) + '%';
/* The limits as the screen says them, so no page repeats a number the server owns. */
function limitsView(limits = LIMITS) {
  return {
    maxLltvPct: Number(limits.maxLltvWad / 10n ** 16n),
    minHealth: Number(limits.minHealthWad) / 1e18,
    perBorrowMicro: String(limits.perBorrowMicro),
    outstandingMicro: String(limits.outstandingMicro),
  };
}

function checkBorrow({ lltv, amountMicro, outstandingMicro, collateral, oraclePrice, debt, limits = LIMITS }) {
  const l = big(lltv, 'lltv');
  const amount = big(amountMicro, 'amount');
  if (l > limits.maxLltvWad) throw new BorrowError('lltv_too_high', 'That market lends too much against a stock. Only markets at ' + pctText(limits.maxLltvWad) + ' or less are allowed.', 409);
  if (amount === 0n) throw new BorrowError('bad_amount', 'Enter an amount.');
  if (amount > limits.perBorrowMicro) throw new BorrowError('above_cap', 'The most you can borrow at once is ' + usdText(limits.perBorrowMicro) + '.', 409);
  if (big(outstandingMicro, 'outstanding') + amount > limits.outstandingMicro) throw new BorrowError('above_outstanding', 'That would pass your ' + usdText(limits.outstandingMicro) + ' borrowing limit.', 409);
  const room = headroom({ collateral, oraclePrice, lltv: l, debt });
  if (amount > room) throw new BorrowError('too_risky', 'That would leave you too close to liquidation. DOVI keeps the health factor at ' + (Number(limits.minHealthWad) / 1e18).toFixed(2) + ' or more, so the most you can borrow here is ' + usdText(room) + '.', 409);
  return { ok: true, headroom: room };
}

module.exports = {
  BorrowError, LIMITS, ALERT_HEALTH_WAD, ORACLE_SCALE, USD_DECIMALS, VIRTUAL_ASSETS, VIRTUAL_SHARES, SECONDS_PER_YEAR, limitsView, pctText, taylorCompounded, accrueBorrow, ratePct, supplyRate, supplyAssetsDown,
  collateralValue, healthFactor, liquidationPrice, borrowAssetsUp, positionView, oracleUsdMicro, whatIfBorrow, protectPlan, headroom, checkBorrow,
};
