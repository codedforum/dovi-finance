'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, ADDR, user } = require('./helpers');
const { setAddress } = require('../server/identity');
const watch = require('../server/borrowwatch');

const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const ORA = '0x00000000000000000000000000000000000000a1';
const IRM = '0x0000000000000000000000000000000000000002';
const ID = '0x' + '22'.repeat(32);

/* One market: 1 stock token worth $100 at the oracle, 100 USDC borrowed against 1e14
   shares. A position with 7e13 shares therefore owes $70 and sits at health 1.10. */
function ctxWith() {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', BASE_USDC: USDC } });
  ctx.cfg.tokens = [{ symbol: 'NVDAc', address: NVDA, decimals: 8 }];
  ctx.fetch = async () => ({ status: 200, json: async () => ({ data: { markets: { items: [{ marketId: ID, lltv: '770000000000000000', irmAddress: IRM, oracle: { address: ORA }, collateralAsset: { address: NVDA }, loanAsset: { address: USDC, symbol: 'USDC' }, state: { supplyAssetsUsd: 10, liquidityAssetsUsd: 5 } }] } } }) });
  ctx.chain.morpho.params.set(ID, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: IRM, lltv: 770000000000000000n });
  ctx.chain.morpho.markets.set(ID, { supplyAssets: 300000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.prices.set(ORA.toLowerCase(), 10n ** 36n);
  return ctx;
}

function setup(ctx, { borrowShares = 70000000000000n, collateral = 100000000n } = {}) {
  const u = user(ctx, 'email:watch@mail.com');
  setAddress(ctx.db, u.id, 'base', ADDR.alice);
  ctx.chain.morpho.positions.set(ID + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares, collateral });
  watch.watch(ctx.db, { userId: u.id, marketId: ID, now: ctx.clock.t });
  return u;
}

test('a risky loan gets one alert per cooldown, and a closed one stops being watched', async () => {
  const ctx = ctxWith();
  setup(ctx);
  const first = await watch.check(ctx);
  assert.equal(first.checked, 1);
  assert.equal(first.alerted, 1);
  const alerts = () => ctx.events.filter((e) => e.type === 'borrow_health');
  assert.equal(alerts().length, 1);
  assert.match(alerts()[0].body, /Health is 1\.10/);
  assert.equal(alerts()[0].action.href, '/app#borrow/loans', 'the alert opens the tab that shows the position');

  assert.equal((await watch.check(ctx)).alerted, 0, 'the 12 hour cooldown holds');
  ctx.clock.t += watch.COOLDOWN_MS + 1000;
  assert.equal((await watch.check(ctx)).alerted, 1, 'after the cooldown it repeats while still risky');

  ctx.chain.morpho.positions.set(ID + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 0n, collateral: 0n });
  const done = await watch.check(ctx);
  assert.equal(done.closed, 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM borrow_watch').get().n, 0, 'a closed position is not watched forever');
});

test('a healthy loan and a loan with no debt get no alert', async () => {
  const healthy = ctxWith();
  setup(healthy, { borrowShares: 50000000000000n }); // $50 owed, health 1.54
  assert.equal((await watch.check(healthy)).alerted, 0);
  const noDebt = ctxWith();
  setup(noDebt, { borrowShares: 0n });
  const r = await watch.check(noDebt);
  assert.equal(r.alerted, 0);
  assert.equal(noDebt.events.length, 0);
});
