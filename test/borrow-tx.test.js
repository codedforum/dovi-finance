'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, ADDR, user } = require('./helpers');
const { decodeFunctionData } = require('viem');
const morpho = require('../server/morpho');
const btx = require('../server/borrow-tx');
const { BorrowError } = require('../server/borrow');

const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const ORA = '0x00000000000000000000000000000000000000a1';
const IRM = '0x46415998764C29aB2a25CbeA6254146D50D22687';
const OTHER = '0x0000000000000000000000000000000000000abc';
const ID_B = '0x' + '22'.repeat(32);
const ID_C = '0x' + '33'.repeat(32);

const mkt = (id, lltv) => ({ marketId: id, lltv, collateralAsset: { address: NVDA }, loanAsset: { address: USDC, symbol: 'USDC' }, oracle: { address: ORA }, state: { supplyAssetsUsd: 1, liquidityAssetsUsd: 1 } });

/* One stock worth $100 at the oracle, one market at 77 percent with $50 borrowed against it,
   1.5 stock held and $60 USDC. */
function posCtx({ items = [mkt(ID_B, '770000000000000000')], collateral = 100000000n, borrowShares = 50000000000000n } = {}) {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', BASE_USDC: USDC } });
  ctx.cfg.tokens = [{ symbol: 'NVDAc', address: NVDA, decimals: 8 }];
  ctx.fetch = async () => ({ status: 200, json: async () => ({ data: { markets: { items } } }) });
  ctx.chain.morpho.params.set(ID_B, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: IRM, lltv: 770000000000000000n });
  // 100 USDC borrowed against 1e14 shares, so 5e13 shares is exactly 50 USDC.
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 300000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares, collateral });
  ctx.chain.morpho.prices.set(ORA.toLowerCase(), 10n ** 36n); // one 8 decimal token is $100
  ctx.chain.tokenBalance = async () => 150000000n; // 1.5 NVDAc
  ctx.chain.usdcBalance = async () => 60000000n; // 60 USDC
  return ctx;
}
const tok = (ctx) => ctx.cfg.tokens[0];
const decode = (call, abi) => decodeFunctionData({ abi, data: call.data });

test('supply approves exactly the shares and supplies them to the caller', async () => {
  const ctx = posCtx();
  const r = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'supply', amountUnits: '50000000' });
  assert.equal(r.calls.length, 2);
  const ap = decode(r.calls[0], btx.ERC20_ABI);
  assert.equal(ap.functionName, 'approve');
  assert.equal(ap.args[0], btx.MORPHO);
  assert.equal(ap.args[1], 50000000n);
  const sup = decode(r.calls[1], btx.MORPHO_ABI);
  assert.equal(sup.functionName, 'supplyCollateral');
  const p = Array.isArray(sup.args[0]) ? sup.args[0] : [sup.args[0].loanToken, sup.args[0].collateralToken, sup.args[0].oracle, sup.args[0].irm, sup.args[0].lltv];
  assert.deepEqual(p.map((x) => String(x).toLowerCase()), [USDC, NVDA, ORA, IRM, '770000000000000000'].map((x) => x.toLowerCase()));
  assert.equal(sup.args[1], 50000000n);
  assert.equal(String(sup.args[2]).toLowerCase(), ADDR.alice.toLowerCase());
  assert.equal(r.summary.collateral, '150000000');
  assert.equal(r.summary.debt, '50000000');
  assert.equal(r.summary.health, '2310000000000000000', '1.5 stock at $100 and 77 percent over $50');
});

