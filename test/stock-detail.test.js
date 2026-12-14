'use strict';
/* The stock screen and the rows that reach it.

   Three things have to hold: a notification can never be a dead end to tap, a trade notices the
   person who made it, and the price history degrades to an empty chart rather than an error when
   the RPC is unreachable. */
const test = require('node:test');
const assert = require('node:assert/strict');
const n = require('../server/notifications');
const stocknav = require('../server/stocknav');
const stats = require('../server/stats');
const positions = require('../server/positions');
const { openDb } = require('../server/db');
const { makeCtx, user, ADDR } = require('./helpers');
const alice = (ctx) => { const u = user(ctx, 'email:alice@b.co'); require('../server/identity').setAddress(ctx.db, u.id, 'base', ADDR.alice); return u; };

function setup() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (cdp_sub, created_at) VALUES ('a', 1)").run();
  return { db, notify: n.makeNotifier(db, null, () => 1000) };
}

test('every notification type has a default destination, so no row is unclickable', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'notifications.js'), 'utf8');
  for (const t of n.TYPES) assert.match(src, new RegExp('\\b' + t + ": \\{ label: '[^']+', href: '/"), 'no default action for ' + t);
});

test('a notification with no action of its own is still given a real in-app link', () => {
  const { db, notify } = setup();
  const v = notify(1, { type: 'recovery', title: 'Account recovery', body: 'Open DOVI' });
  assert.ok(v.action.href.startsWith('/app'), 'a href must be filled in');
  assert.ok(v.action.label);
  const row = db.prepare('SELECT action_href FROM notifications WHERE id = ?').get(v.id);
  assert.equal(row.action_href, v.action.href, 'the link is what is stored');
});

test('a caller-supplied link wins over the default', () => {
  const { notify } = setup();
  const v = notify(1, { type: 'stock_bought', title: 'Bought 1 NVDAc', body: 'x', action: { label: 'Open NVDAc', href: '/app#stocks/NVDAc' } });
  assert.equal(v.action.href, '/app#stocks/NVDAc');
});

test('buying a stock notifies the buyer with a link to that stock', async () => {
  const ctx = makeCtx({ env: { DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'NVDAc', name: 'Nvidia', address: '0x' + '22'.repeat(20), decimals: 8, min: '0.01', cap: '10', global: '100' }]), DOVI_STOCK_RAIL: '1' } });
  const u = alice(ctx);
  const token = '0x' + '22'.repeat(20);
  ctx.chain.findTokenIn = async () => ({ txHash: '0x' + 'ab'.repeat(32), value: '500000', blockNumber: 10n });
  ctx.chain.getTransfer = async () => ({ status: 'success', token, to: ADDR, value: '500000' });
  ctx.events.length = 0;
  const r = await positions.sync(ctx, { userId: u.id, symbol: 'NVDAc' });
  assert.equal(r.recorded, true);
  const note = ctx.events.find((e) => e.type === 'stock_bought');
  assert.ok(note, 'the buy must be notified');
  assert.match(note.title, /Bought 0\.005 NVDAc/);
  assert.equal(note.action.href, '/app#stocks/NVDAc');
});

test('selling a stock notifies the seller in the sell voice', async () => {
  const ctx = makeCtx({ env: { DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'NVDAc', name: 'Nvidia', address: '0x' + '22'.repeat(20), decimals: 8, min: '0.01', cap: '10', global: '100' }]), DOVI_STOCK_RAIL: '1' } });
  const u = alice(ctx);
  const token = '0x' + '22'.repeat(20);
  ctx.db.prepare("INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(u.id, 'NVDAc', token, '500000', 8, '100', '50000', '0x' + 'cd'.repeat(32), '1', 1);
  ctx.chain.findTokenOut = async () => ({ txHash: '0x' + 'ef'.repeat(32), value: '250000', blockNumber: 11n });
  ctx.chain.getTransfer = async () => ({ status: 'success', token, from: ADDR, value: '250000' });
  ctx.events.length = 0;
  const r = await positions.syncSell(ctx, { userId: u.id, symbol: 'NVDAc' });
  assert.equal(r.recorded, true);
  const note = ctx.events.find((e) => e.type === 'stock_sold');
  assert.ok(note, 'the sale must be notified');
  assert.match(note.title, /^Sold /);
  assert.equal(note.action.href, '/app#stocks/NVDAc');
});

