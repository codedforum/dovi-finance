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
const TS = '2026-11-23T13:00:00.000Z';
const sign = (raw) => crypto.createHmac('sha256', SECRET).update(TS + '.' + raw).digest('hex');
const headers = (raw) => ({ 'x-bankrail-event-signature': sign(raw), 'x-bankrail-event-timestamp': TS });

function fakeRail(over = {}) {
  return {
    id: 'bankrail',
    test: true,
    calls: { banks: 0, limits: 0 },
    async banks() { this.calls.banks++; return [{ code: '058', name: 'GTBank' }, { code: '011', name: 'First Bank' }, { code: '999999', name: 'Brand New Bank' }]; },
    async limits() { this.calls.limits++; return { minKobo: '10000', perTransferKobo: '50000000', perDayKobo: '200000000', velocityPerMinute: 30 }; },
    async resolve({ account }) { return { accountName: 'Holder ' + account.slice(-4) }; },
    async initCharge({ reference }) { return { amountExpectedKobo: '500000', account: { bankName: 'Providus Bank', accountNumber: '0123456789', accountName: 'DOVI', expiresAt: Date.now() + 1800000 } }; },
    async createCounterparty({ nickname }) { this.calls.banks = this.calls.banks || 0; return { id: 'cp_' + String(nickname || 'x').slice(0, 6), type: 'individual', status: 'active' }; },
    async createPaymentDetail({ counterpartyId, bankCode, accountNumber }) { return { id: 'pd_' + counterpartyId + '_' + accountNumber.slice(-4), scheme: 'nip', bankCode, accountNumber }; },
    async payBank({ reference, paymentDetailId, counterpartyId }) { this.lastPay = { reference, paymentDetailId, counterpartyId }; return { id: 'tr_' + reference, status: 'pending', raw: 'new', reason: 'new' }; },
    async findByReference(reference) { return { id: 'tr_' + reference, status: 'success', raw: 'successful', reason: null }; },
    async getCharge() { return { status: 'success', amountPaidKobo: '500000' }; },
    async disburse() { return { status: 'pending' }; },
    async getPayout() { return { status: 'success' }; },
    async health() { return { ok: true, ms: 12 }; },
    verifyWebhook(raw, headers, secret) { return makeBankrail({ BANKRAIL_API_KEY: 'test_x', BANKRAIL_BASE_URL: 'https://sandbox.test' }).verifyWebhook(raw, headers, secret); },
    ...over,
  };
}

function world({ rail = fakeRail(), env = {} } = {}) {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia', DOVI_NAIRA: '1', BANKRAIL_WEBHOOK_SECRET: SECRET, ...env } });
  ctx.env = { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1', BANKRAIL_WEBHOOK_SECRET: SECRET, ...env };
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

  const payload = JSON.stringify({ id: 'evt_1', type: 'inflows.completed', data: { unique_reference: order.id, status: 'successful', amount: 500000 } });

  const out = await rails.inbound(ctx, { raw: payload, headers: headers(payload) });
  assert.equal(out.handled, true);
  assert.equal(out.kind, 'buy');
  assert.equal(naira.get(ctx, { userId: u.id, id: order.id }) && ctx.db.prepare('SELECT status FROM naira_orders WHERE id = ?').get(order.id).status, 'completed');
  assert.equal(ctx.sent.length, 1, 'the USDC was credited once');

  const again = await rails.inbound(ctx, { raw: payload, headers: headers(payload) });
  assert.equal(again.duplicate, true);
  assert.equal(ctx.sent.length, 1, 'a replay never pays twice');
  assert.equal(rails.events(ctx).length, 1);
});

test('rails: a webhook with no shared secret configured is refused, so the poller stays the truth', async () => {
  const { ctx } = world({ env: { BANKRAIL_WEBHOOK_SECRET: '' } });
  ctx.env.BANKRAIL_WEBHOOK_SECRET = '';
  const payload = JSON.stringify({ id: 'evt_nosecret', type: 'inflows.completed', data: { unique_reference: 'n_1' } });
  await assert.rejects(rails.inbound(ctx, { raw: payload, headers: {} }), { code: 'webhook_secret_missing' });
});

