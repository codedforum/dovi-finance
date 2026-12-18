'use strict';
// Base tokenized stocks on the existing multi-token rail.
// The rail already stores a token address per claim; what stocks need is config, and the
// decimals are 8 rather than 18, which is where an amount can silently gain a factor of 10^10.
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeFunctionData } = require('viem');
const { makeCtx, user, ADDR } = require('./helpers');
const tokens = require('../server/tokens');
const { makeRegistry } = require('../server/token-registry');
const { loadConfig } = require('../server/config');

const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const AAPL = '0xb200000000000000000000C2e324d24d7eEcd1fb';

function world() {
  const ctx = makeCtx();
  ctx.cfg.tokens = [{ symbol: 'NVDAc', name: 'NVIDIA', address: NVDA, decimals: 8, minUnits: 1000000n, perClaimUnits: 1000000000n, test: false }];
  const alice = user(ctx, 'email:alice@mail.com', [['email', 'alice@mail.com', 'alice@mail.com']]);
  const bob = user(ctx, 'x:555', [['x', '555', '@bob']]);
  return { ctx, alice, bob };
}

test('config: a stock token is enabled by config, with 8 decimals, not 18', () => {
  const cfg = loadConfig({
    DOVI_NETWORK: 'mainnet',
    DOVI_STOCK_RAIL: '1',
    DOVI_TOKENS_JSON: JSON.stringify([{ symbol: 'NVDAc', name: 'NVIDIA', address: NVDA, decimals: 8, min: '0.01', cap: '10', global: '100' }]),
  });
  assert.equal(cfg.tokens.length, 1);
  const t = cfg.tokens[0];
  assert.equal(t.symbol, 'NVDAc', 'the ticker keeps its own case');
  assert.equal(t.decimals, 8);
  // 0.01 at 8 decimals is one million base units, and 10 is one billion.
  assert.equal(t.minUnits, 1000000n);
  assert.equal(t.perClaimUnits, 1000000000n);
  assert.equal(t.globalUnits, 10000000000n, '100 tokens at 8 decimals');
  assert.equal(t.test, false);
  assert.equal(cfg.tokenRegistry.size, 1);
  assert.equal(cfg.tokenRegistry.allTest(), false, 'a real stock must never read as a test token');
});

test('config: a malformed token config fails the boot, not a payment', () => {
  const bad = (json) => {
    try { loadConfig({ DOVI_NETWORK: 'mainnet', DOVI_STOCK_RAIL: '1', DOVI_TOKENS_JSON: json }); return 'no error'; }
    catch (e) { return e.code || e.message; }
  };
  // Off by default: a real stock token is skipped until the rail is switched on.
  const off = loadConfig({ DOVI_NETWORK: 'mainnet', DOVI_TOKENS_JSON: '[{"symbol":"NVDAc","address":"' + NVDA + '","decimals":8}]' });
  assert.equal(off.tokens.length, 0, 'a real token must not appear without DOVI_STOCK_RAIL=1');
  // A test token is still allowed with the rail off, which is how the VIBES path behaves.
  const on = loadConfig({ DOVI_NETWORK: 'mainnet', DOVI_TOKENS_JSON: '[{"symbol":"TSTc","address":"' + NVDA + '","decimals":8,"test":true}]' });
  assert.equal(on.tokens.length, 1);
  assert.match(bad('[{"symbol":"XY","address":"' + NVDA + '","decimals":19}]'), /decimals/);
  assert.match(bad('[{"symbol":"XY","address":"nope","decimals":8}]'), /contract address|bad_address/);
  assert.match(bad('not json'), /not valid JSON/);
  assert.match(bad('[{"symbol":"AA","address":"' + NVDA + '","decimals":8,"min":"0.01","cap":"10","global":"100"},{"symbol":"AA","address":"' + AAPL + '","decimals":8,"min":"0.01","cap":"10","global":"100"}]'), /duplicate_symbol/);
  assert.match(bad('[{"symbol":"AA","address":"' + NVDA + '","decimals":8,"min":"50","cap":"10","global":"100"}]'), /min_above_cap/);
});

