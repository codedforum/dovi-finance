'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { makeCtx, user } = require('./helpers');
const { syncEvents, earnings } = require('../server/indexer');
const { compute } = require('../server/stats');
const { loadConfig } = require('../server/config');
const { makeRegistry, applyNetwork } = require('../server/chains');
const rows = require('../server/chains.json');
const { createApp } = require('../server/app');
const { judges } = require('../server/legal');

function scopeOf(ctx) {
  return String(ctx.cfg.base.chainId) + ':' + String(ctx.cfg.claim.contract).trim().toLowerCase();
}

function put(ctx, k, v) {
  ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, 1) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').run(k, String(v));
}

function event(ctx, tx, kind, claimId, amount, scope, fee) {
  ctx.db.prepare('INSERT INTO chain_events (tx_hash, log_index, kind, claim_id, amount_micro, fee_micro, block_time, scope) VALUES (?, 0, ?, ?, ?, ?, NULL, ?)').run(tx, kind, claimId, amount, fee == null ? null : fee, scope);
}

test('legacy unscoped rows and a cursor above the chain head are ignored', async () => {
  const ctx = makeCtx();
  const scope = scopeOf(ctx);
  const cols = ctx.db.prepare('PRAGMA table_info(chain_events)').all().map((c) => c.name);
  assert.ok(cols.includes('scope'));
  assert.ok(ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_chain_events_scope_kind'").get());
  event(ctx, '0x' + 'ab'.repeat(32), 'created', '0x' + '11'.repeat(32), '9000000', null, '100');
  event(ctx, '0x' + 'ac'.repeat(32), 'claimed', '0x' + '11'.repeat(32), '9000000', null, '100');
  assert.equal(ctx.db.prepare('SELECT scope FROM chain_events WHERE tx_hash = ?').get('0x' + 'ab'.repeat(32)).scope, null);
  put(ctx, 'idx:block', '65094060');
  put(ctx, 'idx:step', '50');
  const before = compute(ctx);
  assert.equal(before.payments.sent, 0);
  assert.equal(before.payments.claimed, 0);
  assert.equal(before.payments.returned, 0);
  assert.equal(before.payments.totalMicro, '0');
  assert.equal(before.payments.waiting, 0);
  assert.equal(before.handlesPaid, 0);
  assert.equal(before.since, null);
  assert.equal(before.indexedToBlock, null);
  assert.equal(before.syncing, true);
  assert.equal(earnings(ctx).claimsCreated, 0);
  assert.equal(earnings(ctx).claimsCompleted, 0);

  put(ctx, 'idx:block:' + scope, '70000000');
  const seen = [];
  ctx.chain.blockNumber = async () => 1000n;
  ctx.chain.getEvents = async (from, to) => {
    seen.push([Number(from), Number(to)]);
    if (Number(from) === 100) return [{ name: 'ClaimCreated', args: { id: '0x' + '22'.repeat(32), amount: 2500000n, fee: 10n }, txHash: '0x' + 'cd'.repeat(32), logIndex: 0 }];
    return [];
  };
  const r = await syncEvents(ctx, { startBlock: 100 });
  assert.equal(seen.length > 0, true);
  assert.equal(seen[0][0], 100);
  assert.ok(seen.every((span) => span[0] < 100000));
  assert.equal(r.inserted, 1);
  const row = ctx.db.prepare('SELECT scope, kind, amount_micro FROM chain_events WHERE tx_hash = ?').get('0x' + 'cd'.repeat(32));
  assert.equal(row.scope, scope);
  assert.equal(row.kind, 'created');
  assert.equal(row.amount_micro, '2500000');
  assert.equal(ctx.db.prepare("SELECT v FROM kv WHERE k = 'idx:block'").get().v, '65094060');
  assert.equal(ctx.db.prepare("SELECT v FROM kv WHERE k = 'idx:step'").get().v, '50');
  assert.equal(ctx.db.prepare('SELECT scope FROM chain_events WHERE tx_hash = ?').get('0x' + 'ab'.repeat(32)).scope, null);
  const after = compute(ctx);
  assert.equal(after.payments.sent, 1);
  assert.equal(after.payments.totalMicro, '2500000');
  assert.equal(after.payments.claimed, 0);
  assert.equal(earnings(ctx).claimsCreated, 1);
  const cursor = Number(ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:block:' + scope).v);
  assert.ok(cursor >= 100 && cursor <= 995);
  assert.equal(Number(ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:head:' + scope).v), 995);
});

test('a scoped cursor above the head restarts once and does not scan when the start block is still ahead', async () => {
  const ctx = makeCtx({ env: { DOVI_CLAIM_CONTRACT: '0x4444444444444444444444444444444444444444' } });
  const scope = scopeOf(ctx);
  put(ctx, 'idx:block:' + scope, '70000000');
  put(ctx, 'idx:block', '65094060');
  ctx.chain.blockNumber = async () => 1000n;
  let scans = 0;
  ctx.chain.getEvents = async () => { scans++; return []; };
  const logs = [];
  const orig = console.error;
  console.error = (...a) => { logs.push(a.map(String).join(' ')); };
  try {
    await syncEvents(ctx, { startBlock: 5000 });
    await syncEvents(ctx, { startBlock: 5000 });
  } finally { console.error = orig; }
  assert.equal(scans, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /above head/);
  assert.equal(ctx.db.prepare("SELECT v FROM kv WHERE k = 'idx:block'").get().v, '65094060');
  assert.equal(ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:block:' + scope).v, '70000000');
});

test('scoped events are counted and claims without a scoped created event are not', () => {
  const ctx = makeCtx();
  const scope = scopeOf(ctx);
  const alice = user(ctx, 'email:alice@mail.com');
  const ins = (id, status, amt, label, funded, claimedAt) => ctx.db.prepare("INSERT INTO claims (id, sender_user_id, sender_address, recipient_kind, recipient_provider_id, recipient_label, recipient_hash, amount_micro, fee_micro, expiry, status, funded_at, claimed_at, created_at, updated_at) VALUES (?, ?, '0x0000000000000000000000000000000000000001', 'x', ?, ?, ?, ?, '100000', 9999999999, ?, ?, ?, 1, 1)").run(id, alice.id, label, label, '0x' + '00'.repeat(32), amt, status, funded, claimedAt);
  const idA = '0x' + 'aa'.repeat(32);
  const idB = '0x' + 'bb'.repeat(32);
  const idC = '0x' + 'cc'.repeat(32);
  const idD = '0x' + 'dd'.repeat(32);
  ins(idA, 'claimed', '5000000', '@scoped', 1000, 61000);
  ins(idB, 'returned', '1000000', '@back', 1000, null);
  ins(idC, 'claimed', '9000000', '@legacy', 1000, 121000);
  ins(idD, 'funded', '2000000', '@wait', 2000, null);
  event(ctx, '0x' + 'a1'.repeat(32), 'created', idA.toUpperCase(), '5000000', scope, '1000');
  event(ctx, '0x' + 'a2'.repeat(32), 'claimed', idA, '5000000', scope, '1000');
  event(ctx, '0x' + 'b1'.repeat(32), 'created', idB, '1000000', scope, null);
  event(ctx, '0x' + 'b2'.repeat(32), 'reclaimed', idB, '1000000', scope, null);
  event(ctx, '0x' + 'd1'.repeat(32), 'created', idD, '2000000', scope, null);
  event(ctx, '0x' + 'c1'.repeat(32), 'created', idC, '9000000', null, '999');
  event(ctx, '0x' + 'c2'.repeat(32), 'claimed', idC, '9000000', null, '999');
  const blind = compute(ctx);
  assert.equal(blind.syncing, true);
  assert.equal(blind.payments.sent, 3);
  assert.equal(blind.payments.totalMicro, '8000000');
  assert.equal(blind.payments.claimed, 1);
  assert.equal(blind.payments.returned, 1);
  assert.equal(blind.payments.waiting, 1);
  assert.equal(blind.handlesPaid, 1);
  assert.equal(blind.avgClaimSeconds, 60);
  assert.equal(blind.since, 1000);
  assert.equal(blind.claimRatePct, null);
  const earned = earnings(ctx);
  assert.equal(earned.claimsCreated, 3);
  assert.equal(earned.claimsCompleted, 1);
  assert.equal(earned.feesEarnedMicro, '1000');
  assert.equal(earned.claimsReturned, 1);
  put(ctx, 'idx:block:' + scope, '100');
  put(ctx, 'idx:head:' + scope, '1100');
  assert.equal(compute(ctx).syncing, false);
  assert.equal(compute(ctx).indexedToBlock, 100);
  put(ctx, 'idx:head:' + scope, '1101');
  const lag = compute(ctx);
  assert.equal(lag.syncing, false, 'a lagging indexer serves the last good snapshot');
  assert.equal(lag.stale, true);
  assert.equal(lag.indexedToBlock, 100);
  assert.equal(lag.payments.sent, 3);
  put(ctx, 'idx:head:' + scope, '5000');
  assert.equal(compute(ctx).stale, true);
  ctx.db.prepare('DELETE FROM kv WHERE k = ?').run('stats:last_good:' + scope);
  assert.equal(compute(ctx).syncing, true, 'with no snapshot a lagging indexer still says syncing');
  ctx.db.prepare('DELETE FROM kv WHERE k = ?').run('idx:head:' + scope);
  assert.equal(compute(ctx).syncing, false);
  assert.equal(compute(ctx).indexedToBlock, 100);
});

test('indexer skips a missing contract and a bad chain head, and clamps the call budget', async () => {
  const bare = makeCtx({ env: { DOVI_CLAIM_CONTRACT: '' } });
  let calls = 0;
  bare.chain.blockNumber = async () => { calls++; return 10n; };
  const skipped = await syncEvents(bare, { startBlock: 1 });
  assert.equal(calls, 0);
  assert.equal(skipped.inserted, 0);
  assert.equal(compute(bare).contract, null);
  assert.equal(compute(bare).payments.sent, 0);
  assert.equal(compute(bare).syncing, true);
  assert.equal(earnings(bare).source.endsWith('none'), true);

  const bad = makeCtx();
  bad.chain.blockNumber = async () => 'not-a-block';
  bad.chain.getEvents = async () => { throw new Error('should not scan'); };
  const closed = await syncEvents(bad, { startBlock: 0 });
  assert.equal(closed.head, 0);
  assert.equal(closed.inserted, 0);

  async function scans(env) {
    const ctx = makeCtx();
    ctx.env = env;
    ctx.chain.blockNumber = async () => 140005n;
    let n = 0;
    ctx.chain.getEvents = async () => { n++; return []; };
    await syncEvents(ctx, { startBlock: 0 });
    return n;
  }
  assert.equal(await scans(undefined), 20);
  assert.equal(await scans({ DOVI_INDEX_MAX_CALLS: 'nope' }), 20);
  assert.equal(await scans({ DOVI_INDEX_MAX_CALLS: '' }), 20);
  assert.equal(await scans({ DOVI_INDEX_MAX_CALLS: '0' }), 1);
  assert.equal(await scans({ DOVI_INDEX_MAX_CALLS: '999' }), 60);
  assert.equal(await scans({ DOVI_INDEX_MAX_CALLS: '3' }), 3);
});

test('explorerAddress follows the registry for mainnet and sepolia', () => {
  const main = compute(makeCtx());
  assert.equal(main.explorerAddress, 'https://basescan.org/address/');
  assert.match(main.contract, /^0x[0-9a-f]{40}$/);
  const mainHtml = judges(makeCtx());
  assert.match(mainHtml, /https:\/\/basescan\.org\/address\//);
  assert.equal(mainHtml.includes('https://sepolia.basescan.org/address/'), false);

  const sep = makeCtx({ env: { DOVI_NETWORK: 'sepolia' } });
  sep.registry = makeRegistry(applyNetwork(rows, sep.cfg), { allowTestnet: true });
  const s = compute(sep);
  assert.equal(s.explorerAddress, 'https://sepolia.basescan.org/address/');
  assert.equal(s.testnet, true);
  const sepHtml = judges(sep);
  assert.match(sepHtml, /https:\/\/sepolia\.basescan\.org\/address\//);
  assert.equal(sepHtml.includes('https://basescan.org/address/'), false);

  const blank = makeCtx();
  blank.registry = { getChain: () => ({ explorerTx: 'https://example.invalid/tx' }) };
  assert.equal(compute(blank).explorerAddress, '');
});

test('claims.beta follows the global cap and the override, including /api/status', async () => {
  assert.equal(loadConfig({}).claim.beta, true);
  assert.equal(loadConfig({ DOVI_CAP_GLOBAL_MICRO: '10000000000' }).claim.beta, true);
  assert.equal(loadConfig({ DOVI_CAP_GLOBAL_MICRO: '10000000001' }).claim.beta, false);
  assert.equal(loadConfig({ DOVI_NETWORK: 'sepolia', DOVI_CAP_GLOBAL_MICRO: '999999999999' }).claim.beta, true);
  assert.equal(loadConfig({ DOVI_CLAIMS_BETA: '1', DOVI_CAP_GLOBAL_MICRO: '999999999999' }).claim.beta, true);
  assert.equal(loadConfig({ DOVI_CLAIMS_BETA: '0' }).claim.beta, false);
  assert.equal(loadConfig({ DOVI_CLAIMS_BETA: '0', DOVI_NETWORK: 'sepolia' }).claim.beta, false);
  assert.equal(loadConfig({ DOVI_CLAIMS_BETA: '2', DOVI_CAP_GLOBAL_MICRO: '10000000001' }).claim.beta, false);

  async function statusBeta(env) {
    const ctx = makeCtx({ env });
    ctx.env = env;
    const { handler } = createApp(ctx);
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const body = await (await fetch('http://127.0.0.1:' + server.address().port + '/api/status')).json();
      return body.claims.beta;
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
  assert.equal(await statusBeta({}), true);
  assert.equal(await statusBeta({ DOVI_CLAIMS_BETA: '0' }), false);
  assert.equal(await statusBeta({ DOVI_CAP_GLOBAL_MICRO: '10000000001' }), false);
  assert.equal(await statusBeta({ DOVI_CAP_GLOBAL_MICRO: '10000000001', DOVI_CLAIMS_BETA: '1' }), true);
});

test('the live page has no hardcoded contract address and the homepage avoids zero or syncing hero optics', () => {
  const live = fs.readFileSync(path.join(__dirname, '../public/js/live.js'), 'utf8');
  assert.equal(/0x[0-9a-fA-F]{40}/.test(live), false);
  assert.match(live, /d\.contract && d\.explorerAddress/);
  assert.match(live, /Counting Base mainnet payments from the escrow contract\. Numbers appear when indexing catches up\./);
  const home = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  // The hero stats cover both rails, so the slots are payments, stock trades and the indexed block.
  // The two counts are numbers, not words, so a visitor always sees a figure in a count slot; the
  // block height is a word because it is a label about the chain, not a tally.
  assert.match(home, /id="ht-sent">Live</);
  assert.match(home, /id="ht-stk">Base</);
  assert.match(home, /id="ht-blk">Base</);
  assert.match(home, /id="st-claimed">Live</);
  assert.match(home, /id="st-handles">Base</);
  assert.match(home, /id="st-stock">Live</);
  assert.match(home, /id="st-accts">Live</);
  assert.equal(home.includes('>Syncing<'), false);
  assert.equal(home.includes('64,054,685'), false);
  // The hero's script left the page for its own module when the inline block went away, so the
  // optics are checked across both.
  const heroJs = fs.readFileSync(path.join(__dirname, '../public/js/home-sections.js'), 'utf8');
  assert.match(heroJs, /d\.syncing===true/);
});