test('rails: a bad signature is refused and nothing is recorded', async () => {
  const { ctx } = world();
  const payload = JSON.stringify({ id: 'evt_bad', type: 'inflows.completed', data: { unique_reference: 'n_1' } });
  await assert.rejects(rails.inbound(ctx, { raw: payload, headers: { 'x-bankrail-event-signature': 'deadbeef', 'x-bankrail-event-timestamp': TS } }), { code: 'bad_signature' });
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
  const payload = JSON.stringify({ id: 'evt_out', type: 'outflows.completed', data: { unique_reference: item.provider_ref, status: 'successful' } });
  const out = await rails.inbound(ctx, { raw: payload, headers: headers(payload) });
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

test('rails: split collection (kora) and payout (bankrail) settles buys and resolves names cleanly', async () => {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia', DOVI_NAIRA: '1', DOVI_PAYOUT_PROVIDER: 'bankrail', DOVI_COLLECT_PROVIDER: 'kora' } });
  ctx.env = { DOVI_ENV: 'test', DOVI_KYC_REQUIRED_PAYOUT: '0', DOVI_NAIRA: '1', DOVI_PAYOUT_PROVIDER: 'bankrail', DOVI_COLLECT_PROVIDER: 'kora', DOVI_NAIRA_LIVE: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.sent = [];
  ctx.executor = {
    async address() { return EXEC; },
    async sendUsdc(a) { ctx.sent.push(a); return { txHash: '0x' + String(ctx.sent.length).padStart(64, '0') }; },
  };
  ctx.chain.found = { txHash: '0x' + 'ef'.repeat(32) };
  let bankrailPays = 0;
  ctx.bankrail = {
    id: 'bankrail', test: false,
    async banks() { return [{ code: '058', name: 'GTBank' }]; },
    async createCounterparty() { return { id: 'cp_split' }; },
    async createPaymentDetail() { return { id: 'pd_split' }; },
    async payBank() { bankrailPays++; return { id: 'tr_split', status: 'pending', raw: 'new', reason: null }; },
    async findByReference(ref) { return { id: 'tr_split', status: 'success', reference: ref }; },
  };
  let koraChecks = 0;
  ctx.kora = {
    id: 'kora', test: false,
    async initCharge({ amountKobo }) { return { amountExpectedKobo: amountKobo.toString(), account: { bankName: 'Wema', accountNumber: '1122334455', accountName: 'DOVI SPLIT' } }; },
    async getCharge() { koraChecks++; return { status: 'success', amountPaidKobo: '500000' }; },
    async resolve({ account }) { return { accountName: 'Resolved ' + account.slice(-4) }; },
  };
  const u = user(ctx, 'x:9611', [['x', '9611', '@split']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());

  const buy = await naira.buyStart(ctx, { userId: u.id, amountNgn: '5000' });
  const row = ctx.db.prepare('SELECT rail FROM naira_orders WHERE id = ?').get(buy.id);
  assert.equal(row.rail, 'kora', 'buy order records the collection partner rail, not bankrail');

  await naira.tick(ctx);
  assert.equal(koraChecks, 1, 'refreshBuy polls kora instead of calling bankrail.getCharge');
  assert.equal((await naira.get(ctx, { userId: u.id, id: buy.id })).status, 'completed');

  const resolved = await naira.resolveAccount(ctx, { bankCode: '058', accountNumber: '0123456789' });
  assert.equal(resolved.accountName, 'Resolved 6789');

  const prep = await naira.sellPrepare(ctx, { userId: u.id, amountMicro: '5000000', bank: { bankCode: '058', accountNumber: '0123456789' } });
  const sellRow = ctx.db.prepare('SELECT rail FROM naira_orders WHERE id = ?').get(prep.orderId);
  assert.equal(sellRow.rail, 'bankrail', 'sell order routes to bankrail payout rail');
  await naira.sellConfirm(ctx, { userId: u.id, id: prep.orderId });
  assert.equal(bankrailPays, 1);
});