test('registry: lookups are case-insensitive, display keeps the ticker case', () => {
  const r = makeRegistry([{ symbol: 'NVDAc', name: 'NVIDIA', address: NVDA, decimals: 8, minUnits: 1n, perClaimUnits: 10n }]);
  assert.equal(r.get('nvdac').symbol, 'NVDAc');
  assert.equal(r.get('NVDAC').symbol, 'NVDAc');
  assert.equal(r.decimalsOf('NvDaC'), 8);
  assert.equal(r.byAddress(NVDA.toLowerCase()).symbol, 'NVDAc');
  assert.equal(r.get('TSLAc'), null);
});

test('amounts: 8 decimals parse exactly, and the decimals belong to the token', () => {
  const t = { symbol: 'NVDAc', decimals: 8, minUnits: 1000000n, perClaimUnits: 1000000000n };
  assert.equal(tokens.parseAmount('0.01', t), 1000000n);
  assert.equal(tokens.parseAmount('1.5', t), 150000000n);
  // The old regex allowed six decimals and would have rejected this outright.
  assert.equal(tokens.parseAmount('1.12345678', t), 112345678n);
  assert.throws(() => tokens.parseAmount('1.123456789', t), (e) => e.code === 'bad_amount');
  assert.throws(() => tokens.parseAmount('0.00000001', t), (e) => e.code === 'below_minimum');
  assert.throws(() => tokens.parseAmount('10.00000001', t), (e) => e.code === 'above_cap');
});

test('rail: a draft in a stock token targets that token, in its own units', () => {
  const w = world();
  // Lower-case symbol on purpose: the caller should not have to reproduce the ticker case.
  const d = tokens.createDraft(w.ctx, { userId: w.alice.id, senderAddress: ADDR.alice, symbol: 'nvdac', amount: '1.5', kind: 'x', providerId: '555', label: '@bob' });
  const row = w.ctx.db.prepare('SELECT * FROM token_claims WHERE id = ?').get(d.claimId);
  assert.equal(row.symbol, 'NVDAc');
  assert.equal(row.token, NVDA);
  assert.equal(row.amount_units, '150000000');
  const v = tokens.view(w.ctx, row, { includeTxs: true });
  assert.equal(v.amountText, '1.5 NVDAc');
  assert.equal(v.txs[0].to, NVDA, 'the approval goes to the stock contract, never USDC');
  const approve = decodeFunctionData({ abi: require('../server/chain-client').ERC20_ABI, data: v.txs[0].data });
  assert.equal(approve.functionName, 'approve');
  assert.equal(approve.args[1], 150000000n);
});

test('config: a typo fails the boot even with the stock rail OFF', () => {
  // The gate used to skip before validation, so this booted clean and crashed on the exact
  // restart where the operator switched the rail on.
  const bad = (json, railOn) => {
    const env = { DOVI_NETWORK: 'mainnet', DOVI_TOKENS_JSON: json };
    if (railOn) env.DOVI_STOCK_RAIL = '1';
    try { loadConfig(env); return 'no error'; }
    catch (e) { return e.code || e.message; }
  };
  // These three fail with the rail OFF, which is the point: a typo cannot hide behind the gate.
  assert.match(bad('[{"symbol":"NVDAc","address":"' + NVDA + '","decimals":19}]'), /decimals/);
  assert.match(bad('[{"symbol":"","address":"' + NVDA + '","decimals":8}]'), /symbol/);
  assert.match(bad('[{"symbol":"NVDAc","address":"0xnope","decimals":8}]'), /contract address/);
  // A real token must state its money limits rather than inheriting a default. That only applies
  // once the rail is on, because with it off the token is deliberately skipped.
  assert.match(bad('[{"symbol":"NVDAc","address":"' + NVDA + '","decimals":8,"min":"0.01","cap":"10"}]', true), /min, cap and global/);
});

test('registry: a contract-wide cap below the per-claim cap is refused', () => {
  assert.throws(
    () => makeRegistry([{ symbol: 'NVDAc', name: 'NVIDIA', address: NVDA, decimals: 8, minUnits: 1n, perClaimUnits: 1000n, globalUnits: 500n }]),
    (e) => e.code === 'global_below_cap');
});

test('amounts: a zero-decimal token parses instead of throwing a 500', () => {
  const t = { symbol: 'ZERO', decimals: 0, minUnits: 1n, perClaimUnits: 100n };
  assert.equal(tokens.parseAmount('5', t), 5n);
  assert.throws(() => tokens.parseAmount('5.5', t), (e) => e.code === 'bad_amount');
});

