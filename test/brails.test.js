'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeBrails, BrailsError } = require('../lib/brails');

test('makeBrails: configuration and endpoint selection', () => {
  assert.equal(makeBrails({}), null);
  const testClient = makeBrails({
    BRAILS_CLIENT_ID: 'test_client_id',
    BRAILS_API_KEY: 'test_key'
  });
  assert.equal(testClient.test, true);
  assert.equal(testClient.id, 'brails');

  const liveClient = makeBrails({
    BRAILS_CLIENT_ID: 'live_client_id',
    BRAILS_API_KEY: 'live_key',
    BRAILS_LIVE: '1'
  });
  assert.equal(liveClient.test, false);
});

test('brails: virtual accounts and transfer flows', async () => {
  const mockFetch = async (url, opts) => {
    if (url.includes('/virtual-accounts')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            statusCode: 200,
            data: {
              accountNumber: '5566778899',
              accountName: 'DOVI SETTLEMENT',
              bankName: 'Safe Haven MFB'
            }
          };
        }
      };
    }
    if (url.includes('/transfers/name-enquiry')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            statusCode: 200,
            data: { accountName: 'NURUDEEN OLAWUWO' }
          };
        }
      };
    }
    if (url.includes('/transfers')) {
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            statusCode: 200,
            data: { status: 'completed' }
          };
        }
      };
    }
    return { status: 404, ok: false, async json() { return {}; } };
  };

  const client = makeBrails({
    BRAILS_CLIENT_ID: 'client_1',
    BRAILS_API_KEY: 'api_key_1'
  }, mockFetch);

  const charge = await client.initCharge({
    reference: 'ref_b1',
    amountKobo: 200000n,
    name: 'Nurudeen'
  });
  assert.equal(charge.account.bankName, 'Safe Haven MFB');
  assert.equal(charge.account.accountNumber, '5566778899');

  const resolved = await client.resolve({ bank: '000', account: '5566778899' });
  assert.equal(resolved.accountName, 'NURUDEEN OLAWUWO');

  const disburse = await client.disburse({
    reference: 'ref_b1',
    amountKobo: 200000n,
    bank: '000',
    account: '5566778899',
    name: 'Nurudeen'
  });
  assert.equal(disburse.status, 'success');
});
