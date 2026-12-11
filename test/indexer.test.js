'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx } = require('./helpers');
const { syncEvents } = require('../server/indexer');

test('the indexer shrinks its window to the RPC log range limit and still reaches the head', async () => {
  const ctx = makeCtx();
  const spans = [];
  ctx.chain = {
    blockNumber: async () => 1000n,
    getEvents: async (from, to) => {
      spans.push(Number(to - from) + 1);
      if (to - from + 1n > 200n) throw new Error('eth_getLogs is limited to a 200 range');
      return [];
    },
  };
  const r = await syncEvents(ctx, { startBlock: 0 });
  const scope = ctx.cfg.base.chainId + ':' + String(ctx.cfg.claim.contract).toLowerCase();
  assert.equal(r.head, 995);
  assert.equal(ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:block:' + scope).v, '995');
  assert.equal(ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:step:' + scope).v, '200');
  assert.ok(spans[0] > 200 && spans.slice(1).every((x) => x <= 200));
});

test('a node that is behind the head waits for the next tick instead of throwing, and keeps what it indexed', async () => {
  const ctx = makeCtx();
  let calls = 0;
  ctx.chain = {
    blockNumber: async () => 1000n,
    getEvents: async (from) => {
      calls++;
      if (from > 400n) { const e = new Error('Invalid parameters were provided to the RPC method.'); e.details = 'block range extends beyond current head block: requested 995, head 990'; throw e; }
      return [];
    },
  };
  ctx.cfg.claim = ctx.cfg.claim || {};
  const scope = ctx.cfg.base.chainId + ':' + String(ctx.cfg.claim.contract).toLowerCase();
  ctx.db.prepare("INSERT INTO kv (k, v, updated_at) VALUES (?, '200', 0)").run('idx:step:' + scope);
  await syncEvents(ctx, { startBlock: 0 });
  assert.ok(calls >= 3);
  assert.equal(ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:block:' + scope).v, '599');
});

test('an unrelated RPC error still surfaces', async () => {
  const ctx = makeCtx();
  ctx.chain = { blockNumber: async () => 10n, getEvents: async () => { throw new Error('boom'); } };
  await assert.rejects(syncEvents(ctx, { startBlock: 0 }), /boom/);
});

test('a claim paid on chain before the browser reports it is completed by the indexer, and a draft that is on chain is funded', async () => {
  const claims = require('../server/claims');
  const { ADDR, user } = require('./helpers');
  const ctx = makeCtx();
  const alice = user(ctx, 'email:alice@mail.com', [['email', 'alice@mail.com', 'alice@mail.com']]);
  const bob = user(ctx, 'x:555', [['x', '555', '@bob']]);
  let n = 100; ctx.chain.blockNumber = async () => (n += 20);
  const d = claims.createDraft(ctx, { userId: alice.id, senderAddress: ADDR.alice, kind: 'x', providerId: '555', label: '@bob', amountMicro: 5000000n });
  const row = ctx.db.prepare('SELECT * FROM claims WHERE id = ?').get(d.claimId);
  ctx.chain.onchainCreate(d.claimId, { sender: ADDR.alice, amount: row.amount_micro, fee: row.fee_micro, expiry: row.expiry, recipientHash: row.recipient_hash });
  ctx.chain.events = [{ name: 'ClaimCreated', args: { id: d.claimId, amount: BigInt(row.amount_micro), fee: BigInt(row.fee_micro) }, txHash: '0xa1', logIndex: 0 }];
  await syncEvents(ctx, { startBlock: 0 });
  assert.equal(ctx.db.prepare('SELECT status FROM claims WHERE id = ?').get(d.claimId).status, 'funded');
  ctx.chain.onchainClaim(d.claimId);
  ctx.chain.events = [{ name: 'ClaimClaimed', args: { id: d.claimId, amount: BigInt(row.amount_micro), fee: BigInt(row.fee_micro) }, txHash: '0xa2', logIndex: 0 }];
  await syncEvents(ctx, { startBlock: 0 });
  const done = ctx.db.prepare('SELECT status, claimed_by_user_id FROM claims WHERE id = ?').get(d.claimId);
  assert.equal(done.status, 'claimed');
  assert.equal(done.claimed_by_user_id, bob.id);
});

test('rows indexed before the scope column existed are stamped once, so the counters see them', () => {
  const ctx = makeCtx();
  const scope = ctx.cfg.base.chainId + ':' + String(ctx.cfg.claim.contract).toLowerCase();
  const ins = ctx.db.prepare('INSERT INTO chain_events (tx_hash, log_index, kind, claim_id, amount_micro, fee_micro, block_time, scope) VALUES (?, 0, ?, ?, ?, ?, NULL, NULL)');
  ins.run('0xold1', 'created', 'c1', '1000000', '10000');
  ins.run('0xold2', 'claimed', 'c1', '1000000', '10000');
  const { earnings, backfillScope } = require('../server/indexer');
  assert.equal(earnings(ctx).claimsCreated, 0, 'a scoped reader skips a null scope');
  assert.equal(backfillScope(ctx), 2);
  assert.equal(backfillScope(ctx), 0, 'a second pass changes nothing');
  const e = earnings(ctx);
  assert.equal(e.claimsCreated, 1);
  assert.equal(e.claimsCompleted, 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM chain_events WHERE scope <> ?').get(scope).n, 0);
});

test('with no contract there is nothing to stamp and no scope is invented', () => {
  const ctx = makeCtx();
  ctx.cfg.claim.contract = null;
  assert.equal(require('../server/indexer').backfillScope(ctx), 0);
});
