'use strict';
// Bills: airtime, data, TV and electricity paid in USDC, delivered by the aggregator.
const test = require('node:test');
const assert = require('node:assert/strict');
const { decodeFunctionData } = require('viem');
const { makeCtx, user, ADDR } = require('./helpers');
const bills = require('../server/bills');
const { TRANSFER_ABI } = require('../server/bills');

const TREASURY = '0x2222222222222222222222222222222222222222';

function world(opts = {}) {
  const ctx = makeCtx(opts.ctx || {});
  ctx.cfg.bills = { apiKey: 'k', secretKey: 's', publicKey: 'pk', treasury: TREASURY, ...(opts.bills || {}) };
  const alice = user(ctx, 'email:alice@mail.com', [['email', 'alice@mail.com', 'alice@mail.com']]);
  require('../server/identity').setAddress(ctx.db, alice.id, 'base', ADDR.alice);
  let paid = [];
  ctx.reader = { async getTransfer() { return paid; } };
  ctx.fetch = opts.fetch || (async (url) => {
    if (String(url).includes('open.er-api.com')) return { ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) };
    if (String(url).includes('/pay')) return { ok: true, json: async () => ({ code: '000', token: '1234-5678' }) };
    if (String(url).includes('/requery')) return { ok: true, json: async () => ({ code: '000', content: { transactions: { status: 'reversed' } } }) };
    return { ok: true, json: async () => ({ content: [] }) };
  });
  return { ctx, alice, setPaid: (v) => { paid = v; } };
}

test('bills are off until the keys and the treasury exist', async () => {
  const w = world({ bills: { treasury: '' } });
  assert.equal(bills.configured(w.ctx), false);
  await assert.rejects(bills.quote(w.ctx, { serviceId: 'mtn', amountNgn: 500 }), (e) => e.code === 'bills_off');
  // The public key is required too, because a catalog read authenticates with it.
  const noPublic = world({ bills: { publicKey: '' } });
  assert.equal(bills.configured(noPublic.ctx), false);
});

test('the USDC price comes from the live rate, rounded up so the treasury is never short', async () => {
  const w = world();
  const q = await bills.quote(w.ctx, { serviceId: 'mtn', amountNgn: 1500 });
  assert.equal(q.rate, 1500);
  assert.equal(q.basis, 'official', 'the stub only answers the official source');
  assert.equal(q.usdcMicro, '1000000', '1500 naira at 1500 per dollar is exactly 1 USDC');
  const fee = BigInt(q.feeMicro);
  assert.ok(fee >= BigInt(w.ctx.cfg.claim.feeMinMicro), 'the fee floor applies');
  assert.equal(BigInt(q.totalMicro), BigInt(q.usdcMicro) + fee);
  // Bounds are naira, and they are stated, not implied.
  await assert.rejects(bills.quote(w.ctx, { serviceId: 'mtn', amountNgn: 10 }), (e) => e.code === 'below_minimum');
  await assert.rejects(bills.quote(w.ctx, { serviceId: 'mtn', amountNgn: 9e9 }), (e) => e.code === 'above_cap');
});

test('prepare writes a draft and hands over a transfer to the treasury, not to a router', async () => {
  const w = world();
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500, phone: '08012345678' });
  assert.equal(p.treasury, TREASURY);
  assert.equal(p.tx.to, w.ctx.cfg.base.usdc);
  const d = decodeFunctionData({ abi: TRANSFER_ABI, data: p.tx.data });
  assert.equal(d.functionName, 'transfer');
  assert.equal(d.args[0].toLowerCase(), TREASURY.toLowerCase());
  assert.equal(d.args[1], BigInt(p.quote.totalMicro));
  const row = w.ctx.db.prepare('SELECT status, usdc_micro FROM bill_orders WHERE id = ?').get(p.ref);
  assert.equal(row.status, 'draft');
});

