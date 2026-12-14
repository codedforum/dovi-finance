'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, ADDR } = require('./helpers');
const morpho = require('../server/morpho');
const { BorrowError } = require('../server/borrow');

const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const AAPL = '0xb200000000000000000000C2e324d24d7eEcd1fb';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const OTHER = '0x0000000000000000000000000000000000000abc';
const ORA = '0x00000000000000000000000000000000000000a1';
const ID_A = '0x' + '11'.repeat(32);
const ID_B = '0x' + '22'.repeat(32);
const ID_C = '0x' + '33'.repeat(32);
const WAD = 10n ** 18n;

function ctxWith(tokens, fetchImpl) {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', BASE_USDC: USDC } });
  ctx.cfg.tokens = tokens;
  ctx.fetch = fetchImpl;
  return ctx;
}

const okFetch = (items) => async (url, init) => {
  const body = JSON.parse(init.body);
  assert.match(body.query, /chainId_in: \[8453\]/);
  assert.equal(url, morpho.API);
  return { status: 200, json: async () => ({ data: { markets: { items } } }) };
};

const mkt = (id, collateral, lltv, extra = {}) => ({ marketId: id, lltv, collateralAsset: { address: collateral }, loanAsset: { address: USDC, symbol: 'USDC' }, oracle: { address: ORA }, state: { supplyAssetsUsd: 1, liquidityAssetsUsd: 1 }, ...extra });

test('morpho markets are grouped per stock, USDC only, best loan to value first, deepest market at each step', async () => {
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }, { symbol: 'AAPLc', address: AAPL, decimals: 8 }], okFetch([
    mkt(ID_A, NVDA, '625000000000000000', { state: { supplyAssetsUsd: 100, liquidityAssetsUsd: 100 } }),
    mkt(ID_B, NVDA, '770000000000000000', { state: { supplyAssetsUsd: 50, liquidityAssetsUsd: 50 } }),
    mkt(ID_C, NVDA, '770000000000000000', { state: { supplyAssetsUsd: 500, liquidityAssetsUsd: 400 } }),
    { marketId: ID_A, lltv: '900000000000000000', collateralAsset: { address: NVDA }, loanAsset: { address: OTHER, symbol: 'WETH' } },
    mkt(ID_A, AAPL, '625000000000000000'),
  ]));
  const d = await morpho.marketsFor(ctx);
  assert.equal(d.markets.length, 2);
  const nvda = d.markets.find((m) => m.symbol === 'NVDAc');
  assert.deepEqual(nvda.markets.map((m) => m.lltvPct), [77, 62.5]);
  assert.equal(nvda.markets[0].id, ID_C, 'the deepest 77 percent market wins');
  assert.equal(nvda.markets[0].oracle, ORA);
  assert.equal(nvda.markets[0].liquidityUsd, 400);
  assert.equal(nvda.decimals, 8);
  assert.equal(nvda.logo, '/brand/stocks/NVDA.svg', 'the row shows the same brand mark as the rest of the app');
  const aapl = d.markets.find((m) => m.symbol === 'AAPLc');
  assert.deepEqual(aapl.markets.map((m) => m.lltvPct), [62.5]);
});

test('a stock with no USDC market is left out, a malformed market id is dropped, and a failed read does not throw', async () => {
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], okFetch([
    { marketId: 'not-an-id', lltv: '625000000000000000', collateralAsset: { address: NVDA }, loanAsset: { address: USDC, symbol: 'USDC' } },
  ]));
  assert.equal((await morpho.marketsFor(ctx)).markets.length, 0);

  const down = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], async () => ({ status: 503, json: async () => ({}) }));
  const d = await morpho.marketsFor(down);
  assert.equal(d.markets.length, 0);
  assert.match(d.error, /morpho api 503/);
});

