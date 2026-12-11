'use strict';
// A holding is only recorded when the chain shows it, and the quantity comes from the log.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const positions = require('../server/positions');
const stocknav = require('../server/stocknav');

const NVDA = '0x2222222222222222222222222222222222222222';
const ME = ADDR.bob;

function world(opts = {}) {
  const ctx = makeCtx({ env: {
    DOVI_NETWORK: 'mainnet', DOVI_STOCK_RAIL: '1',
    DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'NVDAc', name: 'NVIDIA', address: NVDA, decimals: 8, min: '0.01', cap: '10', global: '100' }]),
  } });
  const bob = user(ctx, 'email:bob@mail.com', [['email', 'bob@mail.com', 'bob@mail.com']]);
  require('../server/identity').setAddress(ctx.db, bob.id, 'base', ME);
  const calls = [];
  ctx.chain.findTokenIn = async (a) => { calls.push(a); return opts.hit === undefined ? { txHash: '0xfeed', value: '150000000', blockNumber: 77 } : opts.hit; };
  ctx.chain.getTransfer = async () => (opts.receipt || { status: 'success', transfers: [] });
  return { ctx, bob, calls };
}

test('a verified transfer becomes a recorded fill, with the quantity from the log', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 200 } });
  try {
    const r = await positions.sync(w.ctx, { userId: w.bob.id, symbol: 'nvdaC' });
    assert.equal(r.recorded, true);
    assert.equal(r.qty, '150000000');
    // The search named the token and the person's own address, not an amount the client sent.
    assert.equal(w.calls[0].token, NVDA);
    assert.equal(w.calls[0].to, ME);
    const row = w.ctx.db.prepare('SELECT * FROM stock_fills').get();
    assert.equal(row.qty, '150000000');
    assert.equal(row.price_usd, '200');
    // 1.5 tokens at 200 dollars is 300 dollars, held in micro units.
    assert.equal(row.usd_micro, '300000000');
  } finally { stocknav.prices = nav; }
});

