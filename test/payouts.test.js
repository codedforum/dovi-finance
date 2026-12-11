'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const payouts = require('../server/payouts');
const ledger = require('../server/ledger');
const { setAddress } = require('../server/identity');

const EXEC = '0x00000000000000000000000000000000000e0ec1';
const DEPOSIT = '0x000000000000000000000000000000000000dep1'.replace('dep1', 'de01');

function fakeRail({ failOn = null, unknownOn = null } = {}) {
  const paid = [];
  return {
    id: 'nuvion',
    test: true,
    paid,
    async resolve({ account }) { return { accountName: 'Holder ' + account.slice(-4) }; },
    async disburse(args) {
      if (failOn && args.account === failOn) throw new Error('bank rejected');
      if (unknownOn && args.account === unknownOn) { const e = new Error('timeout'); e.unknown = true; throw e; }
      paid.push(args);
      return { reference: args.reference, status: 'queued' };
    },
    async getPayout(ref) { return { status: 'success', reference: ref }; },
  };
}

function world({ rail = fakeRail(), confirmed = true } = {}) {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.nuvion = rail;
  ctx.sent = [];
  ctx.executor = {
    async address() { return EXEC; },
    async sendUsdc(a) { ctx.sent.push(a); return { txHash: '0x' + String(ctx.sent.length).padStart(64, '0') }; },
  };
  ctx.chain.found = confirmed ? { txHash: '0x' + 'cd'.repeat(32) } : null;
  const u = user(ctx, 'x:9200', [['x', '9200', '@payroll']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u, rail };
}

const ITEMS = [
  { bankCode: '058', accountNumber: '0123456789', accountName: 'Ada Obi', amountNgn: '50000' },
  { bankCode: '011', accountNumber: '9876543210', accountName: 'Bola Ade', amountNgn: '30000' },
];

test('payout run: one USDC transfer is drafted and the naira shares add up', async () => {
  const { ctx, u } = world();
  const out = await payouts.createRun(ctx, { userId: u.id, title: 'November payroll', items: ITEMS });
  assert.equal(out.run.status, 'draft');
  assert.equal(out.run.itemCount, 2);
  assert.equal(out.run.totalNgnKobo, '8000000');
  assert.equal(out.items.length, 2);
  const sum = out.items.reduce((a, i) => a + BigInt(i.usdcMicro), 0n);
  assert.equal(sum.toString(), out.run.totalUsdcMicro, 'the item shares add up to the total exactly');
  assert.ok(out.tx && out.tx.data.startsWith('0x'));
  assert.match(out.preview.lines.find((l) => l.label === 'Total in naira').value, /80,000\.00/);
});

test('payout run: confirming a funded run pays each bank transfer and books the expense', async () => {
  const { ctx, u, rail } = world();
  const drafted = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  const done = await payouts.confirmRun(ctx, { userId: u.id, runId: drafted.run.id });
  assert.equal(done.run.status, 'paid');
  assert.equal(done.counts.paid, 2);
  assert.equal(rail.paid.length, 2);
  assert.equal(ctx.sent.length, 0, 'nothing is refunded when every item settles');
  assert.equal(ledger.balanceOf(ctx, u.id, 'expense_payouts', 'USD'), Number(done.run.totalUsdcMicro));
  assert.deepEqual(ledger.trialBalance(ctx, u.id), { balanced: true, drift: [] });
});

test('payout run: a rejected account gets its USDC back and the run ends partial', async () => {
  const { ctx, u, rail } = world({ rail: fakeRail({ failOn: '9876543210' }) });
  const drafted = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  const done = await payouts.confirmRun(ctx, { userId: u.id, runId: drafted.run.id });
  assert.equal(done.run.status, 'partial');
  assert.equal(done.counts.paid, 1);
  assert.equal(done.counts.refunded, 1);
  assert.equal(rail.paid.length, 1);
  assert.equal(ctx.sent.length, 1);
  const refunded = done.items.find((i) => i.status === 'refunded');
  assert.equal(BigInt(ctx.sent[0].amountMicro), BigInt(refunded.usdcMicro));
});

test('payout run: an unconfirmed transfer is refused, and a confirmed one cannot fund a second run', async () => {
  const { ctx, u } = world({ confirmed: false });
  const drafted = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  await assert.rejects(payouts.confirmRun(ctx, { userId: u.id, runId: drafted.run.id }), { code: 'not_confirmed' });
  ctx.chain.found = { txHash: '0x' + 'ef'.repeat(32) };
  const first = await payouts.confirmRun(ctx, { userId: u.id, runId: drafted.run.id });
  assert.equal(first.run.status, 'paid');
  const second = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  await assert.rejects(payouts.confirmRun(ctx, { userId: u.id, runId: second.run.id }), { code: 'mismatch' });
});

test('payout run: an idempotency key returns the first run instead of a duplicate', async () => {
  const { ctx, u } = world();
  const a = await payouts.createRun(ctx, { userId: u.id, items: ITEMS, idempotencyKey: 'payroll-nov' });
  const b = await payouts.createRun(ctx, { userId: u.id, items: ITEMS, idempotencyKey: 'payroll-nov' });
  assert.equal(a.run.id, b.run.id);
  assert.equal(payouts.list(ctx, u.id).length, 1);
});

test('payout run: items are validated, capped and belong to their owner', async () => {
  const { ctx, u } = world();
  const other = user(ctx, 'x:9201', [['x', '9201', '@stranger']]);
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: [] }), { code: 'no_items' });
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: [{ bankCode: '999', accountNumber: '0123456789', amountNgn: '100' }] }), { code: 'bad_bank' });
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: [{ bankCode: '058', accountNumber: '123', amountNgn: '100' }] }), { code: 'bad_account' });
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: [{ bankCode: '058', accountNumber: '0123456789', amountNgn: '0.5' }] }), { code: 'bad_amount' });
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: new Array(101).fill(ITEMS[0]) }), { code: 'too_many_items' });
  const made = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  await assert.rejects(async () => payouts.detail(ctx, { runId: made.run.id, userId: other.id }), { code: 'not_found' });
});