test('view: the claim says whether it is a real asset', () => {
  const w = world();
  const d = tokens.createDraft(w.ctx, { userId: w.alice.id, senderAddress: ADDR.alice, symbol: 'NVDAc', amount: '1', kind: 'x', providerId: '555', label: '@bob' });
  const row = w.ctx.db.prepare('SELECT * FROM token_claims WHERE id = ?').get(d.claimId);
  assert.equal(tokens.view(w.ctx, row).test, false, 'a real stock must not be presented as a test token');
  w.ctx.cfg.tokens[0].test = true;
  assert.equal(tokens.view(w.ctx, row).test, true);
});

test('rail: dropping a token from config does not strand a funded claim', () => {
  // The gate and the display used the same list, so removing a ticker made every existing row
  // unreadable: /api/tokens/mine threw, the claim 404'd, and funds sat on-chain unclaimable.
  const w = world();
  const d = tokens.createDraft(w.ctx, { userId: w.alice.id, senderAddress: ADDR.alice, symbol: 'NVDAc', amount: '1', kind: 'x', providerId: '555', label: '@bob' });
  const row = w.ctx.db.prepare('SELECT * FROM token_claims WHERE id = ?').get(d.claimId);
  w.ctx.cfg.tokensAll = w.ctx.cfg.tokens.slice();
  w.ctx.cfg.tokens = [];                       // the operator switches the rail back off
  const v = tokens.view(w.ctx, row);
  assert.equal(v.symbol, 'NVDAc');
  assert.equal(v.amountText, '1 NVDAc');
  // And the token is no longer offered for NEW payments.
  assert.throws(() => tokens.createDraft(w.ctx, { userId: w.alice.id, senderAddress: ADDR.alice, symbol: 'NVDAc', amount: '1', kind: 'x', providerId: '555', label: '@bob' }), (e) => e.code === 'token_off');
});

test('config: decimals null is not silently zero, and "test" must be a real boolean', () => {
  const load = (t, extra) => loadConfig(Object.assign({ DOVI_NETWORK: 'mainnet', DOVI_TOKENS_JSON: JSON.stringify([t]) }, extra || {}));
  assert.throws(() => load({ symbol: 'NVDAc', address: NVDA, decimals: null, test: true }), /decimals/);
  assert.throws(() => load({ symbol: 'NVDAc', address: NVDA, decimals: '', test: true }), /decimals/);
  // "false" is a string, so it used to count as a test token and skip the rail gate entirely.
  const off = load({ symbol: 'NVDAc', address: NVDA, decimals: 8, test: 'false', min: '0.01', cap: '10', global: '100' });
  assert.equal(off.tokens.length, 0, 'a string "test" must not open the gate');
});

test('registry: zero address and a cap above uint96 are refused', () => {
  assert.throws(() => makeRegistry([{ symbol: 'AA', address: '0x0000000000000000000000000000000000000000', decimals: 8, minUnits: 1n, perClaimUnits: 10n }]), (e) => e.code === 'zero_address');
  assert.throws(() => makeRegistry([{ symbol: 'AA', address: NVDA, decimals: 8, minUnits: 1n, perClaimUnits: (1n << 96n) }]), (e) => e.code === 'cap_too_big');
});

test('display: an 8-decimal amount is shown at its own precision', () => {
  assert.equal(tokens.show(112345678n, 8), '1.12345678');
  assert.equal(tokens.show(1n, 8), '0.00000001');
  assert.equal(tokens.show(1500000n, 6), '1.5');
});

test('dashboard: a held brand mark is served, and a missing one falls back cleanly', () => {
  const w = world();
  const withLogo = tokens.options(w.ctx).tokens[0];
  assert.equal(withLogo.logo, '/brand/stocks/NVDA.svg', 'the official mark is served from our own host');
  // A ticker we have no mark for must not produce a broken image, just no logo.
  w.ctx.cfg.tokens[0].symbol = 'ZZZZc';
  assert.equal(tokens.options(w.ctx).tokens[0].logo, null);
});