test('the same transaction is never recorded twice', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 200 } });
  try {
    assert.equal((await positions.sync(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' })).recorded, true);
    const second = await positions.sync(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' });
    assert.equal(second.recorded, false);
    assert.equal(w.ctx.db.prepare('SELECT COUNT(*) n FROM stock_fills').get().n, 1);
    // The guard is handed to the search, so it skips the known hash instead of re-reading it.
    assert.equal(typeof w.calls[1].isUsed, 'function');
    assert.equal(await w.calls[1].isUsed('0xfeed'), true);
  } finally { stocknav.prices = nav; }
});

test('a reverted receipt books nothing', async () => {
  const w = world({ receipt: { status: 'reverted', transfers: [] } });
  await assert.rejects(positions.sync(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' }), (e) => e.code === 'not_settled');
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) n FROM stock_fills').get().n, 0);
});

test('holdings total per symbol, with cost basis and profit, and a missing price stays null', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 250 } });
  try {
    w.ctx.db.prepare('INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(w.bob.id, 'NVDAc', NVDA, '100000000', 8, '200', '200000000', '0xa', '1', Date.now());
    w.ctx.db.prepare('INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(w.bob.id, 'NVDAc', NVDA, '50000000', 8, null, null, '0xb', '2', Date.now());
    const out = await positions.list(w.ctx, w.bob.id);
    const p = out.positions[0];
    assert.equal(p.qty, '150000000');
    assert.equal(p.priceUsd, 250);
    // 1.5 at 250 is 375 dollars, against a 200 dollar basis: 175 dollars up.
    assert.equal(p.valueMicro, '375000000');
    assert.equal(p.costMicro, null, 'one unknown basis makes the whole basis unknown');
    assert.equal(p.pnlMicro, null);
    assert.equal(p.fills, 2);
  } finally { stocknav.prices = nav; }
});

test('no wallet, unknown token and a missing chain reader are named errors', async () => {
  const w = world({ hit: null });
  const loner = user(w.ctx, 'x:9', [['x', '9', '@loner']]);
  await assert.rejects(positions.sync(w.ctx, { userId: loner.id, symbol: 'NVDAc' }), (e) => e.code === 'no_wallet');
  await assert.rejects(positions.sync(w.ctx, { userId: w.bob.id, symbol: 'ZZZc' }), (e) => e.code === 'unknown_token');
  assert.equal((await positions.sync(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' })).recorded, false);
  const noChain = { ...w.ctx, chain: {} };
  await assert.rejects(positions.sync(noChain, { userId: w.bob.id, symbol: 'NVDAc' }), (e) => e.code === 'chain_unavailable');
});

// --- selling reduces the position by the same verified route ---------------------------------

function sold(opts = {}) {
  const w = world(opts);
  w.ctx.chain.findTokenOut = async (a) => { w.outCalls = w.outCalls || []; w.outCalls.push(a); return opts.out === undefined ? { txHash: '0xsell', value: '40000000', blockNumber: 90 } : opts.out; };
  return w;
}

const give = (ctx, id, qty, usd) => ctx.db.prepare('INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run(id, 'NVDAc', NVDA, String(qty), 8, '200', usd == null ? null : String(usd), '0xbuy' + qty, '1', Date.now());

test('a sale is recorded from the outbound transfer, and the holding falls by it', async () => {
  const w = sold();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 200 } });
  try {
    give(w.ctx, w.bob.id, 100000000, 200000000); // 1 token, 200 dollars
    const r = await positions.syncSell(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' });
    assert.equal(r.recorded, true);
    assert.equal(r.qty, '40000000');
    // The search goes from the person's own address, so a transfer in is not mistaken for a sale.
    assert.equal(w.outCalls[0].from, ME);
    assert.equal(w.outCalls[0].token, NVDA);
    const out = await positions.list(w.ctx, w.bob.id);
    assert.equal(out.positions[0].qty, '60000000', '0.4 of 1 token is gone');
    // Average cost at 200 dollars survives the partial exit: 0.6 left was bought at 200.
    assert.equal(out.positions[0].costMicro, '120000000');
  } finally { stocknav.prices = nav; }
});

test('a sale cannot exceed the position, and an empty position cannot sell at all', async () => {
  const w = sold({ out: { txHash: '0xbig', value: '500000000', blockNumber: 91 } });
  give(w.ctx, w.bob.id, 100000000, 200000000);
  await assert.rejects(positions.syncSell(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' }), (e) => e.code === 'over_sold');
  const empty = sold();
  await assert.rejects(positions.syncSell(empty.ctx, { userId: empty.bob.id, symbol: 'NVDAc' }), (e) => e.code === 'nothing_held');
});

test('selling everything empties the holding instead of zeroing it out', async () => {
  const w = sold({ out: { txHash: '0xall', value: '100000000', blockNumber: 92 } });
  give(w.ctx, w.bob.id, 100000000, 200000000);
  await positions.syncSell(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' });
  const out = await positions.list(w.ctx, w.bob.id);
  assert.equal(out.positions.length, 0);
});

test('a failed sale transaction is not booked, and a reader without the outbound search says so', async () => {
  const w = sold({ receipt: { status: 'reverted', transfers: [] } });
  give(w.ctx, w.bob.id, 100000000, 200000000);
  await assert.rejects(positions.syncSell(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' }), (e) => e.code === 'not_settled');
  const noOut = { ...w.ctx, chain: { ...w.ctx.chain, findTokenOut: undefined } };
  await assert.rejects(positions.syncSell(noOut, { userId: w.bob.id, symbol: 'NVDAc' }), (e) => e.code === 'chain_unavailable');
});

// --- average cost is walked forwards, so a re-entry is priced at what it cost -----------------

const lot = (ctx, id, dir, qty, usd, block) => ctx.db.prepare('INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at, direction) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
  .run(id, 'NVDAc', NVDA, String(qty), 8, '100', usd == null ? null : String(usd), '0x' + dir + block, block, Date.now() + Number(block), dir);

test('a re-entry is costed at what it cost, not at the lifetime average of every unit ever bought', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 200 } });
  try {
    lot(w.ctx, w.bob.id, 'buy', 100000000, 100000000, 1);   // 1 token at 100
    lot(w.ctx, w.bob.id, 'sell', 100000000, 200000000, 2);  // the whole lot out at 200
    lot(w.ctx, w.bob.id, 'buy', 100000000, 200000000, 3);   // 1 token back at 200
    const out = await positions.list(w.ctx, w.bob.id);
    // Lifetime averaging would say 150 here, which understates the basis of what is held by a third.
    assert.equal(out.positions[0].costMicro, '200000000');
    assert.equal(out.positions[0].qty, '100000000');
    // The exit itself realised a gain of 100, and it survives the re-entry.
    assert.equal(out.positions[0].realizedMicro, '100000000');
  } finally { stocknav.prices = nav; }
});

test('a partial exit realises against the average and leaves the remaining basis alone', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 300 } });
  try {
    lot(w.ctx, w.bob.id, 'buy', 100000000, 100000000, 1);   // 1 token at 100
    lot(w.ctx, w.bob.id, 'buy', 100000000, 300000000, 2);   // another at 300, average 200
    lot(w.ctx, w.bob.id, 'sell', 100000000, 300000000, 3);  // half out at 300, against a 200 average
    const p = (await positions.list(w.ctx, w.bob.id)).positions[0];
    assert.equal(p.qty, '100000000');
    assert.equal(p.costMicro, '200000000', 'the unit still held carries the average, not the sale price');
    assert.equal(p.realizedMicro, '100000000', 'sold at 300 against 200 is 100 realised');
  } finally { stocknav.prices = nav; }
});

test('a sale with no known price leaves the realised figure unknown instead of reading as a full loss', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: {} });
  try {
    lot(w.ctx, w.bob.id, 'buy', 100000000, 100000000, 1);
    lot(w.ctx, w.bob.id, 'sell', 50000000, null, 2);
    const p = (await positions.list(w.ctx, w.bob.id)).positions[0];
    assert.equal(p.realizedMicro, null);
    assert.equal(p.costMicro, '50000000');
  } finally { stocknav.prices = nav; }
});