test('payout run: cancel works before funding only', async () => {
  const { ctx, u } = world();
  const made = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  const cancelled = await payouts.cancelRun(ctx, { userId: u.id, runId: made.run.id });
  assert.equal(cancelled.run.status, 'cancelled');
  await assert.rejects(payouts.cancelRun(ctx, { userId: u.id, runId: made.run.id }), { code: 'not_cancellable' });
});

test('payout run: a timeout leaves the item in flight and the poll settles it', async () => {
  const { ctx, u, rail } = world({ rail: fakeRail({ unknownOn: '0123456789' }) });
  const made = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  const confirmed = await payouts.confirmRun(ctx, { userId: u.id, runId: made.run.id });
  assert.equal(confirmed.items[0].status, 'disbursing');
  assert.equal(confirmed.counts.paid, 1);
  await payouts.tick(ctx);
  const settled = await payouts.detail(ctx, { runId: made.run.id, userId: u.id });
  assert.equal(settled.run.status, 'paid');
  assert.equal(rail.paid.length, 1);
  assert.equal(settled.counts.paid, 2);
});

test('payout run: KYC gate and item cap enforce policy cleanly when enabled', async () => {
  const { ctx, u } = world();
  ctx.env.DOVI_KYC_REQUIRED_PAYOUT = '1';
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: ITEMS }), { code: 'kyc_required' });
  ctx.db.prepare('UPDATE users SET kyc_tier = 1 WHERE id = ?').run(u.id);
  const ok = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  assert.equal(ok.run.status, 'draft');

  ctx.env.DOVI_PAYOUT_MAX_ITEM_KOBO = '4000000';
  await assert.rejects(payouts.createRun(ctx, { userId: u.id, items: ITEMS }), { code: 'above_item_cap' });
});

test('payout run: a missing rail refunds USDC instead of only marking the item refunded', async () => {
  const { ctx, u } = world();
  const drafted = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  ctx.nuvion = null;
  ctx.db.prepare("UPDATE payout_runs SET rail = 'missing' WHERE id = ?").run(drafted.run.id);
  const done = await payouts.confirmRun(ctx, { userId: u.id, runId: drafted.run.id });
  assert.equal(done.counts.refunded, 2);
  assert.equal(done.counts.paid || 0, 0);
  assert.equal(ctx.sent.length, 2, 'each item is sent back in USDC');
  const refunded = done.items.filter((i) => i.status === 'refunded');
  assert.equal(refunded.length, 2);
  const sent = ctx.sent.reduce((a, s) => a + BigInt(s.amountMicro), 0n);
  const expected = refunded.reduce((a, i) => a + BigInt(i.usdcMicro), 0n);
  assert.equal(sent, expected);
  assert.equal(done.run.status, 'partial');
});

test('a resolved name is recorded as verified, and an unverified one is visible on the row', async () => {
  const rail = fakeRail();
  // One account the bank knows, one it does not.
  rail.resolve = async ({ account }) => (account === '0123456789' ? { accountName: 'Ada Obi' } : { found: false });
  const { ctx, u } = world({ rail });
  const out = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  assert.equal(out.items[0].nameResolved, true);
  assert.equal(out.items[0].accountName, 'Ada Obi', 'the bank name wins over the typed one');
  assert.equal(out.items[1].nameResolved, false);
  assert.equal(out.items[1].accountName, 'Bola Ade', 'an unverified typed name is kept, not blanked');
});

test('a lookup that is down does not block the run, and says so', async () => {
  const rail = fakeRail();
  rail.resolve = async () => { throw new Error('resolver down'); };
  const { ctx, u } = world({ rail });
  const out = await payouts.createRun(ctx, { userId: u.id, items: ITEMS });
  assert.equal(out.run.status, 'draft');
  assert.equal(out.items.every((i) => i.nameResolved === false), true);
});