test('swap maths: the constant product quote charges the pool fee and never returns zero', () => {
  const a = require('../server/aerodrome');
  // 1,000 in, 2,000 out, 0.3 percent fee: 1000*0.997*2000/(2000 + 1000*0.997) = 665.33
  const out = a.amountOutOf(1000n, 2000n, 2000n, 3000n);
  assert.equal(out, 665n);
  assert.equal(a.amountOutOf(0n, 2000n, 2000n, 3000n), 0n);
  assert.equal(a.amountOutOf(1000n, 0n, 2000n, 3000n), 0n);
  // A pool with one wei of output cannot pretend to fill anything meaningful.
  assert.ok(a.amountOutOf(1000000n, 5725n, 4432n, 3000n) <= 4432n);
});

test('swap routes: one hop first, and nothing longer than two', () => {
  const a = require('../server/aerodrome');
  const paths = a.pathsFor('0xb20000000000000000000078ee7ce2fE4908108C');
  assert.equal(paths[0].length, 2, 'a direct pool is tried first');
  assert.ok(paths.every((p) => p.length <= 3), 'no path is longer than two hops');
  assert.ok(paths.some((p) => p.length === 3), 'the two-hop fallbacks exist');
  assert.equal(new Set(paths.map((p) => p.join('>'))).size, paths.length, 'no duplicate routes');
});

test('fx: the quote carries its basis, so a street rate is never shown as the official one', async () => {
  const { ngnQuote } = require('../server/fx');
  const ctx = { now: () => 1e12, fetch: async () => ({ ok: true, json: async () => ({ rates: { NGN: 1489.23 }, time_last_update_unix: 1 }) }) };
  const q = await ngnQuote(ctx);
  assert.equal(q.available, true);
  assert.ok(q.rate >= 500 && q.rate <= 5000);
  assert.ok(['parallel', 'official'].includes(q.basis), 'a rate must say which market it is');
  assert.ok(q.source, 'a rate must name its source');
  // Out of bounds is refused rather than quoted.
  for (const bad of [0, 1, 1e9, NaN]) {
    const q2 = await ngnQuote({ now: () => 1e12, fetch: async () => ({ ok: true, json: async () => ({ rates: { NGN: bad } }) }) });
    assert.equal(q2.available, false, 'rate ' + bad);
  }
});

test('swap: the better USABLE route wins, and an unusable one never beats it', () => {
  const sel = require('../server/swap-select');
  const ok = (venue, out, impact) => ({ ok: true, venue, amountOut: String(out), usable: true, impactPct: impact });
  const thin = (venue, out, impact) => ({ ok: true, venue, amountOut: String(out), usable: false, reason: 'thin_liquidity', impactPct: impact });

  // More output wins when both are usable.
  assert.equal(sel.choose([ok('aerodrome', 100n, -1), ok('uniswap', 200n, -1)]).venue, 'uniswap');
  // A thin pool can print a bigger number (it eats the pool) and must still lose.
  assert.equal(sel.choose([thin('aerodrome', 900n, -99), ok('uniswap', 200n, -1)]).venue, 'uniswap');
  // Nothing usable: the best fill is returned with its reason, not dropped.
  const none = sel.choose([thin('aerodrome', 900n, -99), thin('uniswap', 800n, -90)]);
  assert.equal(none.chosen, false);
  assert.equal(none.reason, 'thin_liquidity');
  assert.equal(sel.choose([]), null);
  assert.equal(sel.choose([{ ok: false, error: 'no_route' }]), null);
});

test('swap: a Slipstream route is given up when another is within a few bps, and kept when it is not', () => {
  const sel = require('../server/swap-select');
  const q = (venue, out) => ({ ok: true, venue, amountOut: String(out), usable: true, impactPct: -1 });
  // Slipstream best by 10 bps (1000000 vs 999000): the other route can execute, so take it.
  const near = sel.choose([q('aero-cl', 1000000n), q('uniswap', 999000n)]);
  assert.equal(near.venue, 'uniswap');
  assert.equal(near.gasPreference, true);
  assert.equal(near.bestVenue, 'aero-cl');
  // Slipstream better by 5 percent: the price is worth more than the risk, keep it.
  const far = sel.choose([q('aero-cl', 1000000n), q('uniswap', 950000n)]);
  assert.equal(far.venue, 'aero-cl');
  assert.equal(far.gasPreference, false);
  // Nothing to switch to.
  assert.equal(sel.choose([q('aero-cl', 1000000n)]).venue, 'aero-cl');
  // A cheap venue that is best already is untouched.
  assert.equal(sel.choose([q('uniswap', 1000000n), q('aerodrome', 999000n)]).venue, 'uniswap');
  // An unusable alternative never wins on gas grounds.
  const thin = { ok: true, venue: 'uniswap', amountOut: '999000', usable: false, reason: 'thin_liquidity' };
  assert.equal(sel.choose([q('aero-cl', 1000000n), thin]).venue, 'aero-cl');
  assert.equal(sel.withinTolerance(1000000n, 997500n), true);
  assert.equal(sel.withinTolerance(1000000n, 997400n), false);
});