test('a good read is cached and served when the next one fails', async () => {
  let calls = 0;
  let fail = false;
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], async (url, init) => {
    calls++;
    if (fail) throw new Error('network down');
    return okFetch([mkt(ID_B, NVDA, '770000000000000000')])(url, init);
  });
  const first = await morpho.marketsFor(ctx);
  assert.equal(first.markets[0].markets[0].lltvPct, 77);
  const fresh = await morpho.marketsFor(ctx);
  assert.equal(fresh.cached, true);
  assert.equal(calls, 1, 'the cache answers while it is fresh');
  ctx.clock.t += 11 * 60 * 1000;
  fail = true;
  const second = await morpho.marketsFor(ctx);
  assert.equal(second.stale, true);
  assert.equal(second.markets[0].markets[0].lltvPct, 77);
  assert.equal(calls, 2, 'the expired cache falls back to the last good read');
});

function positionCtx() {
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], okFetch([mkt(ID_B, NVDA, '770000000000000000')]));
  ctx.chain.morpho.params.set(ID_B, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: OTHER, lltv: 770000000000000000n });
  // 100 USDC borrowed against 1e14 shares, and Alice holds half of them: exactly 50 USDC.
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 300000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 50000000000000n, collateral: 100000000n });
  ctx.chain.morpho.prices.set(ORA.toLowerCase(), 10n ** 36n); // one whole 8-decimal token is $100
  ctx.chain.tokenBalance = async () => 150000000n; // 1.5 NVDAc
  ctx.chain.usdcBalance = async () => 7000000n;
  return ctx;
}

test('a position reads debt from shares, health and liquidation price from the market oracle', async () => {
  const ctx = positionCtx();
  const d = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77 });
  assert.equal(d.market.id, ID_B);
  assert.equal(d.oracle.price, String(10n ** 36n));
  assert.equal(d.oracle.usdMicro, '100000000', 'the oracle says $100 per NVDAc');
  assert.equal(d.position.collateral, '100000000');
  assert.equal(d.position.debt, '50000000', '50 USDC of debt');
  assert.equal(d.position.value, '100000000');
  assert.equal(d.position.health, String(1540000000n * 10n ** 9n), '1.54');
  assert.equal(d.position.liquidationUsdMicro, '64935064', 'liquidates near $64.94');
  assert.equal(d.wallet.stock, '150000000');
  assert.equal(d.wallet.usdc, '7000000');
  assert.equal(d.supplied, '150000000');
  assert.equal(d.maxBorrow, '1333333', 'with $50 already owed, $1.33 is all the 1.50 floor leaves');
  assert.equal(d.maxBorrowWithSupply, '50000000', 'supplying the stock held lifts it to the $50 per borrow cap');
});

test('a position under the floor carries the way back, capped by the wallet', async () => {
  const ctx = positionCtx();
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 70000000000000n, collateral: 100000000n });
  const d = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77 });
  assert.equal(d.protect.floor, 1.5);
  assert.equal(d.protect.alert, 1.25);
  assert.ok(BigInt(d.protect.repayNeedMicro) > 0n);
  assert.equal(d.protect.repayMicro, '7000000', 'capped by the 7 USDC in the wallet');
  assert.equal(d.protect.canRepay, false);
  assert.ok(BigInt(d.protect.supplyNeedUnits) > 0n);
  assert.equal(d.protect.canSupply, true, 'the 1.5 stock in the wallet covers it');
  assert.ok(BigInt(d.protect.supplyHealth) >= 1500000000000000000n);
});

test('the what-if borrow keeps the floor and the caps, and refuses above them', async () => {
  const ctx = positionCtx();
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 50000000000000n, collateral: 200000000n });
  const d = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77, borrowMicro: '25000000' });
  assert.equal(d.whatIf.allowed, true);
  assert.equal(d.whatIf.borrow, '25000000');
  assert.equal(d.whatIf.health, '2053333333333333333', 'the preview is what the action would do: 2 tokens supplied, 75 owed');
  assert.equal(d.whatIf.withSupply.health, '3593333333333333333', 'if the held stock were supplied too: 3.5 tokens at 77 percent');
  assert.equal(d.maxBorrow, '50000000', 'the per borrow cap binds before the $52.67 of room');
  assert.equal(d.maxBorrowWithSupply, '50000000');

  const over = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77, borrowMicro: '51000000' });
  assert.equal(over.whatIf.allowed, false, 'over the $50 cap is shown as refused, not thrown');
  assert.match(over.whatIf.reason, /\$50/);
});

