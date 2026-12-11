'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeNuvion, NuvionError, classify, mapTransfer } = require('../lib/nuvion');

function reply(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[String(k).toLowerCase()] || null },
    async json() { return body; },
  };
}

test('nuvion: sandbox and production base URLs, and no key means no client', () => {
  assert.equal(makeNuvion({}), null);
  const sandbox = makeNuvion({ NUVION_API_KEY: 'nv_sk_test' });
  assert.equal(sandbox.test, true);
  assert.equal(sandbox.base, 'https://api.nuvion.dev');
  const live = makeNuvion({ NUVION_API_KEY: 'nv_sk_live', NUVION_MODE: 'live' });
  assert.equal(live.test, false);
  assert.equal(live.base, 'https://api.nuvion.co');
  assert.equal(makeNuvion({ NUVION_API_KEY: 'k', NUVION_BASE_URL: 'https://example.test/' }).base, 'https://example.test');
});

test('nuvion: error types become stable codes, and validation details survive', async () => {
  const f = async () => reply(422, { status: 'error', type: 'error_validation_error', message: 'Bank code is invalid', validations: [{ field: 'bank_code', type: 'error_validation_value_not_supported' }] });
  const client = makeNuvion({ NUVION_API_KEY: 'k' }, f);
  await assert.rejects(client.banks('NG'), (e) => {
    assert.ok(e instanceof NuvionError);
    assert.equal(e.code, 'validation');
    assert.equal(e.type, 'error_validation_error');
    assert.equal(e.details[0].field, 'bank_code');
    return true;
  });
  assert.equal(classify(401, 'error_auth_credentials_invalid'), 'auth');
  assert.equal(classify(403, 'error_auth_permission_denied'), 'forbidden');
  assert.equal(classify(409, 'error_duplicate_resource'), 'conflict');
  assert.equal(classify(503, 'error_system_dependency_unavailable'), 'unavailable');
  assert.equal(classify(429, null), 'rate_limited');
  assert.equal(classify(500, null), 'server');
});

test('nuvion: transfer statuses map to what the app understands', () => {
  assert.equal(mapTransfer('successful').status, 'success');
  assert.equal(mapTransfer('pending').status, 'pending');
  assert.equal(mapTransfer('new').status, 'pending');
  assert.equal(mapTransfer('failed', 'bank_rejected').status, 'failed');
  assert.equal(mapTransfer('failed', 'bank_rejected').reason, 'bank_rejected');
  assert.equal(mapTransfer('weird').status, 'pending');
});

test('nuvion: the bank directory maps to code and name, and is cached', async () => {
  let calls = 0;
  const f = async (url) => {
    calls++;
    assert.match(url, /\/bank-codes\/NG$/);
    return reply(200, { status: 'success', data: [{ bank_code: '058', bank_name: 'GTBank', swift_bic: null }, { bank_code: '090267', bank_name: 'Kuda MFB', swift_bic: 'KUDAING' }] });
  };
  const client = makeNuvion({ NUVION_API_KEY: 'k' }, f);
  const first = await client.banks('ng');
  assert.deepEqual(first, [{ code: '058', name: 'GTBank', swift: null }, { code: '090267', name: 'Kuda MFB', swift: 'KUDAING' }]);
  await client.banks();
  assert.equal(calls, 1, 'the directory is fetched once');
});

test('nuvion: a payout registers the counterparty and payment detail, then sends the transfer', async () => {
  const seen = [];
  const f = async (url, opts) => {
    seen.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers });
    if (url.endsWith('/counterparties')) return reply(201, { status: 'success', data: { id: 'cp_1', type: 'individual', status: 'active' } });
    if (url.endsWith('/payment-details')) return reply(201, { status: 'success', data: { id: 'pd_1', scheme: 'nip', bank_code: '058', account_number: '0123456789' } });
    if (url.endsWith('/transfers')) return reply(201, { status: 'success', data: { id: 'tr_1', status: 'new', status_reason: 'payment_initiated', unique_reference: 'n_1', applicable_fee: 50 } });
    if (url.endsWith('/transfers/tr_1')) return reply(200, { status: 'success', data: { id: 'tr_1', status: 'successful', amount: 50000, currency: 'NGN', unique_reference: 'n_1', meta: { provider_reference: 'p_9' }, applicable_fee: 50 } });
    if (url.includes('/transfers?unique_reference=')) return reply(200, { status: 'success', data: [{ id: 'tr_1', status: 'successful', unique_reference: 'n_1' }] });
    return reply(404, { status: 'error', type: 'error_resource_not_found', message: 'nope' });
  };
  const client = makeNuvion({ NUVION_API_KEY: 'k', NUVION_ACCOUNT_ID: 'acc_ngn' }, f);
  const cp = await client.createCounterparty({ nickname: 'Ada Obi', profile: { first_name: 'Ada', last_name: 'Obi', relationship: 'vendor', email: 'a@b.co', address: { line1: 'x', city: 'Lagos', country: 'NG' } } });
  assert.equal(cp.id, 'cp_1');
  const pd = await client.createPaymentDetail({ counterpartyId: cp.id, bankCode: '058', accountNumber: '0123456789', accountHolderName: 'Ada Obi', bankName: 'GTBank' });
  assert.equal(pd.id, 'pd_1');
  assert.equal(seen[1].body.scheme, 'nip');
  assert.equal(seen[1].body.currency, 'NGN');
  const out = await client.payBank({ reference: 'n_1', amountKobo: 50000n, paymentDetailId: pd.id, counterpartyId: cp.id });
  assert.equal(out.id, 'tr_1');
  assert.equal(out.status, 'pending');
  assert.equal(seen[2].body.account_id, 'acc_ngn');
  assert.equal(seen[2].body.amount, 50000);
  assert.equal(seen[2].body.payment_type, 'bank-transfer');
  assert.equal(seen[2].body.unique_reference, 'n_1');
  const got = await client.transfer('tr_1');
  assert.equal(got.status, 'success');
  assert.equal(got.providerRef, 'p_9');
  const byRef = await client.findByReference('n_1');
  assert.equal(byRef.status, 'success');
  assert.equal(client.stats().calls > 0, true);
});