test('borrow builds one call after the caps, and above $50 it refuses', async () => {
  const ctx = posCtx({ collateral: 200000000n });
  const r = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'borrow', amountMicro: '25000000' });
  assert.equal(r.calls.length, 1, 'the wallet is onBehalf and receiver, so no authorization call');
  const b = decode(r.calls[0], btx.MORPHO_ABI);
  assert.equal(b.functionName, 'borrow');
  assert.equal(b.args[1], 25000000n);
  assert.equal(b.args[2], 0n, 'assets, not shares');
  assert.equal(String(b.args[3]).toLowerCase(), ADDR.alice.toLowerCase());
  assert.equal(String(b.args[4]).toLowerCase(), ADDR.alice.toLowerCase());
  assert.equal(r.summary.debt, '75000000');
  assert.equal(r.summary.health, '2053333333333333333', '2 tokens at $100, 77 percent, $75 owed');
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'borrow', amountMicro: '51000000' }), (e) => e instanceof BorrowError && e.code === 'above_cap');
});

test('the $200 owed cap counts every market, not only the one being borrowed from', async () => {
  // two tokens of collateral, $50 owed here and $140 in the other market: $190 in total
  const ctx = posCtx({ items: [mkt(ID_B, '770000000000000000'), mkt(ID_C, '625000000000000000')], collateral: 200000000n });
  ctx.chain.morpho.params.set(ID_C, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: IRM, lltv: 625000000000000000n });
  ctx.chain.morpho.markets.set(ID_C, { supplyAssets: 200000000n, supplyShares: 100000000000000n, borrowAssets: 200000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.positions.set(ID_C + ':' + ADDR.alice.toLowerCase(), { supplyShares: 0n, borrowShares: 70000000000000n, collateral: 0n });
  const one = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'borrow', amountMicro: '10000000' });
  assert.equal(one.summary.outstanding, '200000000', '50 here plus 140 elsewhere plus 10');
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'borrow', amountMicro: '25000000' }), (e) => e instanceof BorrowError && e.code === 'above_outstanding');
});

test('a partial repay is exact, and it refuses more than is owed', async () => {
  const ctx = posCtx();
  const r = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'repay', amountMicro: '20000000' });
  assert.equal(r.calls.length, 2, 'no allowance reset, the approval is exact');
  assert.equal(decode(r.calls[0], btx.ERC20_ABI).args[1], 20000000n);
  const rp = decode(r.calls[1], btx.MORPHO_ABI);
  assert.equal(rp.args[1], 20000000n, 'assets mode');
  assert.equal(rp.args[2], 0n);
  assert.equal(r.summary.debt, '30000000');
  assert.equal(r.summary.partial, true);
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'repay', amountMicro: '60000000' }), (e) => e.code === 'above_debt');
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'repay', amountMicro: 'nope' }), (e) => e.code === 'bad_amount');
});

test('a borrow above what the market has to lend is refused by name', async () => {
  const ctx = posCtx({ collateral: 200000000n });
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 110000000n, supplyShares: 100000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'borrow', amountMicro: '20000000' }), (e) => e.code === 'thin_market');
});

test('repay closes in shares, approves a small buffer and resets the allowance', async () => {
  const ctx = posCtx();
  const r = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'repay' });
  assert.equal(r.calls.length, 3);
  const ap = decode(r.calls[0], btx.ERC20_ABI);
  assert.equal(ap.args[1], 50250000n + 10000n, '50 USDC plus half a percent plus a cent');
  const rp = decode(r.calls[1], btx.MORPHO_ABI);
  assert.equal(rp.functionName, 'repay');
  assert.equal(rp.args[1], 0n);
  assert.equal(rp.args[2], 50000000000000n, 'the whole borrow position in shares');
  assert.equal(decode(r.calls[2], btx.ERC20_ABI).args[1], 0n, 'the allowance is reset in the same batch');
  assert.equal(r.summary.debt, '0');
  assert.equal(r.summary.health, null);

  const poor = posCtx();
  poor.chain.usdcBalance = async () => 1000000n;
  await assert.rejects(btx.prepare(poor, { address: ADDR.alice, token: tok(poor), lltvPct: 77, action: 'repay' }), (e) => e.code === 'short_usdc');

  /* Exactly the debt is not enough: the repay can pull the debt as it stands at that
     block, which is a little more, so the wallet must cover the approval margin. */
  const tight = posCtx();
  tight.chain.usdcBalance = async () => 50000000n;
  await assert.rejects(btx.prepare(tight, { address: ADDR.alice, token: tok(tight), lltvPct: 77, action: 'repay' }), (e) => e.code === 'short_usdc');
  const enough = posCtx();
  enough.chain.usdcBalance = async () => 50260000n;
  assert.equal((await btx.prepare(enough, { address: ADDR.alice, token: tok(enough), lltvPct: 77, action: 'repay' })).calls.length, 3);
});