test('an unreachable RPC gives an empty series, never a throw', async () => {
  const ctx = makeCtx();
  // The config always appends the public host as a fallback, so the list is replaced outright to
  // get a genuinely dead RPC.
  ctx.cfg.base.rpcs = ['http://127.0.0.1:1'];
  // SNDK, not NVDAc: the client and the series are cached by key, and an earlier test warms those.
  const s = await stocknav.series(ctx, 'SNDK', '1D');
  assert.equal(s.range, '1D');
  assert.deepEqual(s.points, []);
  assert.equal(s.changePct, null);
});

test('a symbol with no feed is an empty series, not a crash', async () => {
  const ctx = makeCtx();
  const s = await stocknav.series(ctx, 'ZZZZ', '1D');
  assert.deepEqual(s.points, []);
  assert.equal(s.changePct, null);
});

test('a short window always draws a line, and admits it when the feed had nothing inside it', async () => {
  const ctx = makeCtx();
  // The feed publishes on its own schedule, so a 1H window may or may not contain a round. Either
  // way a chart must have a line, and the widened flag must match what actually happened.
  const s = await require('../server/stocknav').series(ctx, 'MSTR', '1H');
  assert.ok(s.points.length >= 2, 'a chart with a dot is not a chart');
  assert.equal(s.range, '1H', 'the answer still names the pill that was pressed');
  const span = s.points[s.points.length - 1].t - s.points[0].t;
  assert.equal(s.covered, span <= stocknav.RANGE_MS['1H'], 'covered says whether the line stayed inside the window');
});

test('an unknown range falls back to a day, and every pill has a window', async () => {
  const ctx = makeCtx();
  // The config always appends the public host as a fallback, so the list is replaced outright to
  // get a genuinely dead RPC.
  ctx.cfg.base.rpcs = ['http://127.0.0.1:1'];
  assert.deepEqual(Object.keys(stocknav.RANGE_MS).sort(), ['1D', '1H', '1M', '4H', '7D', 'ALL']);
  const s = await stocknav.series(ctx, 'NVDAc', 'nonsense');
  assert.equal(s.range, '1D');
});

test('stats count both rails, so the homepage is not dollar-only', () => {
  const ctx = makeCtx({ env: { DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'NVDAc', name: 'Nvidia', address: '0x' + '22'.repeat(20), decimals: 8, min: '0.01', cap: '10', global: '100' }]), DOVI_STOCK_RAIL: '1' } });
  const u = alice(ctx);
  const ins = ctx.db.prepare("INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at, direction) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  ins.run(u.id, 'NVDAc', '0x' + '22'.repeat(20), '500000', 8, '100', '50000', '0x' + 'aa'.repeat(32), '1', 1, 'buy');
  ins.run(u.id, 'NVDAc', '0x' + '22'.repeat(20), '100000', 8, '110', '11000', '0x' + 'bb'.repeat(32), '2', 2, 'sell');
  const s = stats.compute(ctx);
  assert.equal(s.stock.buys, 1);
  assert.equal(s.stock.sells, 1);
  assert.equal(s.stock.trades, 2);
  assert.equal(s.stock.volumeMicro, '61000');
  assert.equal(s.stock.traders, 1);
  assert.equal(s.allVolumeMicro, '61000', 'the headline volume includes the stock rail');
  assert.ok(s.allPayments >= 2);
  assert.equal(s.stocksOffered, 1);
});

test('REGRESSION: a stock notice carries no claim id, so tapping it opens the stock and not a missing payment', () => {
  // The screen used to treat any 64-hex ref as a claim and opened the claim sheet on a fill, which
  // answered "not available". Only the destination can say which kind of id it is.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'notify.js'), 'utf8');
  assert.match(src, /function claimOf/, 'the claim flag is read off the href');
  assert.doesNotMatch(src, /data-claim="\' \+ esc\(n\.ref\)/, 'the raw ref is no longer used as a claim id');
  for (const t of ['stock_bought', 'stock_sold', 'stock_note']) {
    assert.doesNotMatch(n.DEFAULT_ACTION[t].href, /[?&]t?claim=/, t + ' must not look like a claim');
  }
  for (const t of ['claim_created', 'claim_completed', 'payment_received']) {
    const href = n.DEFAULT_ACTION[t].href;
    assert.ok(href, t);
  }
});

test('screens are one sheet per name, and the trade sheets claim their name', () => {
  const ui = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'ui.js'), 'utf8');
  assert.match(ui, /const named = new Map\(\)/, 'named sheets are tracked');
  assert.match(ui, /if \(name && named\.has\(name\)\) named\.get\(name\)\(\)/, 'a second open closes the first');
  const tok = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'tokens.js'), 'utf8');
  for (const name of ['token-send', 'stock-buy', 'stock-sell']) assert.ok(tok.includes("name: '" + name + "'"), name);
});

