'use strict';
const crypto = require('node:crypto');

const BASE_LIVE = 'https://api.monnify.com';
const BASE_TEST = 'https://sandbox.monnify.com';

class ProvidusError extends Error {
  constructor(code, message, { http = 0, unknown = false } = {}) {
    super(message || code);
    this.name = 'ProvidusError';
    this.code = code;
    this.http = http;
    this.unknown = unknown;
  }
}

const naira = (kobo) => (Number(BigInt(kobo)) / 100).toFixed(2);

function makeProvidus(env = process.env, f = fetch) {
  const apiKey = env.PROVIDUS_API_KEY || env.MONNIFY_API_KEY;
  const secretKey = env.PROVIDUS_SECRET_KEY || env.MONNIFY_SECRET_KEY;
  const contractCode = env.PROVIDUS_CONTRACT_CODE || env.MONNIFY_CONTRACT_CODE;

  if (!apiKey || !secretKey) return null;

  const test = !env.PROVIDUS_LIVE || env.PROVIDUS_LIVE === '0' || /^MK_TEST_/.test(String(apiKey));
  const base = test ? BASE_TEST : BASE_LIVE;
  let cachedToken = null;
  let tokenExpiresAt = 0;

  async function getAccessToken() {
    if (cachedToken && Date.now() < tokenExpiresAt - 60000) return cachedToken;
    const authHeader = 'Basic ' + Buffer.from(apiKey + ':' + secretKey).toString('base64');
    const r = await f(base + '/api/v1/auth/login', {
      method: 'POST',
      headers: { Authorization: authHeader }
    });
    const j = await r.json();
    if (!r.ok || !j.requestSuccessful) {
      throw new ProvidusError('auth_failed', 'Providus authentication failed.');
    }
    cachedToken = j.responseBody.accessToken;
    tokenExpiresAt = Date.now() + (j.responseBody.expiresIn || 3600) * 1000;
    return cachedToken;
  }

  async function call(method, path, body) {
    const token = await getAccessToken();
    let r;
    try {
      r = await f(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
      });
    } catch {
      throw new ProvidusError('network', 'Providus rail could not be reached.', { unknown: true });
    }

    let j = {};
    try { j = await r.json(); } catch {}
    if (r.status >= 500) throw new ProvidusError('server', 'Providus server error.', { http: r.status, unknown: true });
    if (!r.ok || j.requestSuccessful === false) {
      throw new ProvidusError('rejected', String(j.responseMessage || 'Providus rejected request.').slice(0, 160), { http: r.status });
    }
    return j.responseBody || {};
  }

  return {
    test,
    id: 'providus',

    async initCharge({ reference, amountKobo, name, email }) {
      const d = await call('POST', '/api/v2/bank-transfer/reserved-accounts', {
        accountReference: reference,
        accountName: name || 'DOVI Client',
        currencyCode: 'NGN',
        contractCode: contractCode || '1234567890',
        customerEmail: email || 'client@dovi.finance',
        customerName: name || 'DOVI Client',
        getAllAvailableBanks: false,
        preferredBanks: ['101']
      });

      const accounts = d.accounts || [];
      const providusAcc = accounts.find((a) => a.bankCode === '101') || accounts[0] || {};
      if (!providusAcc.accountNumber) {
        throw new ProvidusError('no_account', 'Providus did not return an account number.');
      }

      return {
        amountExpectedKobo: amountKobo.toString(),
        account: {
          bankName: 'Providus Bank',
          accountNumber: providusAcc.accountNumber,
          accountName: providusAcc.accountName || 'DOVI SETTLEMENT',
          expiresAt: Date.now() + 30 * 60 * 1000
        }
      };
    },

    async getCharge(reference) {
      const d = await call('GET', '/api/v2/transactions/' + encodeURIComponent(reference));
      const s = String(d.paymentStatus || '').toUpperCase();
      return {
        status: s === 'PAID' ? 'success' : s === 'PENDING' ? 'pending' : 'failed',
        amountPaidKobo: BigInt(Math.round(Number(d.amountPaid || 0) * 100)).toString()
      };
    },

    async resolve({ bank, account }) {
      const d = await call('GET', '/api/v1/disbursements/account/validate?accountNumber=' + encodeURIComponent(account) + '&bankCode=' + encodeURIComponent(bank));
      return {
        accountName: d.accountName || null
      };
    },

    async disburse({ reference, amountKobo, bank, account, name }) {
      const d = await call('POST', '/api/v2/disbursements/single', {
        amount: Number(naira(amountKobo)),
        reference,
        narration: 'DOVI Payout',
        destinationBankCode: bank,
        destinationAccountNumber: account,
        currency: 'NGN',
        sourceAccountNumber: env.PROVIDUS_SOURCE_ACCOUNT || '0000000000'
      });
      const s = String(d.status || '').toUpperCase();
      return {
        status: s === 'SUCCESS' ? 'success' : (['FAILED', 'REVERSED', 'REJECTED', 'CANCELLED'].includes(s) ? 'failed' : 'pending')
      };
    },

    async getPayout(reference) {
      const d = await call('GET', '/api/v2/disbursements/single/summary?reference=' + encodeURIComponent(reference));
      const s = String(d.status || '').toUpperCase();
      return {
        status: s === 'SUCCESS' ? 'success' : (['FAILED', 'REVERSED', 'REJECTED', 'CANCELLED'].includes(s) ? 'failed' : 'pending')
      };
    }
  };
}

module.exports = {
  makeProvidus,
  ProvidusError
};
