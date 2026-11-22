'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeProvidus, ProvidusError } = require('../lib/providus');

test('makeProvidus: handles credentials and endpoint switching', () => {
  assert.equal(makeProvidus({}), null);
  const testClient = makeProvidus({
    PROVIDUS_API_KEY: 'MK_TEST_abc123',
    PROVIDUS_SECRET_KEY: 'secret_456'
  });
  assert.equal(testClient.test, true);
  assert.equal(testClient.id, 'providus');

  const liveClient = makeProvidus({
    PROVIDUS_API_KEY: 'MK_PROD_abc123',
    PROVIDUS_SECRET_KEY: 'secret_456',
    PROVIDUS_LIVE: '1'
  });
  assert.equal(liveClient.test, false);
});

test('providus: full lifecycle with reserved accounts and disbursement', async () => {
  const mockFetch = async (url, opts) => {
    if (url.includes('/api/v1/auth/login')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            requestSuccessful: true,
            responseBody: { accessToken: 'mock_jwt_token', expiresIn: 3600 }
          };
        }
      };
    }
    if (url.includes('/bank-transfer/reserved-accounts')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            requestSuccessful: true,
            responseBody: {
              accountReference: 'ref_123',
              accounts: [
                { bankCode: '101', bankName: 'Providus Bank', accountNumber: '1234567890', accountName: 'DOVI SETTLEMENT' }
              ]
            }
          };
        }
      };
    }
    if (url.includes('/disbursements/account/validate')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            requestSuccessful: true,
            responseBody: { accountName: 'NURUDEEN OLAWUWO' }
          };
        }
      };
    }
    if (url.includes('/disbursements/single')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            requestSuccessful: true,
            responseBody: { status: 'SUCCESS' }
          };
        }
      };
    }
    return { status: 404, ok: false, async json() { return {}; } };
  };

  const client = makeProvidus({
    PROVIDUS_API_KEY: 'MK_TEST_abc',
    PROVIDUS_SECRET_KEY: 'sec_123'
  }, mockFetch);

  const charge = await client.initCharge({
    reference: 'ref_123',
    amountKobo: 500000n,
    name: 'Nurudeen'
  });
  assert.equal(charge.account.bankName, 'Providus Bank');
  assert.equal(charge.account.accountNumber, '1234567890');

  const resolved = await client.resolve({ bank: '101', account: '1234567890' });
  assert.equal(resolved.accountName, 'NURUDEEN OLAWUWO');

  const disburse = await client.disburse({
    reference: 'ref_123',
    amountKobo: 500000n,
    bank: '101',
    account: '1234567890',
    name: 'Nurudeen'
  });
  assert.equal(disburse.status, 'success');
});
