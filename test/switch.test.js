'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeSwitch, SwitchError, mapStatus, classify, uuidFor } = require('../lib/switch');

function reply(status, body) {
  return { status, ok: status >= 200 && status < 300, async json() { return body; } };
}

const ok = (data) => reply(200, { success: true, message: 'ok', timestamp: '2026-12-05T00:00:00.000Z', data });

function recorder(response, calls) {
  return async (url, opts) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    return typeof response === 'function' ? response(url, opts) : response;
  };
}

test('switch: no key means no client', () => {
  assert.equal(makeSwitch({}), null);
});

test('switch: sandbox and live share the host and differ by mode', () => {
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'sk_test' });
  assert.equal(s.base, 'https://api.onswitch.xyz');
  assert.equal(s.test, true);
  assert.equal(s.asset, 'base:usdc');
  assert.equal(makeSwitch({ SWITCH_SERVICE_KEY: 'k', SWITCH_MODE: 'live' }).test, false);
  assert.equal(makeSwitch({ SWITCH_SERVICE_KEY: 'k', SWITCH_BASE_URL: 'https://example.test/' }).base, 'https://example.test');
});

test('switch: every call carries the service key header', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'secret-key' }, recorder(ok({ rate: 1500 }), calls));
  await s.rate();
  assert.equal(calls[0].headers['x-service-key'], 'secret-key');
  assert.equal(calls[0].url, 'https://api.onswitch.xyz/offramp/rate');
  assert.deepEqual(calls[0].body, { asset: 'base:usdc', country: 'NG', currency: 'NGN' });
});

test('switch: onramp rate goes to the onramp endpoint', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, recorder(ok({ rate: 1490.5 }), calls));
  const r = await s.rate({ direction: 'ONRAMP' });
  assert.equal(r.rate, 1490.5);
  assert.equal(calls[0].url, 'https://api.onswitch.xyz/onramp/rate');
});

test('switch: a pay-in returns the per order bank account', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k', SWITCH_WALLET_ADDRESS: '0xabc' }, recorder(ok({
    status: 'AWAITING_DEPOSIT',
    rate: 1500,
    reference: 'r1',
    deposit: { amount: 5000, account_number: '0123456789', account_name: 'DOVI/CHINEDU', bank_code: '100004', bank_name: 'OPay', expires_at: '2026-12-05T12:00:00.000Z' },
  }), calls));
  const out = await s.initCharge({ reference: 'n_abc123', amountKobo: 500000n });
  assert.equal(calls[0].url, 'https://api.onswitch.xyz/onramp/initiate');
  assert.equal(calls[0].body.amount, 5000);
  assert.equal(calls[0].body.channel, 'BANK');
  assert.equal(calls[0].body.beneficiary.wallet_address, '0xabc');
  assert.equal(calls[0].body.reference, uuidFor('n_abc123'));
  assert.equal(out.account.accountNumber, '0123456789');
  assert.equal(out.account.bankName, 'OPay');
  assert.equal(out.amountExpectedKobo, '500000');
  assert.equal(out.rate, 1500);
});

test('switch: a pay-in without a destination wallet is a config error, not a bad request', async () => {
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, recorder(ok({}), []));
  await assert.rejects(s.initCharge({ reference: 'n_1', amountKobo: 100000n }), (e) => {
    assert.ok(e instanceof SwitchError);
    assert.equal(e.code, 'config');
    return true;
  });
});

test('switch: terminal failures never read as pending', () => {
  assert.equal(mapStatus('COMPLETED').status, 'success');
  assert.equal(mapStatus('FAILED').status, 'failed');
  assert.equal(mapStatus('REVERSED').status, 'failed');
  assert.equal(mapStatus('BLOCKED').status, 'failed');
  assert.equal(mapStatus('AWAITING_DEPOSIT').status, 'pending');
  assert.equal(mapStatus('SCHEDULED').status, 'pending');
  assert.equal(mapStatus('something-new').status, 'pending');
});

test('switch: charge status maps and reports naira paid for an onramp', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, recorder(ok({ status: 'COMPLETED', type: 'ONRAMP', destination: { amount: 5000, currency: 'NGN' } }), calls));
  const out = await s.getCharge('n_abc123');
  assert.equal(out.status, 'success');
  assert.equal(out.amountPaidKobo, '500000');
  assert.equal(calls[0].url, 'https://api.onswitch.xyz/payment/status?reference=' + uuidFor('n_abc123'));
});