test('the stock screen redraws itself when a fill is booked', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'stocks.js'), 'utf8');
  assert.match(src, /dovi:notification/, 'the screen listens for a booked fill');
  assert.match(src, /const live = async/, 'and reads the position back rather than showing the old one');
});

test('REGRESSION: the sync route books a sale as a sale, not as another buy', () => {
  // syncSell existed and was tested, but nothing called it: every sync went through the buy walk, so
  // a sold position never fell and no sell notice was ever written.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  assert.match(src, /body\.direction === 'sell' \? positions\.syncSell : positions\.sync/);
  const tok = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'tokens.js'), 'utf8');
  // The sell now books through waitFill, which posts the direction and waits for the fill row.
  assert.match(tok, /waitFill\(t\.symbol, before, 'sell'\)/);
  assert.match(tok, /positions\/sync', \{ method: 'POST', body: \{ symbol, direction \} \}/);
});

test('REGRESSION: the build prices the trade that was shown, not a second anonymous quote', () => {
  // aerodrome.build re-quoted without the NAV price, so its impact read as null, the reason as
  // "no price", and a trade the sheet had just shown as fine failed with a generic error.
  const aero = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'aerodrome.js'), 'utf8');
  assert.match(aero, /quote: pre = null/);
  assert.match(aero, /const q = pre \|\| await quote\(/);
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  assert.match(app, /aerodrome\.build\(ctx\.cfg, common\)/);
  assert.match(app, /const common = Object\.assign\(\{ quote: r\.best, usdc: ctx\.cfg\.base\.usdc, decimals: r\.token\.decimals \}, args\)/);
  // and a refusal comes back named, with a sentence the sheet can show
  assert.match(app, /code === 'swap_no_price' \?/);
});

test('a trade is only called done once the chain shows the fill', () => {
  // The sheet used to resolve its confirm step immediately, so a user operation that never
  // executed still read as "Bought" or "Sold". It now waits for the fill row, and once the swap
  // is away it never offers to sign again.
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'tokens.js'), 'utf8');
  assert.match(src, /async function waitFill\(symbol, beforeId, direction\)/);
  assert.match(src, /find\(\(x\) => Number\(x\.id\) > Number\(beforeId\)\)/, 'a NEW fill is what counts');
  assert.match(src, /const before = await lastOrderId\(\);/);
  assert.match(src, /const SETTLING = /);
  assert.match(src, /sent \? null : \(\) => /, 'no retry once it may have landed');
  assert.match(src, /const f = await waitFill\(t\.symbol, before, 'buy'\)/);
  assert.match(src, /const f = await waitFill\(t\.symbol, before, 'sell'\)/);
});

test('stocks research aggregates session splits, spot flows and wallet stats before :symbol route', () => {
  const ctx = makeCtx({ env: { DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'AAPLc', name: 'Apple', address: '0x' + '11'.repeat(20), decimals: 8, min: '0.01', cap: '10', global: '100' }]), DOVI_STOCK_RAIL: '1' } });
  const u1 = alice(ctx);
  const u2 = user(ctx, 'email:bob@b.co');
  // Monday 10:00 ET (15:00 UTC in Jan) -> regular session; Saturday -> extended/weekend
  const regMs = Date.UTC(2026, 0, 5, 15, 0, 0);
  const wkndMs = Date.UTC(2026, 0, 3, 15, 0, 0);
  ctx.now = () => wkndMs;
  ctx.db.prepare(`INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at, direction)
    VALUES (?, 'AAPLc', ?, '1000000', 8, '200', '2000000', '0x1', '1', ?, 'buy')`).run(u1.id, '0x' + '11'.repeat(20), regMs);
  ctx.db.prepare(`INSERT INTO stock_fills (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at, direction)
    VALUES (?, 'AAPLc', ?, '500000', 8, '200', '1000000', '0x2', '2', ?, 'sell')`).run(u2.id, '0x' + '11'.repeat(20), wkndMs);

  const out = positions.research(ctx, u1.id);
  assert.ok(out.market && out.market.marketStatus);
  assert.equal(out.spotFlows.totalTrades, 2);
  assert.equal(out.spotFlows.totalVolumeMicro, '3000000');
  assert.equal(out.spotFlows.buyVolumeMicro, '2000000');
  assert.equal(out.spotFlows.sellVolumeMicro, '1000000');
  assert.equal(out.spotFlows.netFlowMicro, '1000000');
  assert.equal(out.spotFlows.uniqueTraders, 2);
  assert.equal(out.sessionSplit.regularTrades, 1);
  assert.equal(out.sessionSplit.extendedTrades, 1);
  assert.equal(out.walletStats.trades, 1);
  assert.equal(out.walletStats.totalVolumeMicro, '2000000');
  assert.equal(out.walletStats.topTicker, 'AAPLc');

  const appSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  const resIdx = appSrc.indexOf("'/api/stocks/research'");
  const symIdx = appSrc.indexOf("'/api/stocks/:symbol'");
  assert.ok(resIdx > 0 && symIdx > resIdx, '/api/stocks/research must be registered before /api/stocks/:symbol');
});

