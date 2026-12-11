'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const { setAddress } = require('../server/identity');
const intents = require('../server/intents');

function fakeOneClick(over = {}) {
  const calls = [];
  return {
    calls,
    async quote(body) {
      calls.push(body);
      return { quote: { depositAddress: '0x' + 'ab'.repeat(20), depositMemo: '', amountIn: body.amount, amountOut: '990000', timeEstimate: 40, deadline: new Date(Date.now() + 1800000).toISOString() } };
    },
    async status() { return { status: 'SUCCESS', amountOut: '990000' }; },
    async submit() { return { ok: true }; },
    ...over,
  };
}

function world({ env = { DOVI_INTENTS: '1' }, oc } = {}) {
  const oneclick = oc === undefined ? fakeOneClick() : oc;
  const ctx = makeCtx({ ctx: { oneclick } });
  ctx.env = env;
  const alice = user(ctx, 'x:1', [['x', '1', '@alice']]);
  setAddress(ctx.db, alice.id, 'base', ADDR.alice, ctx.now());
  return { ctx, oneclick, alice };
}

test('intents: off by default, and the client is required', async () => {
  const { ctx } = world({ env: {} });
  assert.equal(intents.options(ctx).enabled, false);
  await assert.rejects(intents.quoteDeposit(ctx, { userId: 'u', chain: 'solana', amountMicro: 1000000n }), { code: 'disabled' });
  const { ctx: c2 } = world({ oc: null });
  await assert.rejects(intents.quoteDeposit(c2, { userId: 'u', chain: 'solana', amountMicro: 1000000n }), { code: 'unavailable' });
});

test('intents: a deposit quote stores one row and returns the one-time address', async () => {
  const { ctx, oneclick, alice } = world();
  const q = await intents.quoteDeposit(ctx, { userId: alice.id, chain: 'solana', amountMicro: 5000000n });
  assert.equal(q.status, 'quoted');
  assert.match(q.depositAddress, /^0xab/);
  assert.equal(q.expectedOut, '990000');
  const body = oneclick.calls[0];
  assert.equal(body.originAsset, intents.assetFor(ctx, 'solana'));
  assert.equal(body.destinationAsset, intents.assetFor(ctx, 'base'));
  assert.equal(body.recipient, ADDR.alice);
  assert.equal(body.refundTo, ADDR.alice);
  assert.equal(intents.list(ctx, alice.id).length, 1);
  assert.equal(ctx.events.filter((e) => e.type === 'intent_updated').length, 0);
});

test('intents: withdrawals validate the destination per chain', async () => {
  const { ctx, alice } = world();
  await assert.rejects(intents.quoteWithdraw(ctx, { userId: alice.id, chain: 'solana', to: '0xnot-solana', amountMicro: 1000000n }), { code: 'bad_address' });
  const q = await intents.quoteWithdraw(ctx, { userId: alice.id, chain: 'solana', to: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', amountMicro: 1000000n });
  assert.equal(q.direction, 'withdraw');
  assert.equal(q.recipient, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
});

test('intents: the worker settles once and records one event', async () => {
  const { ctx, alice } = world();
  const q = await intents.quoteDeposit(ctx, { userId: alice.id, chain: 'solana', amountMicro: 5000000n });
  ctx.clock.t += 5000;
  assert.equal(await intents.tick(ctx), 1);
  assert.equal(intents.get(ctx, { userId: alice.id, id: q.id }).status, 'success');
  ctx.clock.t += 5000;
  assert.equal(await intents.tick(ctx), 0);
  const events = ctx.db.prepare('SELECT * FROM intents_events WHERE quote_id = ?').all(q.id);
  assert.equal(events.filter((e) => e.status === 'success').length, 1);
  const noted = ctx.events.filter((e) => e.type === 'intent_updated');
  assert.equal(noted.length, 1);
  assert.match(noted[0].title, /arrived/);
});

test('intents: a refunded quote is marked, not settled', async () => {
  const { ctx, alice } = world({ oc: fakeOneClick({ status: async () => ({ status: 'REFUNDED' }) }) });
  const q = await intents.quoteDeposit(ctx, { userId: alice.id, chain: 'solana', amountMicro: 5000000n });
  ctx.clock.t += 5000;
  await intents.tick(ctx);
  assert.equal(intents.get(ctx, { userId: alice.id, id: q.id }).status, 'refunded');
  assert.equal(ctx.events.filter((e) => e.type === 'intent_updated').length, 1);
});

test('intents: a quote belongs to one user', async () => {
  const { ctx, alice } = world();
  const bob = user(ctx, 'x:2', [['x', '2', '@bob']]);
  const q = await intents.quoteDeposit(ctx, { userId: alice.id, chain: 'solana', amountMicro: 5000000n });
  assert.throws(() => intents.get(ctx, { userId: bob.id, id: q.id }), { code: 'not_found' });
});