test('the market liquidity caps the offer, because a borrow above it would revert', async () => {
  const ctx = positionCtx();
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 50000000000000n, collateral: 200000000n });
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 110000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  const d = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77 });
  assert.equal(d.liquidity, '10000000', 'only 10 USDC is left to lend');
  assert.equal(d.maxBorrow, '10000000', 'the liquidity binds before the floor and the cap');
});

test('a market above the 77 percent limit offers no borrow at all', async () => {
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], okFetch([mkt(ID_A, NVDA, '980000000000000000')]));
  ctx.chain.morpho.params.set(ID_A, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: OTHER, lltv: 980000000000000000n });
  ctx.chain.morpho.prices.set(ORA.toLowerCase(), 10n ** 36n);
  const d = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 98, borrowMicro: '10000000' });
  assert.equal(d.maxBorrow, '0', 'the 1.5 floor is not computed on a market DOVI would never allow');
  assert.equal(d.whatIf.allowed, false);
  assert.match(d.whatIf.reason, /77% or less/);
});

test('a market whose on chain parameters disagree with the listing is refused', async () => {
  const ctx = positionCtx();
  ctx.chain.morpho.params.set(ID_B, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: OTHER, lltv: 625000000000000000n });
  await assert.rejects(
    morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77 }),
    (e) => e instanceof BorrowError && e.code === 'market_mismatch');
});

test('an unknown loan to value is a clean refusal, not an empty position', async () => {
  const ctx = positionCtx();
  await assert.rejects(
    morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 98 }),
    (e) => e instanceof BorrowError && e.code === 'no_market');
});

test('an address with no position reads zeros, and no address reads the market alone', async () => {
  const ctx = positionCtx();
  const d = await morpho.positionFor(ctx, { address: ADDR.bob, token: ctx.cfg.tokens[0], lltvPct: 77 });
  assert.equal(d.position.collateral, '0');
  assert.equal(d.position.debt, '0');
  assert.equal(d.position.health, null);
  assert.equal(d.position.liquidationUsdMicro, null);
  const anon = await morpho.positionFor(ctx, { token: ctx.cfg.tokens[0], lltvPct: 77 });
  assert.equal(anon.wallet.address, null);
  assert.equal(anon.wallet.stock, '0');
  assert.equal(anon.maxBorrow, '0');
});

test('the portfolio adds up every open market and reports the lowest health', async () => {
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], okFetch([mkt(ID_B, NVDA, '770000000000000000'), mkt(ID_A, NVDA, '625000000000000000')]));
  // B: 1 token of collateral at $100, $50 owed. A: 2 tokens of collateral, nothing owed.
  ctx.chain.morpho.params.set(ID_B, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: OTHER, lltv: 770000000000000000n });
  ctx.chain.morpho.params.set(ID_A, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: OTHER, lltv: 625000000000000000n });
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 300000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.markets.set(ID_A, { supplyAssets: 0n, supplyShares: 0n, borrowAssets: 0n, borrowShares: 0n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 50000000000000n, collateral: 100000000n });
  ctx.chain.morpho.positions.set(ID_A + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 0n, collateral: 200000000n });
  ctx.chain.morpho.prices.set(ORA.toLowerCase(), 10n ** 36n);
  const d = await morpho.portfolioFor(ctx, ADDR.alice);
  assert.equal(d.markets.length, 2, 'both markets are open, the one with debt first');
  assert.equal(d.markets[0].marketId, ID_B);
  assert.equal(d.debt, '50000000');
  assert.equal(d.value, '300000000');
  assert.equal(d.health, '1540000000000000000', 'the lowest health is the one that liquidates first');
  assert.equal(d.markets[1].health, null, 'no debt, no health');
  const none = await morpho.portfolioFor(ctx, ADDR.bob);
  assert.equal(none.debt, '0');
  assert.equal(none.markets.length, 0);
});