test('switch: a payout without a wallet asks the treasury to send the exact stablecoin', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, recorder(ok({
    status: 'AWAITING_DEPOSIT',
    rate: 1500,
    deposit: { address: '0xdeposit', amount: 2.5, asset: 'base:usdc' },
  }), calls));
  const out = await s.disburse({ reference: 'n_9', amountKobo: 375000n, bank: '100004', account: '0123456789', name: 'Chinedu' });
  assert.equal(calls[0].url, 'https://api.onswitch.xyz/offramp/initiate');
  assert.equal(calls[0].body.amount, 3750);
  assert.equal(calls[0].body.wallet, undefined);
  assert.equal(calls[0].body.beneficiary.bank_code, '100004');
  assert.equal(calls[0].body.beneficiary.holder_name, 'Chinedu');
  assert.equal(out.needsDeposit, true);
  assert.equal(out.deposit.address, '0xdeposit');
  assert.equal(out.status, 'pending');
});

test('switch: with a wallet the payout is debited there and needs no deposit', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k', SWITCH_WALLET_ID: 'w_1' }, recorder(ok({ status: 'PROCESSING', rate: 1500 }), calls));
  const out = await s.disburse({ reference: 'n_9', amountKobo: 375000n, bank: '100004', account: '0123456789', name: 'Chinedu' });
  assert.equal(calls[0].body.wallet, 'w_1');
  assert.equal(out.needsDeposit, false);
  assert.equal(out.status, 'pending');
});

test('switch: bank lookup returns the account name', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, recorder(ok({ account_name: 'CHINEDU OKAFOR' }), calls));
  const out = await s.resolve({ bank: '100004', account: '0123456789' });
  assert.equal(out.accountName, 'CHINEDU OKAFOR');
  assert.deepEqual(calls[0].body, { country: 'NG', beneficiary: { account_number: '0123456789', bank_code: '100004' } });
});

test('switch: error kinds become stable codes', () => {
  assert.equal(classify(401, 'Access key not found'), 'auth');
  assert.equal(classify(403, null), 'auth');
  assert.equal(classify(404, null), 'not_found');
  assert.equal(classify(409, null), 'conflict');
  assert.equal(classify(429, null), 'rate_limited');
  assert.equal(classify(422, null), 'validation');
  assert.equal(classify(500, null), 'server');
});

test('switch: a rejection throws with its code, and a 5xx is unknown so callers do not retry blind', async () => {
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, async () => reply(401, { success: false, message: 'Access key not found' }));
  await assert.rejects(s.banks(), (e) => e.code === 'auth' && e.unknown === false);
  const down = makeSwitch({ SWITCH_SERVICE_KEY: 'k' }, async () => reply(503, { success: false, message: 'upstream down' }));
  await assert.rejects(down.getPayout('n_1'), (e) => e.code === 'server' && e.unknown === true);
});

test('switch: the reference uuid is stable across retries and unique per order', () => {
  assert.equal(uuidFor('n_abc'), uuidFor('n_abc'));
  assert.notEqual(uuidFor('n_abc'), uuidFor('n_abd'));
  assert.match(uuidFor('n_abc'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('switch: a pay-in pays the payer, not the configured wallet, when an address is given', async () => {
  const calls = [];
  const s = makeSwitch({ SWITCH_SERVICE_KEY: 'k', SWITCH_WALLET_ADDRESS: '0xabc' }, recorder(ok({
    status: 'AWAITING_DEPOSIT',
    deposit: { amount: 5000, account_number: '0123456789', account_name: 'DOVI', bank_code: '100004', bank_name: 'OPay' },
  }), calls));
  // The order carries the payer's address; the configured one is only the fallback.
  await s.initCharge({ reference: 'n_1', amountKobo: 500000n, walletAddress: '0xpayer' });
  assert.equal(calls[0].body.beneficiary.wallet_address, '0xpayer');
  await s.initCharge({ reference: 'n_2', amountKobo: 500000n });
  assert.equal(calls[1].body.beneficiary.wallet_address, '0xabc', 'no address falls back to config');
});
