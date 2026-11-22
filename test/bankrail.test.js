'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeBankrail, BankrailError } = require('../lib/bankrail');

function reply(status, body) {
  return async () => ({
    status,
    ok: status >= 200 && status < 300,
    async json() { return body; }
  });
}

test('makeBankrail: configures test and live endpoints', () => {
  assert.equal(makeBankrail({}), null);
  const testClient = makeBankrail({ BANKRAIL_API_KEY: 'test_key_123' });
  assert.equal(testClient.test, true);
  assert.equal(testClient.id, 'bankrail');

  const liveClient = makeBankrail({ BANKRAIL_API_KEY: 'live_key_123', BANKRAIL_LIVE: '1' });
  assert.equal(liveClient.test, false);
});

test('bankrail initCharge: generates providus bank virtual account', async () => {
  let seenUrl = '';
  let seenBody = {};
  const mockFetch = async (url, opts) => {
    seenUrl = url;
    seenBody = JSON.parse(opts.body);
    return {
      status: 200,
      ok: true,
      async json() {
        return {
          success: true,
          data: {
            amountExpected: 50.00,
            accountDetails: {
              bankName: 'Providus Bank',
              accountNumber: '9988776655',
              accountName: 'DOVI SETTLEMENT',
              expiresAt: '2026-11-22T12:00:00Z'
            }
          }
        };
      }
    };
  };

  const client = makeBankrail({ BANKRAIL_API_KEY: 'test_key_123' }, mockFetch);
  const charge = await client.initCharge({
    reference: 'order_123',
    amountKobo: 500000n,
    name: 'Nurudeen',
    email: 'test@dovi.finance'
  });

  assert.equal(seenUrl, 'https://api.bankrail.dev/v1/accounts/virtual-bank-account');
  assert.equal(seenBody.reference, 'order_123');
  assert.equal(seenBody.amount, 5000);
  assert.equal(seenBody.preferredBank, 'Providus Bank');
  assert.equal(charge.account.bankName, 'Providus Bank');
  assert.equal(charge.account.accountNumber, '9988776655');
  assert.equal(charge.amountExpectedKobo, '5000');
});

test('bankrail counterparty resolve and disburse', async () => {
  const mockFetch = async (url, opts) => {
    if (url.includes('/counterparties/resolve')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return { success: true, data: { accountName: 'NURUDEEN OLAWUWO' } };
        }
      };
    }
    if (url.includes('/v1/transfers')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return { success: true, data: { status: 'completed' } };
        }
      };
    }
    return { status: 404, ok: false, async json() { return {}; } };
  };

  const client = makeBankrail({ BANKRAIL_API_KEY: 'test_key_123' }, mockFetch);
  const resolved = await client.resolve({ bank: '101', account: '9988776655' });
  assert.equal(resolved.accountName, 'NURUDEEN OLAWUWO');

  const payout = await client.disburse({
    reference: 'ref_1',
    amountKobo: 1000000n,
    bank: '101',
    account: '9988776655',
    name: 'NURUDEEN OLAWUWO'
  });
  assert.equal(payout.status, 'success');
});

test('bankrail verifyWebhook: HMAC-SHA256 signature verification', () => {
  const client = makeBankrail({ BANKRAIL_API_KEY: 'test_key_123' });
  const secret = 'super_secret_webhook_key';
  const payload = JSON.stringify({ event: 'charge.completed', reference: 'ref_999' });
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');

  assert.equal(client.verifyWebhook(payload, signature, secret), true);
  assert.equal(client.verifyWebhook(payload, 'wrong_signature', secret), false);
  assert.equal(client.verifyWebhook(payload, signature, 'wrong_secret'), false);
});