test('a market seen once survives the API going away, from the database', async () => {
  let fail = false;
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], async (url, init) => {
    if (fail) throw new Error('api gone');
    return okFetch([mkt(ID_B, NVDA, '770000000000000000')])(url, init);
  });
  const first = await morpho.marketsFor(ctx);
  assert.equal(first.markets.length, 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM morpho_markets').get().n, 1);
  // a restart with the API gone: the memory cache is empty, the database is not
  ctx.morphoCache = { at: 0, value: null };
  ctx.clock.t += 11 * 60 * 1000;
  fail = true;
  const second = await morpho.marketsFor(ctx);
  assert.equal(second.source, 'store');
  assert.equal(second.markets[0].markets[0].id, ID_B);
  assert.equal(second.markets[0].markets[0].lltvPct, 77);
  assert.match(second.error, /api gone/);
});

test('a remembered market stays offered when the API stops returning it, and its debt still counts against the cap', async () => {
  let items = [mkt(ID_B, NVDA, '770000000000000000')];
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], async (url, init) => okFetch(items)(url, init));
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 300000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 50000000000000n, collateral: 100000000n });
  await morpho.marketsFor(ctx);
  assert.equal(await morpho.outstandingFor(ctx, ADDR.alice, { fresh: true }), 50000000n);
  // the API no longer returns it, but the position is still on chain
  items = [];
  ctx.morphoCache = { at: 0, value: null };
  ctx.clock.t += 11 * 60 * 1000;
  const d = await morpho.marketsFor(ctx);
  assert.equal(d.markets[0].markets[0].id, ID_B, 'the remembered market is still offered');
  assert.equal(await morpho.outstandingFor(ctx, ADDR.alice, { fresh: true }), 50000000n, 'and its debt still counts');
});

test('the debt includes interest since the last update, and the rate and chart price are reported', async () => {  const ctx = positionCtx();
  ctx.chain.irmRates.set(OTHER.toLowerCase(), 10n ** 10n);
  ctx.chain.headTimestamp = 1000;
  ctx.stocknav = { prices: async () => ({ NVDAc: { priceUsd: 90, updatedAt: 1, stale: false } }) };
  const d = await morpho.positionFor(ctx, { address: ADDR.alice, token: ctx.cfg.tokens[0], lltvPct: 77 });
  assert.ok(BigInt(d.position.debt) > 50000000n, 'more than the stored totals said, the interest since lastUpdate is in');
  assert.equal(d.rate.aprPct, 31.53);
  assert.ok(d.rate.apyPct > d.rate.aprPct);
  assert.equal(d.nav.priceUsd, 90, 'the chart price is shown next to the oracle, never used for health');
  assert.equal(d.position.health, String((100n * 10n ** 6n) * 770000000000000000n / BigInt(d.position.debt)));
});

test('new markets are found from the chain once the API is gone', async () => {
  const ctx = ctxWith([{ symbol: 'NVDAc', address: NVDA, decimals: 8 }], okFetch([]));
  ctx.chain.blockNumber = async () => 500;
  ctx.chain.createMarketLogs = [
    { id: ID_B, blockNumber: 450, params: { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: OTHER, lltv: 770000000000000000n } },
    { id: ID_C, blockNumber: 460, params: { loanToken: USDC, collateralToken: AAPL, oracle: ORA, irm: OTHER, lltv: 625000000000000000n } },
  ];
  const r = await morpho.scanNewMarkets(ctx);
  assert.equal(r.added, 1, 'only a DOVI stock with a USDC loan is kept');
  assert.deepEqual(ctx.db.prepare('SELECT id FROM morpho_markets').all().map((x) => x.id), [ID_B]);
  assert.equal(ctx.db.prepare("SELECT v FROM kv WHERE k = 'morpho:scan:block'").get().v, '500');
  assert.equal((await morpho.scanNewMarkets(ctx)).added, 0, 'the cursor is past them');
});