test('confirm refuses a transaction that did not pay the treasury', async () => {
  const w = world();
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  w.setPaid([{ token: w.ctx.cfg.base.usdc, from: ADDR.alice, to: '0x3333333333333333333333333333333333333333', value: '999999999' }]);
  await assert.rejects(bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xaa' }), (e) => e.code === 'not_paid');
  // Too little, even to the right address, is still not paid.
  w.setPaid([{ token: w.ctx.cfg.base.usdc, from: ADDR.alice, to: TREASURY, value: '1' }]);
  await assert.rejects(bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xaa' }), (e) => e.code === 'not_paid');
});

test('confirm pays the bill once the chain shows the money, and records it', async () => {
  const w = world();
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  w.setPaid([{ token: w.ctx.cfg.base.usdc, from: ADDR.alice, to: TREASURY, value: p.quote.totalMicro }]);
  const r = await bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xbb' });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'delivered');
  assert.equal(r.tokens, '1234-5678');
  const act = w.ctx.db.prepare("SELECT COUNT(*) n FROM activity WHERE user_id = ? AND kind = 'bill'").get(w.alice.id).n;
  assert.equal(act, 1);
  // A second confirm is idempotent and does not re-deliver.
  const again = await bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xbb' });
  assert.equal(again.already, true);
});

test('a delivery that fails leaves the order paid, never lost', async () => {
  const w = world({ fetch: async (url) => {
    if (String(url).includes('/pay')) return { ok: false, status: 502, json: async () => ({ error: 'down' }) };
    if (String(url).includes('open.er-api.com')) return { ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) };
    return { ok: true, json: async () => ({ content: [] }) };
  } });
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  w.setPaid([{ token: w.ctx.cfg.base.usdc, from: ADDR.alice, to: TREASURY, value: p.quote.totalMicro }]);
  await assert.rejects(bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xcc' }), (e) => e.code === 'delivery_pending');
  const row = w.ctx.db.prepare('SELECT status FROM bill_orders WHERE id = ?').get(p.ref);
  assert.equal(row.status, 'paid_pending_delivery', 'the money is recorded as paid, delivery is retryable');
});

test('bills: GET authenticates with the public key, POST with the secret key', async () => {
  const seen = [];
  const w = world({ fetch: async (url, init) => {
    seen.push({ url: String(url), method: String((init && init.method) || 'GET').toUpperCase(), headers: (init && init.headers) || {} });
    if (String(url).includes('/pay')) return { ok: true, json: async () => ({ code: '000', token: 'T' }) };
    if (String(url).includes('open.er-api.com')) return { ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) };
    return { ok: true, json: async () => ({ content: [] }) };
  } });
  await bills.services(w.ctx, 'airtime');
  const get = seen.find((x) => x.method === 'GET');
  assert.equal(get.headers['public-key'], 'pk');
  assert.equal(get.headers['secret-key'], undefined, 'a GET must not carry the spending key');
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  w.setPaid([{ token: w.ctx.cfg.base.usdc, from: ADDR.alice, to: TREASURY, value: p.quote.totalMicro }]);
  await bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xdd' });
  const post = seen.find((x) => x.method === 'POST' && x.url.includes('/pay'));
  assert.ok(post, 'the delivery call happened');
  assert.equal(post.headers['secret-key'], 's');
  assert.equal(post.headers['public-key'], undefined, 'a POST must not carry the read key');
  // And the host is the live one unless configured otherwise.
  assert.match(get.url, /^https:\/\/vtpass\.com\/api\//);
});

// --- the provider calls back ---------------------------------------------------------------------

const hook = (ref, status, extra = {}) => ({ requestId: ref, data: { content: { transactions: { status, total_amount: 1500, ...extra } } } });

async function settled(w, status = 'delivered') {
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500, phone: '08012345678' });
  w.setPaid([{ token: w.ctx.cfg.base.usdc, from: ADDR.alice, to: TREASURY, value: p.quote.totalMicro }]);
  await bills.confirm(w.ctx, { userId: w.alice.id, ref: p.ref, txHash: '0xbb' });
  if (status !== 'delivered') w.ctx.db.prepare("UPDATE bill_orders SET status = 'paid_pending_delivery' WHERE id = ?").run(p.ref);
  return p;
}

