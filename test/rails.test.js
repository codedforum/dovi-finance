'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeCtx, user, ADDR } = require('./helpers');
const { makeBankrail } = require('../lib/bankrail');
const rails = require('../server/rails');
const naira = require('../server/naira');
const payouts = require('../server/payouts');
const { setAddress } = require('../server/identity');

const EXEC = '0x00000000000000000000000000000000000e0ec1';
const SECRET = 'whsec_test_secret';

function fakeRail(over = {}) {
  return {
    id: 'bankrail',
    test: true,
    calls: { banks: 0, limits: 0 },
    async banks() { this.calls.banks++; return [{ code: '058', name: 'GTBank' }, { code: '011', name: 'First Bank' }, { code: '999999', name: 'Brand New Bank' }]; },
    async limits() { this.calls.limits++; return { minKobo: '10000', perTransferKobo: '50000000', perDayKobo: '200000000', velocityPerMinute: 30 }; },
    async resolve({ account }) { return { accountName: 'Holder ' + account.slice(-4) }; },
    async initCharge({ reference }) { return { amountExpectedKobo: '500000', account: { bankName: 'Providus Bank', accountNumber: '0123456789', accountName: 'DOVI', expiresAt: Date.now() + 1800000 } }; },
    async getCharge() { return { status: 'success', amountPaidKobo: '500000' }; },
    async disburse() { return { status: 'pending' }; },
    async getPayout() { return { status: 'success' }; },
    async health() { return { ok: true, ms: 12 }; },
    verifyWebhook(raw, sig, secret) { return makeBankrail({ BANKRAIL_API_KEY: 'test_x' }).verifyWebhook(raw, sig, secret); },
    ...over,
  };
}