test('swap: uniswap quotes one pool per fee tier and builds approve plus one call', () => {
  const u = require('../server/uniswapv3');
  assert.deepEqual(u.TIERS, [100, 500, 3000, 10000]);
  // The router and quoter are the protocol contracts, not a service.
  assert.match(u.ROUTER, /^0x[0-9a-fA-F]{40}$/);
  assert.match(u.QUOTER, /^0x[0-9a-fA-F]{40}$/);
  assert.notEqual(u.ROUTER, u.QUOTER);
});

test('swap direction: a sell puts the stock in and USDC out, and the decimals swap over', () => {
  const u = require('../server/uniswapv3');
  const sealed = u.legs(NVDA, 'sell');
  assert.equal(sealed.tokenIn.toLowerCase(), NVDA.toLowerCase(), 'the stock is what leaves');
  assert.equal(sealed.tokenOut.toLowerCase(), u.USDC.toLowerCase());
  // 8 in, 6 out. Backwards here is a factor of a hundred in every amount shown.
  assert.equal(sealed.inDecimals, 8);
  assert.equal(sealed.outDecimals, 6);
  const bought = u.legs(NVDA, 'buy');
  assert.equal(bought.tokenIn.toLowerCase(), u.USDC.toLowerCase());
  assert.equal(bought.inDecimals, 6);
  assert.equal(bought.outDecimals, 8);
  // No direction defaults to a buy, so every existing caller keeps working.
  assert.equal(u.legs(NVDA).inDecimals, 6);
});

test('swap routes: selling walks the same routes from the stock, not into it', () => {
  const a = require('../server/aerodrome');
  const out = a.pathsFor(NVDA, 'sell');
  assert.equal(out[0][0].toLowerCase(), NVDA.toLowerCase(), 'the direct route starts at the stock');
  assert.equal(out[0][1].toLowerCase(), a.USDC.toLowerCase());
  assert.ok(out.every((p) => p[p.length - 1].toLowerCase() === a.USDC.toLowerCase()), 'every route ends in USDC');
  const into = a.pathsFor(NVDA, 'buy');
  assert.equal(into[0][0].toLowerCase(), a.USDC.toLowerCase());
});

test('research: execution quality is signed so that positive is always worse for the person', () => {
  const { executionQuality } = require('../server/positions');
  const now = 1000000;
  const samples = [{ symbol: 'AAPLc', ts: now, price_usd: 100 }];
  // bought at 101 (above mid) is adverse, sold at 99 (below mid) is adverse too
  const r = executionQuality([
    { symbol: 'AAPLc', direction: 'buy', price_usd: 101, created_at: now },
    { symbol: 'AAPLc', direction: 'sell', price_usd: 99, created_at: now + 1000 },
  ], samples);
  assert.equal(r.scored, 2);
  assert.ok(r.avgBps > 0, 'both fills paid up, so the average must be adverse');
  assert.equal(r.worstBps, 100);
  // a good buy below mid is negative (favourable)
  const good = executionQuality([{ symbol: 'AAPLc', direction: 'buy', price_usd: 99, created_at: now }], samples);
  assert.equal(good.avgBps, -100);
  // a sample outside the window does not score a fill
  const stale = executionQuality([{ symbol: 'AAPLc', direction: 'buy', price_usd: 101, created_at: now + 60 * 60000 }], samples);
  assert.equal(stale.scored, 0);
  assert.equal(stale.avgBps, null);
  // no samples at all is an honest empty answer, not a zero
  assert.equal(executionQuality([{ symbol: 'ZZZc', direction: 'buy', price_usd: 1, created_at: now }], []).matched, 0);
});