test('a reversal marks the order reversed and gives the USDC back to the person', async () => {
  const w = world();
  require('../server/identity').setAddress(w.ctx.db, w.alice.id, 'base', ADDR.alice);
  const sent = [];
  w.ctx.executor = { async sendUsdc(a) { sent.push(a); return { txHash: '0xrefund' }; } };
  const p = await settled(w);
  // Someone has to answer first: the callback is not delivered until it does.
  const r = await bills.webhook(w.ctx, hook(p.ref, 'reversed'));
  assert.equal(r.status, 'reversed');
  const row = w.ctx.db.prepare('SELECT * FROM bill_orders WHERE id = ?').get(p.ref);
  assert.equal(row.status, 'reversed');
  assert.equal(row.refund_state, 'sent');
  assert.equal(row.refund_tx, '0xrefund');
  // Exactly what was taken: the bill and its fee, to the payer's own address.
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ADDR.alice);
  assert.equal(sent[0].amountMicro, (BigInt(row.usdc_micro) + BigInt(row.fee_micro)).toString());
});

test('a repeated reversal queues one refund, not two', async () => {
  const w = world();
  require('../server/identity').setAddress(w.ctx.db, w.alice.id, 'base', ADDR.alice);
  let n = 0;
  w.ctx.executor = { async sendUsdc() { n++; return { txHash: '0x' + n }; } };
  const p = await settled(w);
  await bills.webhook(w.ctx, hook(p.ref, 'reversed'));
  await bills.webhook(w.ctx, hook(p.ref, 'reversed'));
  await bills.refund(w.ctx, p.ref);
  assert.equal(n, 1);
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) c FROM bill_orders WHERE refund_state = ?').get('sent').c, 1);
});

test('a reversal before the order was ever delivered is still honoured', async () => {
  const w = world();
  require('../server/identity').setAddress(w.ctx.db, w.alice.id, 'base', ADDR.alice);
  w.ctx.executor = { async sendUsdc() { return { txHash: '0xr' }; } };
  const p = await settled(w, 'pending');
  const r = await bills.webhook(w.ctx, hook(p.ref, 'reversed'));
  assert.equal(r.status, 'reversed');
  assert.equal(w.ctx.db.prepare('SELECT refund_state FROM bill_orders WHERE id = ?').get(p.ref).refund_state, 'sent');
});

test('a failed refund stays queued for the sweep instead of being lost, and gives up loudly', async () => {
  const w = world();
  const p = await settled(w);
  // Remove wallet before reversal callback to test queued refund retry.
  w.ctx.db.prepare('DELETE FROM addresses WHERE user_id = ?').run(w.alice.id);
  // No wallet yet: the money is still owed, so the row keeps its place in the queue.
  w.ctx.executor = { async sendUsdc() { throw new Error('node down'); } };
  await bills.webhook(w.ctx, hook(p.ref, 'reversed'));
  const row = w.ctx.db.prepare('SELECT refund_state, refund_error FROM bill_orders WHERE id = ?').get(p.ref);
  assert.equal(row.refund_state, 'queued');
  // With no address the attempt does not even count against the cap.
  assert.match(row.refund_error, /no_wallet/);

  require('../server/identity').setAddress(w.ctx.db, w.alice.id, 'base', ADDR.alice);
  for (let i = 0; i < 8; i++) await bills.refund(w.ctx, p.ref);
  const after = w.ctx.db.prepare('SELECT refund_state, refund_attempts, refund_error FROM bill_orders WHERE id = ?').get(p.ref);
  assert.equal(after.refund_state, 'failed');
  assert.equal(after.refund_attempts, 8);
  assert.match(after.refund_error, /node down/);
});