function world({ rail = fakeRail(), env = {} } = {}) {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia', DOVI_NAIRA: '1', BANKRAIL_WEBHOOK_SECRET: SECRET, ...env } });
  ctx.env = { DOVI_NAIRA: '1', BANKRAIL_WEBHOOK_SECRET: SECRET, ...env };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.bankrail = rail;
  ctx.sent = [];
  ctx.executor = {
    async address() { return EXEC; },
    async sendUsdc(a) { ctx.sent.push(a); return { txHash: '0x' + String(ctx.sent.length).padStart(64, '0') }; },
  };
  const u = user(ctx, 'x:9600', [['x', '9600', '@railuser']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u, rail };
}

test('rails: the bank list comes from the rail, is cached on disk and keeps display names', async () => {
  const { ctx, rail } = world();
  const first = await rails.banks(ctx, { refresh: true });
  assert.equal(first.source, 'rail');
  assert.equal(first.rail, 'bankrail');
  assert.ok(first.banks.find((b) => b.code === '058' && b.name === 'GTBank'));
  assert.ok(first.banks.find((b) => b.code === '999999'), 'a bank the rail adds but we do not know is still offered');

  const second = await rails.banks(ctx);
  assert.equal(second.source, 'cache');
  assert.equal(rail.calls.banks, 1, 'the rail is asked once, then the cache answers');
  assert.equal(second.banks.length, first.banks.length);
});

test('rails: a rail outage falls back to the cached list, then to the local list', async () => {
  const { ctx } = world({ rail: fakeRail({ banks: async () => { throw Object.assign(new Error('down'), { code: 'server' }); } }) });
  const local = await rails.banks(ctx, { refresh: true });
  assert.equal(local.source, 'local');
  assert.ok(local.banks.length > 100);

  const cachedWorld = world();
  await rails.banks(cachedWorld.ctx, { refresh: true });
  cachedWorld.ctx.bankrail.banks = async () => { throw Object.assign(new Error('down'), { code: 'server' }); };
  cachedWorld.ctx.clock.t += 25 * 3600 * 1000;
  const stale = await rails.banks(cachedWorld.ctx);
  assert.equal(stale.source, 'stale');
  assert.equal(stale.error, 'server');
});

test('rails: limits are read from the rail, cached, and enforced before money is drafted', async () => {
  const { ctx, u } = world();
  const l = await rails.limits(ctx);
  assert.equal(l.source, 'rail');
  assert.equal(l.perTransferKobo, '50000000');
  await rails.limits(ctx);
  assert.equal(ctx.bankrail.calls.limits, 1, 'limits are cached');

  await assert.rejects(rails.checkLimits(ctx, { totalKobo: 1000n }), { code: 'below_rail_minimum' });
  await assert.rejects(rails.checkLimits(ctx, { totalKobo: 60000000n, itemKobo: 60000000n, userId: u.id }), { code: 'above_rail_transfer' });
  const ok = await rails.checkLimits(ctx, { totalKobo: 40000000n, itemKobo: 20000000n, userId: u.id });
  assert.equal(ok.perTransferKobo, '50000000');
});

test('rails: a signed deposit event settles the buy it belongs to, and a duplicate is ignored', async () => {
  const { ctx, u } = world();
  const order = await naira.buyStart(ctx, { userId: u.id, amountNgn: '5000' });
  assert.equal(order.status, 'awaiting_payment');

  const payload = JSON.stringify({ id: 'evt_1', type: 'deposit.received', data: { reference: order.id, status: 'completed', amount: 5000 } });
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('hex');

  const out = await rails.inbound(ctx, { raw: payload, headers: { 'x-bankrail-signature': sig } });
  assert.equal(out.handled, true);
  assert.equal(out.kind, 'buy');
  assert.equal(naira.get(ctx, { userId: u.id, id: order.id }) && ctx.db.prepare('SELECT status FROM naira_orders WHERE id = ?').get(order.id).status, 'completed');
  assert.equal(ctx.sent.length, 1, 'the USDC was credited once');

  const again = await rails.inbound(ctx, { raw: payload, headers: { 'x-bankrail-signature': sig } });
  assert.equal(again.duplicate, true);
  assert.equal(ctx.sent.length, 1, 'a replay never pays twice');
  assert.equal(rails.events(ctx).length, 1);
});

test('rails: a webhook with no shared secret configured is refused, so the poller stays the truth', async () => {
  const { ctx } = world({ env: { BANKRAIL_WEBHOOK_SECRET: '' } });
  ctx.env.BANKRAIL_WEBHOOK_SECRET = '';
  const payload = JSON.stringify({ id: 'evt_nosecret', type: 'deposit.received', data: { reference: 'n_1' } });
  await assert.rejects(rails.inbound(ctx, { raw: payload, headers: {} }), { code: 'webhook_secret_missing' });
});

test('rails: a bad signature is refused and nothing is recorded', async () => {
  const { ctx } = world();
  const payload = JSON.stringify({ id: 'evt_bad', type: 'deposit.received', data: { reference: 'n_1' } });
  await assert.rejects(rails.inbound(ctx, { raw: payload, headers: { 'x-bankrail-signature': 'deadbeef' } }), { code: 'bad_signature' });
  assert.equal(rails.events(ctx).length, 0);
});

test('rails: a payout event settles the run item without waiting for the poller', async () => {
  const { ctx, u, rail } = world();
  ctx.chain.found = { txHash: '0x' + 'aa'.repeat(32) };
  const drafted = await payouts.createRun(ctx, { userId: u.id, items: [{ bankCode: '058', accountNumber: '0123456789', accountName: 'Ada Obi', amountNgn: '50000' }] });
  await payouts.confirmRun(ctx, { userId: u.id, runId: drafted.run.id });
  const item = ctx.db.prepare('SELECT * FROM payout_run_items WHERE run_id = ?').get(drafted.run.id);

  ctx.db.prepare("UPDATE payout_run_items SET status = 'disbursing' WHERE id = ?").run(item.id);
  rails.banks; // the rail is already configured
  const payload = JSON.stringify({ event: 'transfer.updated', data: { reference: item.provider_ref, status: 'completed' } });
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
  const out = await rails.inbound(ctx, { raw: payload, headers: { 'x-bankrail-signature': sig } });
  assert.equal(out.kind, 'payout');
  assert.equal(ctx.db.prepare('SELECT status FROM payout_run_items WHERE id = ?').get(item.id).status, 'paid');
  assert.equal(rail.calls.banks >= 0, true);
});

test('rails: health reports the rail, its banks and its recent events', async () => {
  const { ctx } = world();
  await rails.banks(ctx, { refresh: true });
  const h = await rails.health(ctx);
  assert.equal(h.rail, 'bankrail');
  assert.equal(h.configured, true);
  assert.equal(h.reachable, true);
  assert.equal(h.latencyMs, 12);
  assert.ok(h.banks.cached >= 3);
  assert.ok(Array.isArray(h.lastEvents));
});

test('bankrail client: status normalisation, retry on a server error, and error classes', async () => {
  let calls = 0;
  const f = async (url, opts) => {
    calls++;
    if (opts.method === 'GET' && calls === 1) return { status: 502, ok: false, async json() { return { message: 'bad gateway' }; } };
    if (url.endsWith('/v1/transfers/ref_1')) return { status: 200, ok: true, async json() { return { data: { status: 'completed', amount: 100.5, fee: 1.5 } }; } };
    if (url.endsWith('/v1/banks')) return { status: 200, ok: true, async json() { return { data: [{ code: '058', name: 'GTBank' }] }; } };
    if (url.endsWith('/v1/limits')) return { status: 200, ok: true, async json() { return { data: { maxAmount: 500000, dailyLimit: 2000000 } }; } };
    if (url.endsWith('/v1/health')) return { status: 200, ok: true, async json() { return { data: { ok: true } }; } };
    return { status: 422, ok: false, headers: { get: () => null }, async json() { return { message: 'nope' }; } };
  };
  const client = makeBankrail({ BANKRAIL_API_KEY: 'test_k', BANKRAIL_RETRIES: '2' }, f);
  const charge = await client.getCharge('ref_1');
  assert.equal(charge.status, 'success');
  assert.equal(charge.amountPaidKobo, '10050');
  assert.equal(calls >= 2, true, 'a 502 on a GET is retried');

  assert.deepEqual(await client.banks(), [{ code: '058', name: 'GTBank' }]);
  assert.deepEqual(await client.banks(), [{ code: '058', name: 'GTBank' }], 'the client caches the bank list');
  const lim = await client.limits();
  assert.equal(lim.perTransferKobo, '50000000');
  assert.equal(lim.perDayKobo, '200000000');
  assert.equal((await client.health()).ok, true);

  await assert.rejects(client.resolve({ bank: '058', account: '0123456789' }), { code: 'validation' });
  const stats = client.stats();
  assert.ok(stats.calls > 0);
  assert.equal(stats.errors >= 1, true);
});

test('bankrail client: the webhook verifier accepts a plain hex digest and a sha256 prefixed one', () => {
  const client = makeBankrail({ BANKRAIL_API_KEY: 'test_k', BANKRAIL_WEBHOOK_SECRET: SECRET });
  const raw = JSON.stringify({ hello: 'world' });
  const hex = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  assert.equal(client.verifyWebhook(raw, hex), true);
  assert.equal(client.verifyWebhook(raw, 'sha256=' + hex), true);
  assert.equal(client.verifyWebhook(raw, hex.slice(0, -2) + '00'), false);
  assert.equal(client.verifyWebhook(raw, ''), false);
});
