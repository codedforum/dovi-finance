'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const { setAddress } = require('../server/identity');
const { makeChainClient } = require('../server/chain-client');
const naira = require('../server/naira');
const payouts = require('../server/payouts');
const withdraw = require('../server/withdraw');
const send = require('../server/send');
const ledger = require('../server/ledger');

const EXEC = '0x00000000000000000000000000000000000e0ec1';
const EXT = '0x4444444444444444444444444444444444444444';
const BANK = { bankCode: '058', accountNumber: '0123456789', accountName: 'Ada Obi' };

function mockRpcNode(head, blocks, logs) {
  const blockCalls = [];
  return {
    blockCalls,
    async getBlockNumber() { return head; },
    async getLogs({ fromBlock, toBlock }) {
      return logs
        .filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock)
        .map((l) => ({ blockNumber: l.blockNumber, transactionHash: l.txHash, args: { value: BigInt(l.value) } }));
    },
    async getBlock({ blockNumber }) {
      blockCalls.push(blockNumber);
      const ts = blocks.get(blockNumber);
      if (ts == null) throw new Error('missing block');
      return { timestamp: BigInt(ts) };
    },
  };
}

function setupCtx(env = {}) {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1', ...env };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.executor = {
    async address() { return EXEC; },
    async sendUsdc() { return { txHash: '0x' + '99'.repeat(32) }; },
  };
  const u = user(ctx, 'x:8200', [['x', '8200', '@secuser']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u };
}