test('withdraw is refused when it would break the floor, and allowed with no debt', async () => {
  const ctx = posCtx();
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'withdraw', amountUnits: '50000000' }), (e) => e.code === 'too_risky');

  const free = posCtx({ borrowShares: 0n });
  const r = await btx.prepare(free, { address: ADDR.alice, token: tok(free), lltvPct: 77, action: 'withdraw', amountUnits: '50000000' });
  assert.equal(r.calls.length, 1);
  const w = decode(r.calls[0], btx.MORPHO_ABI);
  assert.equal(w.functionName, 'withdrawCollateral');
  assert.equal(w.args[1], 50000000n);
  assert.equal(r.summary.collateral, '50000000');
});

test('a market above 77 percent is refused for every action, and a bad action is named', async () => {
  const ctx = posCtx({ items: [mkt(ID_B, '980000000000000000')] });
  ctx.chain.morpho.params.set(ID_B, { loanToken: USDC, collateralToken: NVDA, oracle: ORA, irm: IRM, lltv: 980000000000000000n });
  for (const action of ['supply', 'borrow', 'repay', 'withdraw']) {
    await assert.rejects(
      btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 98, action, amountMicro: '1000000', amountUnits: '1000000' }),
      (e) => e instanceof BorrowError && e.code === 'lltv_too_high');
  }
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 98, action: 'steal' }), (e) => e.code === 'bad_action');
  await assert.rejects(btx.prepare(ctx, { address: null, token: tok(ctx), lltvPct: 98, action: 'borrow' }), (e) => e.code === 'no_wallet');
});

test('a signed borrow becomes a receipt only when the chain agrees', async () => {
  const ctx = posCtx();
  const u = user(ctx, 'email:receipt@mail.com');
  const TX = '0x' + 'ee'.repeat(32);
  ctx.chain.morphoEventLogs.set(TX, { status: 'success', from: ADDR.alice, events: [
    { name: 'SupplyCollateral', args: { id: ID_B, caller: ADDR.alice, onBehalf: ADDR.alice, assets: 50000000n } },
  ] });
  const r = await btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'supply', txHash: TX });
  assert.equal(r.kind, 'borrow_supply');
  const rows = ctx.db.prepare('SELECT kind, ref, counterparty, amount_micro, amount_text FROM activity WHERE user_id = ?').all(u.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'borrow_supply');
  assert.equal(rows[0].ref, TX);
  assert.equal(rows[0].counterparty, 'NVDAc');
  assert.equal(rows[0].amount_micro, null, 'shares are not dollars');
  assert.equal(rows[0].amount_text, '0.5 NVDAc');

  const again = await btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'supply', txHash: TX });
  assert.equal(again.already, true);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM activity WHERE user_id = ?').get(u.id).n, 1, 'one transaction, one receipt');
});