test('nuvion: a source account is required before paying', async () => {
  const client = makeNuvion({ NUVION_API_KEY: 'k' }, async () => reply(200, { data: {} }));
  await assert.rejects(client.payBank({ reference: 'x', amountKobo: 1n, paymentDetailId: 'p', counterpartyId: 'c' }), { code: 'no_account' });
});

test('nuvion: fx quotes and funding sessions use the documented fields', async () => {
  const bodies = [];
  const f = async (url, opts) => {
    bodies.push({ url: String(url), body: JSON.parse(opts.body) });
    if (url.endsWith('/fx-quotes')) return reply(201, { data: { id: 'fx_1', from: 'USC', to: 'NGN', amount_from: 1000000, amount_to: 1367643, rate: 1367.643, quote: { status: 'active', expires_at: 123, valid_for: 600 } } });
    return reply(201, { data: { id: 'fs_1', status: 'pending', checkout_url: 'https://checkout.nuvion.test/1', unique_reference: 'n_2' } });
  };
  const client = makeNuvion({ NUVION_API_KEY: 'k', NUVION_ACCOUNT_ID: 'acc' }, f);
  const q = await client.fxQuote({ from: 'USC', to: 'NGN', amountFrom: 1000000 });
  assert.equal(q.rate, 1367.643);
  assert.equal(q.status, 'active');
  assert.equal(bodies[0].body.from_currency, 'USC');
  const s = await client.fundingSession({ amountKobo: 500000, reference: 'n_2', redirectUrl: 'https://dovi.finance/app', fundingType: 'momo' });
  assert.equal(s.checkoutUrl, 'https://checkout.nuvion.test/1');
  assert.equal(bodies[1].body.unique_reference, 'n_2');
});

test('nuvion: the webhook signature is over timestamp dot body, with the full secret', () => {
  const secret = 'nv_wsk_test_abc123';
  const client = makeNuvion({ NUVION_API_KEY: 'k', NUVION_WEBHOOK_SECRET: secret });
  const raw = JSON.stringify({ type: 'outflows.completed', data: { id: 'tr_1' } });
  const ts = '2026-11-23T13:00:00.000Z';
  const good = crypto.createHmac('sha256', secret).update(ts + '.' + raw).digest('hex');
  assert.equal(client.verifyWebhook(raw, { 'x-nuvion-event-signature': good, 'x-nuvion-event-timestamp': ts }), true);
  assert.equal(client.verifyWebhook(raw, { 'x-nuvion-event-signature': good, 'x-nuvion-event-timestamp': '2026-11-23T13:00:01.000Z' }), false, 'the timestamp is part of the signed payload');
  assert.equal(client.verifyWebhook(raw, { 'x-nuvion-event-signature': good.slice(0, -2) + '00', 'x-nuvion-event-timestamp': ts }), false);
  assert.equal(client.verifyWebhook(raw, { 'x-nuvion-event-signature': good }), false, 'a missing timestamp fails');
});

test('nuvion: a wrapper that says "error" instead of "message" still explains the rejection', async () => {
  // Their demo backend answers {error}, and dropping it leaves the operator with no reason at all.
  const f = async () => reply(409, { error: 'Nuvion entity must be approved before adding recipients' });
  const client = makeNuvion({ NUVION_API_KEY: 'k' }, f);
  await assert.rejects(client.accounts(), (e) => {
    assert.equal(e.code, 'conflict');
    assert.match(e.message, /must be approved/);
    return true;
  });
  // A 500 with the same envelope keeps its reason too, and stays marked unknown.
  const g = async () => reply(500, { error: 'upstream exploded' });
  await assert.rejects(makeNuvion({ NUVION_API_KEY: 'k' }, g).accounts(), (e) => {
    assert.equal(e.unknown, true);
    assert.match(e.message, /upstream exploded/);
    return true;
  });
});