test('every unrecorded sale in the window is booked in one sync, not just the newest', async () => {
  const w = world();
  const nav = stocknav.prices;
  stocknav.prices = async () => ({ NVDAc: { priceUsd: 200 } });
  const queue = [
    { txHash: '0xs1', value: '20000000', blockNumber: 95 },
    { txHash: '0xs2', value: '30000000', blockNumber: 94 },
    null,
  ];
  try {
    give_a: {
      w.ctx.chain.findTokenOut = async (a) => {
        // the reader must be told which hashes are already booked, or it returns them again
        if (a.isUsed && (await a.isUsed('0xs1'))) queue.shift();
        return queue[0];
      };
    }
    const c = require('./helpers').makeCtx;
    void c;
    w.ctx.db.prepare('INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(w.bob.id, 'NVDAc', NVDA, '100000000', 8, '200', '200000000', '0xbuybig', '1', Date.now());
    const r = await positions.syncSell(w.ctx, { userId: w.bob.id, symbol: 'NVDAc' });
    assert.equal(r.booked.length, 2);
    const p = (await positions.list(w.ctx, w.bob.id)).positions[0];
    assert.equal(p.qty, '50000000', 'both sales came off the holding');
  } finally { stocknav.prices = nav; }
});

// --- one list for every trade -------------------------------------------------------------

test('orders lists every fill newest first, both directions, with a page cursor', () => {
  const w = world();
  lot(w.ctx, w.bob.id, 'buy', 100000000, 100000000, 1);
  lot(w.ctx, w.bob.id, 'sell', 40000000, 90000000, 2);
  lot(w.ctx, w.bob.id, 'buy', 50000000, 60000000, 3);
  const out = positions.orders(w.ctx, { userId: w.bob.id, limit: 2 });
  assert.equal(out.orders.length, 2);
  assert.deepEqual(out.orders.map((o) => o.direction), ['buy', 'sell'], 'newest first');
  assert.equal(out.orders[0].symbol, 'NVDAc');
  assert.equal(out.orders[0].usdMicro, '60000000');
  assert.ok(out.next, 'a full page offers the next one');
  const rest = positions.orders(w.ctx, { userId: w.bob.id, before: out.next });
  assert.equal(rest.orders.length, 1);
  assert.equal(rest.orders[0].direction, 'buy');
  assert.equal(rest.next, null, 'the last page has no cursor');
});
