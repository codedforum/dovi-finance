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
  assert.equal(r.head, 1000);
  assert.equal(ctx.db.prepare("SELECT v FROM kv WHERE k = 'idx:block'").get().v, '1000');
  assert.equal(ctx.db.prepare("SELECT v FROM kv WHERE k = 'idx:step'").get().v, '200');
  assert.ok(spans[0] > 200 && spans.slice(1).every((x) => x <= 200));
});

test('an unrelated RPC error still surfaces', async () => {
  const ctx = makeCtx();
  ctx.chain = { blockNumber: async () => 10n, getEvents: async () => { throw new Error('boom'); } };
  await assert.rejects(syncEvents(ctx, { startBlock: 0 }), /boom/);
});