test('a receipt is refused when the event is missing, for someone else, or the tx failed', async () => {
  const ctx = posCtx();
  const u = user(ctx, 'email:receipt2@mail.com');
  const TX = '0x' + 'ef'.repeat(32);
  await assert.rejects(btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'borrow', txHash: TX }), (e) => e.code === 'tx_pending');
  ctx.chain.morphoEventLogs.set(TX, { status: 'success', from: ADDR.alice, events: [{ name: 'Borrow', args: { id: ID_B, caller: ADDR.alice, onBehalf: ADDR.bob, receiver: ADDR.bob, assets: 1000000n, shares: 0n } }] });
  await assert.rejects(btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'borrow', txHash: TX }), (e) => e.code === 'not_yours');
  ctx.chain.morphoEventLogs.set(TX, { status: 'reverted', from: ADDR.alice, events: [] });
  await assert.rejects(btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'borrow', txHash: TX }), (e) => e.code === 'tx_failed');
  ctx.chain.morphoEventLogs.set(TX, { status: 'success', from: ADDR.alice, events: [{ name: 'Repay', args: { id: ID_B, caller: ADDR.alice, onBehalf: ADDR.alice, assets: 1n, shares: 1n } }] });
  await assert.rejects(btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'borrow', txHash: TX }), (e) => e.code === 'no_event');
  await assert.rejects(btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'borrow', txHash: 'nope' }), (e) => e.code === 'bad_tx');
});

test('lending USDC approves exactly and supplies it, and the withdrawal takes it back in shares', async () => {
  const ctx = posCtx();
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 300000000n, supplyShares: 300000000000000n, borrowAssets: 100000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.chain.morpho.positions.set(ID_B + ':' + ADDR.alice.toLowerCase(), { supplyShares: 50000000000000n, borrowShares: 50000000000000n, collateral: 100000000n });
  const pos = await morpho.positionFor(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77 });
  assert.equal(pos.position.lent, '50000000', 'fifty USDC supplied');
  assert.equal(pos.wallet.usdc, '60000000', 'the wallet has 60 USDC');

  const lend = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'lend', amountMicro: '10000000' });
  assert.equal(lend.calls.length, 2);
  assert.equal(decode(lend.calls[0], btx.ERC20_ABI).args[1], 10000000n, 'the approval is exact');
  const sup = decode(lend.calls[1], btx.MORPHO_ABI);
  assert.equal(sup.functionName, 'supply');
  assert.equal(sup.args[1], 10000000n);
  assert.equal(String(sup.args[3]).toLowerCase(), ADDR.alice.toLowerCase());
  assert.equal(lend.summary.lent, '60000000');

  const back = await btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'unlend' });
  assert.equal(back.calls.length, 1);
  const wd = decode(back.calls[0], btx.MORPHO_ABI);
  assert.equal(wd.functionName, 'withdraw');
  assert.equal(wd.args[1], 0n, 'shares mode, so no dust is left');
  assert.equal(wd.args[2], 50000000000000n);
  assert.equal(back.summary.amount, '50000000');

  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'lend', amountMicro: '61000000' }), (e) => e.code === 'over_balance');
  // the market is almost fully lent out: only 10 USDC is free, and 50 is supplied
  ctx.chain.morpho.markets.set(ID_B, { supplyAssets: 300000000n, supplyShares: 300000000000000n, borrowAssets: 290000000n, borrowShares: 100000000000000n, lastUpdate: 0, fee: 0n });
  ctx.morphoPosCache = new Map(); // a fresh read, as the real prepare always does
  await assert.rejects(btx.prepare(ctx, { address: ADDR.alice, token: tok(ctx), lltvPct: 77, action: 'unlend' }), (e) => e.code === 'thin_market');
});

test('a supply USDC receipt records from the event, like every other', async () => {
  const ctx = posCtx();
  const u = user(ctx, 'email:lend@mail.com');
  const TX = '0x' + 'cd'.repeat(32);
  ctx.chain.morphoEventLogs.set(TX, { status: 'success', from: ADDR.alice, events: [{ name: 'Supply', args: { id: ID_B, caller: ADDR.alice, onBehalf: ADDR.alice, assets: 10000000n, shares: 9999999n } }] });
  const r = await btx.confirm(ctx, { userId: u.id, address: ADDR.alice, marketId: ID_B, action: 'lend', txHash: TX });
  assert.equal(r.kind, 'borrow_lend');
  const row = ctx.db.prepare('SELECT amount_micro, counterparty FROM activity WHERE user_id = ?').get(u.id);
  assert.equal(row.amount_micro, '10000000');
  assert.equal(row.counterparty, 'NVDAc');
});