test('a delivered callback is only honoured when the requery agrees', async () => {
  const yes = world();
  const baseYes = yes.ctx.fetch;
  yes.ctx.fetch = async (url, opts) => String(url).includes('/requery') ? { ok: true, json: async () => ({ code: '000', content: { transactions: { status: 'delivered' } } }) } : baseYes(url, opts);
  const p = await settled(yes, 'pending');
  assert.equal((await bills.webhook(yes.ctx, hook(p.ref, 'delivered'))).status, 'delivered');
  assert.equal(yes.ctx.db.prepare('SELECT status FROM bill_orders WHERE id = ?').get(p.ref).status, 'delivered');

  // The callback is unsigned, so a claim the provider does not confirm changes nothing.
  const no = world();
  const baseNo = no.ctx.fetch;
  no.ctx.fetch = async (url, opts) => String(url).includes('/requery') ? { ok: true, json: async () => ({ code: '000', content: { transactions: { status: 'pending' } } }) } : baseNo(url, opts);
  const p2 = await settled(no, 'pending');
  const r = await bills.webhook(no.ctx, hook(p2.ref, 'delivered'));
  assert.equal(r.handled, false);
  assert.equal(r.reason, 'requery_unverified');
  assert.equal(no.ctx.db.prepare('SELECT status FROM bill_orders WHERE id = ?').get(p2.ref).status, 'paid_pending_delivery');
  assert.equal(no.ctx.db.prepare('SELECT COUNT(*) c FROM bill_orders WHERE webhook_at IS NOT NULL').get().c, 1, 'the claim is kept for the record');
});

test('a callback for a draft is kept but changes nothing, and an unknown reference is named', async () => {
  const w = world();
  const p = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  const r = await bills.webhook(w.ctx, hook(p.ref, 'delivered'));
  assert.equal(r.handled, false);
  assert.equal(r.reason, 'not_paid');
  assert.equal(w.ctx.db.prepare('SELECT status FROM bill_orders WHERE id = ?').get(p.ref).status, 'draft');
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) c FROM bill_orders WHERE webhook_at IS NOT NULL').get().c, 1);
  assert.deepEqual(await bills.webhook(w.ctx, hook('nope', 'delivered')), { handled: false, reason: 'unknown_order' });
  assert.equal((await bills.webhook(w.ctx, {})).reason, 'no_request_id');
});

test('a pending callback records the answer without moving the order', async () => {
  const w = world();
  const p = await settled(w, 'pending');
  const r = await bills.webhook(w.ctx, hook(p.ref, 'processing'));
  assert.equal(r.handled, true);
  assert.equal(w.ctx.db.prepare('SELECT status FROM bill_orders WHERE id = ?').get(p.ref).status, 'paid_pending_delivery');
});

test('the refund sweep only picks up the queue', async () => {
  const w = world();
  require('../server/identity').setAddress(w.ctx.db, w.alice.id, 'base', ADDR.alice);
  let n = 0;
  w.ctx.executor = { async sendUsdc() { n++; return { txHash: '0xs' }; } };
  const p = await settled(w);
  await bills.webhook(w.ctx, hook(p.ref, 'reversed'));
  assert.equal(await bills.refundsDue(w.ctx), 0, 'already sent, so nothing is due');
  w.ctx.db.prepare("UPDATE bill_orders SET refund_state = 'queued' WHERE id = ?").run(p.ref);
  assert.equal(await bills.refundsDue(w.ctx), 1);
  assert.equal(n, 2);
});

test('the order reference is unguessable, because a callback is matched on it', async () => {
  const w = world();
  const one = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  const two = await bills.prepare(w.ctx, { userId: w.alice.id, serviceId: 'mtn', billersCode: '08012345678', amountNgn: 1500 });
  assert.match(one.ref, /^bill_[0-9a-f]{32}$/);
  assert.notEqual(one.ref, two.ref);
  // Nothing sequential or time derived: neighbouring orders share no prefix beyond 'bill_'.
  assert.notEqual(one.ref.slice(5, 13), two.ref.slice(5, 13));
});
