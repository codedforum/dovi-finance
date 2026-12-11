'use strict';
// A rate quote states what you receive, and the market session states what book it quotes against.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx } = require('./helpers');
const fx = require('../server/fx');
const market = require('../server/market');

// An official-only source, so the rate is a constant the arithmetic can be checked against.
const official = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500.5 } }) });

function ctxWith(now) {
  const ctx = makeCtx();
  ctx.fetch = official;
  ctx.now = () => now || 1796000000000;
  return ctx;
}

test('a quote states the applied rate, the fee and the exact amount out, in minor units', async () => {
  const ctx = ctxWith();
  const q = await fx.quote(ctx, { side: 'buy', amount: 200000 });
  assert.equal(q.available, true);
  assert.equal(q.rate, 1500.5);
  assert.equal(q.feeBps, 100);
  // 0.99 of the headline rate, and the headline rate is not what the person gets.
  assert.ok(q.effectiveRate < q.rate);
  // 2000 naira at 1500.5 less 1 percent: 1.319570 dollars, held at six decimals.
  assert.equal(q.toAmount, '1319560');
  assert.equal(q.toDecimals, 6);
  assert.equal(q.centsRounded, 1.31);
  assert.ok(q.expiresAt > q.issuedAt);
  assert.match(q.quoteId, /^fx_[0-9a-f]{12}$/);
});

test('the destination is never rounded to cents, so a small transfer keeps its value', async () => {
  const ctx = ctxWith();
  // 100 naira is 0.065977 dollars. Cents rounding would say 0.06 and lose 9 percent of it.
  const q = await fx.quote(ctx, { side: 'buy', amount: 10000 });
  assert.equal(q.toAmount, '65977');
  assert.equal(q.centsRounded, 0.06);
  assert.ok(Number(q.toAmount) > 60000, 'the quote holds the value the cents figure drops');
});

test('the other direction quotes whole kobo', async () => {
  const ctx = ctxWith();
  const q = await fx.quote(ctx, { side: 'sell', amount: 5000000 });
  assert.equal(q.pair, 'USD/NGN');
  assert.equal(q.toDecimals, 2);
  // 5 dollars at 1500.5 less 1 percent: 7427.47 naira, 742747 kobo.
  assert.equal(q.toAmount, '742747');
  assert.equal(q.centsRounded, 7427);
});

test('a quote says which market it came from, and refuses a bad amount', async () => {
  const ctx = ctxWith();
  const q = await fx.quote(ctx, { side: 'sell', amount: 1000 });
  assert.equal(q.basis, 'official');
  const bad = await fx.quote(ctx, { side: 'buy', amount: 0 });
  assert.equal(bad.available, false);
  assert.equal(bad.error, 'bad_amount');
});

test('the public endpoint serves the quote for an amount, and the bare rate without one', async () => {
  const { createApp } = require('../server/app');
  const http = require('node:http');
  const ctx = makeCtx({ env: { DOVI_ENV: 'test' } });
  ctx.fetch = official;
  ctx.env = {};
  ctx.cdpAuth = { mintFor: () => 'j', jwks: () => ({ keys: [] }) };
  const server = http.createServer(createApp(ctx).handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const withAmount = await (await fetch(base + '/api/public/fx?side=buy&amount=200000')).json();
    assert.equal(withAmount.available, true);
    assert.equal(withAmount.pair, 'NGN/USD');
    assert.ok(withAmount.toAmount);
    const bare = await (await fetch(base + '/api/public/fx')).json();
    assert.equal(bare.rate, 1500.5);
    assert.equal(bare.toAmount, undefined, 'a bare rate carries no amount');
  } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});

test('the session is New York time: regular, overnight, and closed at the weekend', () => {
  // Thu 10 Dec 2026, 10:00 New York.
  assert.equal(market.state(Date.parse('2026-12-10T15:00:00Z')).marketStatus, 'regular');
  // Thu 01:00 New York is the overnight session, still tradable.
  assert.equal(market.state(Date.parse('2026-12-10T06:00:00Z')).marketStatus, 'overnight');
  // Saturday, and Sunday morning, are closed.
  assert.equal(market.state(Date.parse('2026-12-12T15:00:00Z')).marketStatus, 'closed');
  assert.equal(market.state(Date.parse('2026-12-13T10:00:00Z')).tradable, false);
  // Sunday 21:00 New York reopens the week.
  assert.equal(market.state(Date.parse('2026-12-14T02:00:00Z')).tradable, true);
  // And the session reports how long it has left rather than saying "open" forever.
  assert.ok(market.state(Date.parse('2026-12-10T14:00:00Z')).inSessionMinutes > 0);
});

test('a closed book is refused unless the deployment trades around the clock', () => {
  const closed = Date.parse('2026-12-12T15:00:00Z');
  const gated = { now: () => closed, cfg: { stocks: { allHours: '0' } } };
  assert.throws(() => market.assertTradable(gated, 'NVDAc'), (e) => e.code === 'market_closed');
  const open = { now: () => closed, cfg: { stocks: { allHours: '1' } } };
  assert.equal(market.assertTradable(open, 'NVDAc').marketStatus, 'closed');
});

test('a quote is a lock: it is stored, single use, and the order path can redeem it', async () => {
  const ctx = ctxWith();
  const q = await fx.quote(ctx, { side: 'buy', amount: 200000 });
  const row = ctx.db.prepare('SELECT * FROM rate_quotes WHERE id = ?').get(q.quoteId);
  assert.ok(row, 'the quote is a row, not advice');
  assert.equal(row.rate_milli, String(q.rateMilli));
  assert.equal(row.amount_kobo, '200000');
  assert.equal(row.used_at, null);
  const rates = require('../server/rates');
  const used = rates.consume(ctx, { quoteId: q.quoteId, side: 'buy' });
  assert.equal(used.rate, q.rate);
  assert.throws(() => rates.consume(ctx, { quoteId: q.quoteId, side: 'buy' }), (e) => e.code === 'quote_used');
  // Proxim issues a signature and then never sends it back; here the second use is refused.
  assert.equal(q.redeem.field, 'quoteId');
});