test('sec-transfer: findTransfer rejects stale transfers, skips consumed hashes, and fetches block timestamps only for candidate hits', async () => {
  const cfg = { base: { chainId: 84532, usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' }, claim: { contract: '0x1111111111111111111111111111111111111111' } };
  const orderMs = Date.UTC(2026, 9, 20, 12, 0, 0);
  const orderSec = Math.floor(orderMs / 1000);

  const blocks = new Map([
    [100n, orderSec - 120], // stale
    [105n, orderSec + 5],   // fresh unused
    [108n, orderSec + 10],  // fresh already consumed
    [109n, orderSec + 15],  // non-matching amount
  ]);
  const logs = [
    { blockNumber: 100n, txHash: '0x' + 'a1'.repeat(32), value: '5000000' },
    { blockNumber: 105n, txHash: '0x' + 'b2'.repeat(32), value: '5000000' },
    { blockNumber: 108n, txHash: '0x' + 'c3'.repeat(32), value: '5000000' },
    { blockNumber: 109n, txHash: '0x' + 'd4'.repeat(32), value: '9999999' },
  ];

  // 1. Only stale transfer present before orderMs -> returns null
  const staleOnlyNode = mockRpcNode(110n, blocks, [logs[0], logs[3]]);
  const staleClient = makeChainClient(cfg, staleOnlyNode);
  const miss = await staleClient.findTransfer({ from: ADDR.alice, to: EXEC, value: 5000000n, notBeforeMs: orderMs });
  assert.equal(miss, null);
  assert.deepEqual(staleOnlyNode.blockCalls, [100n], 'block timestamp fetched only for candidate amount match');

  // 2. Consumed newest match is skipped, falling back to newest acceptable unused match
  const fullNode = mockRpcNode(110n, blocks, logs);
  const client = makeChainClient(cfg, fullNode);
  const consumed = new Set(['0x' + 'c3'.repeat(32)]);
  const hit = await client.findTransfer({
    from: ADDR.alice,
    to: EXEC,
    value: 5000000n,
    notBeforeMs: orderMs,
    isUsed: (h) => consumed.has(h.toLowerCase()),
  });
  assert.deepEqual(hit, { txHash: '0x' + 'b2'.repeat(32) });
  assert.deepEqual(fullNode.blockCalls, [105n], 'consumed hit skipped before fetching block time');
});

test('sec-transfer: stale same-amount transfer before order creation is not accepted by naira, payouts, or withdraw', async () => {
  const { ctx, u } = setupCtx();
  const staleSec = Math.floor((ctx.now() - 60_000) / 1000);
  const staleHash = '0x' + 'aa'.repeat(32);

  // Order created at ctx.now(), only stale transfer exists from 60s earlier
  const node = mockRpcNode(200n, new Map([[190n, staleSec]]), [
    { blockNumber: 190n, txHash: staleHash, value: '5000000' },
  ]);
  const realClient = makeChainClient(ctx.cfg, node);
  ctx.chain.findTransfer = (args) => realClient.findTransfer(args);

  const sell = await naira.sellPrepare(ctx, { userId: u.id, amountMicro: '5000000', bank: BANK });
  await assert.rejects(naira.sellConfirm(ctx, { userId: u.id, id: sell.orderId }), { code: 'not_confirmed' });

  const w = await withdraw.prepare(ctx, { userId: u.id, to: EXT, amountMicro: '5000000' });
  await assert.rejects(withdraw.confirm(ctx, { userId: u.id, id: w.withdrawalId }), { code: 'not_confirmed' });

  const run = await payouts.createRun(ctx, { userId: u.id, items: [{ ...BANK, amountNgn: '50000' }] });
  const runNode = mockRpcNode(200n, new Map([[190n, staleSec]]), [
    { blockNumber: 190n, txHash: staleHash, value: run.run.totalUsdcMicro },
  ]);
  const runClient = makeChainClient(ctx.cfg, runNode);
  ctx.chain.findTransfer = (args) => runClient.findTransfer(args);
  await assert.rejects(payouts.confirmRun(ctx, { userId: u.id, runId: run.run.id }), { code: 'not_confirmed' });
});

test('sec-transfer: one txHash cannot confirm two different orders or cross between rails', async () => {
  const { ctx, u } = setupCtx();
  const tx1 = '0x' + 'ab'.repeat(32);
  const tx2 = '0x' + 'cd'.repeat(32);
  const orderSec = Math.floor(ctx.now() / 1000);

  // Two naira sell orders of the same amount: tx1 confirms first, second skips tx1 and rejects reuse
  const o1 = await naira.sellPrepare(ctx, { userId: u.id, amountMicro: '5000000', bank: BANK });
  const o2 = await naira.sellPrepare(ctx, { userId: u.id, amountMicro: '5000000', bank: BANK });

  ctx.chain.found = [{ txHash: tx1, timestamp: orderSec }];
  const c1 = await naira.sellConfirm(ctx, { userId: u.id, id: o1.orderId });
  assert.equal(c1.status, 'processing');
  assert.equal(c1.txHash, tx1);

  const rowConsumed = ctx.db.prepare('SELECT * FROM consumed_transfers WHERE tx_hash = ?').get(tx1);
  assert.equal(rowConsumed.kind, 'naira_sell');
  assert.equal(rowConsumed.ref, o1.orderId);

  // findTransfer skips tx1 because it is in consumed_transfers
  await assert.rejects(naira.sellConfirm(ctx, { userId: u.id, id: o2.orderId }), { code: 'not_confirmed' });

  // Passing tx1 explicitly to o2 or to a withdrawal or to a payout or to a direct send fails closed
  ctx.chain.transfers.set(tx1, { status: 'success', transfers: [{ token: ctx.cfg.base.usdc, from: ADDR.alice, to: EXEC, value: '5000000' }] });
  await assert.rejects(naira.sellConfirm(ctx, { userId: u.id, id: o2.orderId, txHash: tx1 }), { code: 'mismatch' });

  const w = await withdraw.prepare(ctx, { userId: u.id, to: EXEC, amountMicro: '5000000' });
  await assert.rejects(withdraw.confirm(ctx, { userId: u.id, id: w.withdrawalId, txHash: tx1 }), { code: 'mismatch' });

  const run = await payouts.createRun(ctx, { userId: u.id, items: [{ ...BANK, amountNgn: '50000' }] });
  ctx.chain.transfers.set(tx1, { status: 'success', transfers: [{ token: ctx.cfg.base.usdc, from: ADDR.alice, to: EXEC, value: run.run.totalUsdcMicro }] });
  await assert.rejects(payouts.confirmRun(ctx, { userId: u.id, runId: run.run.id, txHash: tx1 }), { code: 'mismatch' });

  await assert.rejects(
    send.confirmDirect(ctx, { userId: u.id, txHash: tx1, to: EXEC, amountMicro: 5000000n }),
    { code: 'mismatch' }
  );

  // Repeated direct send without txHash skips consumed tx2 and cannot confirm a second send with tx2
  const bob = user(ctx, 'x:8201', [['x', '8201', '@bob']]);
  setAddress(ctx.db, bob.id, 'base', ADDR.bob, ctx.now());
  ctx.chain.found = [{ txHash: tx2, timestamp: orderSec }];
  const s1 = await send.confirmDirect(ctx, { userId: u.id, from: ADDR.alice, to: ADDR.bob, amountMicro: 2000000n });
  assert.equal(s1.txHash, tx2);
  await assert.rejects(
    send.confirmDirect(ctx, { userId: u.id, from: ADDR.alice, to: ADDR.bob, amountMicro: 2000000n }),
    { code: 'not_confirmed' }
  );
});

test('sec-ledger: 2^60 amounts round-trip without precision loss and sums above 2^63-1 do not overflow', () => {
  const { ctx, u } = setupCtx();
  const big = 1n << 60n; // 1152921504606846976n (> 2^53)
  const exactStr = big.toString();

  const posted = ledger.post(ctx, {
    userId: u.id,
    kind: 'naira_buy',
    ref: 'big_1',
    postings: [
      { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: big },
      { code: 'external', currency: 'USD', side: 'credit', amount: exactStr },
    ],
  });
  assert.equal(posted.lines[0].amount, exactStr);

  assert.equal(ledger.balanceOf(ctx, u.id, 'wallet_usdc', 'USD'), exactStr);
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });

  const sheet = ledger.balanceSheet(ctx, u.id);
  assert.equal(sheet.balanced, true);
  assert.equal(sheet.totals.find((t) => t.currency === 'USD').assets, exactStr);

  // Post 9 more times so total is 10 * 2^60 (> 2^63 - 1) and verify exact sum in BigInt
  for (let i = 0; i < 9; i++) {
    ledger.bookInvoicePaid(ctx, { userId: u.id, ref: 'big_inv_' + i, amountMicro: big });
  }
  const expectedTotal = (big * 10n).toString();
  assert.equal(ledger.balanceOf(ctx, u.id, 'wallet_usdc', 'USD'), expectedTotal);
  assert.equal(ledger.profitAndLoss(ctx, u.id).net.find((n) => n.currency === 'USD').revenue, (big * 9n).toString());
  assert.equal(ledger.balanceSheet(ctx, u.id).balanced, true);

  // Safe integer amounts still return Numbers as callers expect
  const uSmall = user(ctx, 'x:8202', [['x', '8202', '@small']]);
  ledger.bookInvoicePaid(ctx, { userId: uSmall.id, ref: 'small_1', amountMicro: 500000 });
  assert.equal(typeof ledger.balanceOf(ctx, uSmall.id, 'wallet_usdc', 'USD'), 'number');
  assert.equal(ledger.balanceOf(ctx, uSmall.id, 'wallet_usdc', 'USD'), 500000);
});

test('sec-ledger: bad amounts fail closed and post nothing', () => {
  const { ctx, u } = setupCtx();
  const badValues = [NaN, undefined, null, '', '   ', '1.5', 'abc', '-10', -5, 0, 0n, Infinity, Number.MAX_SAFE_INTEGER + 1, {}];

  for (const bad of badValues) {
    assert.throws(
      () => ledger.post(ctx, {
        userId: u.id,
        postings: [
          { code: 'wallet_usdc', currency: 'USD', side: 'debit', amount: bad },
          { code: 'external', currency: 'USD', side: 'credit', amount: bad },
        ],
      }),
      { code: 'bad_amount' }
    );
    assert.throws(
      () => ledger.bookInvoicePaid(ctx, { userId: u.id, ref: 'bad', amountMicro: bad }),
      { code: 'bad_amount' }
    );
  }

  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_txns').get().n, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_postings').get().n, 0);
});