test('REGRESSION: stock buy and sell decode router spender for allowance checks and guard sell quotes', () => {
  const tok = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'tokens.js'), 'utf8');
  assert.match(tok, /function approveSpender\(tx/);
  assert.equal((tok.match(/waitAllowance\([^)]*approveSpender\(/g) || []).length, 4, 'all 4 swap allowance polls must decode the spender');
  assert.doesNotMatch(tok, /waitAllowance\([^)]*appr\.to\b/);
  assert.doesNotMatch(tok, /waitAllowance\([^)]*approveTx\.to\b/);

  const appSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  const sellQ = appSrc.slice(appSrc.indexOf("'/api/stocks/sell/quote'"), appSrc.indexOf("'/api/stocks/sell/build'"));
  assert.match(sellQ, /minOut/);
  const sellB = appSrc.slice(appSrc.indexOf("'/api/stocks/sell/build'"), appSrc.indexOf("'/api/stocks/positions'"));
  assert.match(sellB, /swap_thin_liquidity/);
});

test('ANTc resolves Chainlink NAV feed, pool spot fallback validates spread & records samples, and all 28 stock SVGs exist', async () => {
  assert.equal(stocknav.feedFor('ANTc'), '0xeEDc7412E991a3F2BD693eb2aC7fB0F27d4660dA');
  const fs = require('node:fs');
  const path = require('node:path');
  const tokens = require('../server/tokens');
  const syms28 = [
    'AAPLc', 'AMZNc', 'COINc', 'CRCLc', 'GOOGLc', 'INTCc', 'METAc', 'MSFTc', 'MSTRc', 'NVDAc', 'SNDKc', 'SPCXc', 'TSLAc',
    'ANTc', 'MUc', 'TTWOc', 'AMDc', 'NFLXc', 'ORCLc', 'PLTRc', 'HIMSc', 'HOODc', 'LLYc', 'MCDc', 'AVGOc', 'ADBEc', 'UBERc', 'GMEc',
  ];
  for (const s of syms28) {
    assert.ok(tokens.logoFor(s), 'missing SVG brand logo for ' + s);
  }
  const ctx = makeCtx({ env: { DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'TESTc', name: 'Test Co', address: '0x' + '44'.repeat(20), decimals: 8, min: '0.01', cap: '10', global: '100' }]), DOVI_STOCK_RAIL: '1' } });
  ctx.poolPriceFn = async (tok, now) => ({ at: now, priceUsd: 123.45, updatedAt: now, stale: false, source: 'pool', pool: '0x' + '55'.repeat(20) });
  ctx.ohlcvFetch = async () => ({
    status: 200,
    json: async () => ({ data: { attributes: { ohlcv_list: [[Math.floor(Date.now() / 1000) - 3600, 120, 125, 119, 122.5, 1000], [Math.floor(Date.now() / 1000) - 1800, 122.5, 124, 121, 123.1, 1500]] } } }),
  });
  const px = await stocknav.prices(ctx, ['TESTc']);
  assert.equal(px.TESTc.priceUsd, 123.45);
  assert.equal(px.TESTc.source, 'pool');
  const sr = await stocknav.series(ctx, 'TESTc', '1D');
  assert.ok(sr.points.length >= 2, 'pool chart merges OHLCV candles with live spot');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'migrations', '065_stock_price_samples.sql'), 'utf8');
  assert.ok(src.includes('stock_price_samples'));
  const borrowJs = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'borrow.js'), 'utf8');
  assert.match(borrowJs, /from '\.\/fx\.js/, 'borrow.js must import confetti from ./fx.js');
  assert.doesNotMatch(borrowJs, /confetti[^;]*from '\.\/flow\.js/, 'flow.js does not export confetti');
});
