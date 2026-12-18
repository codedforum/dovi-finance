'use strict';
const crypto = require('node:crypto');

const BASE_LIVE = 'https://api.safehavenmfb.com';
const BASE_TEST = 'https://api.sandbox.safehavenmfb.com';

class BrailsError extends Error {
  constructor(code, message, { http = 0, unknown = false } = {}) {
    super(message || code);
    this.name = 'BrailsError';
    this.code = code;
    this.http = http;
    this.unknown = unknown;
  }
}

const naira = (kobo) => (Number(BigInt(kobo)) / 100).toFixed(2);

const statusMap = (s) => {
  const v = String(s || '').toLowerCase();
  return v === 'completed' || v === 'successful' || v === 'success' || v === 'settled'
    ? 'success'
    : ['processing', 'pending', 'initiated', 'queued', 'in_progress'].includes(v)
      ? 'pending'
      : 'failed';
};

function makeBrails(env = process.env, f = fetch) {
  const clientId = env.BRAILS_CLIENT_ID || env.SAFEHAVEN_CLIENT_ID;
  const apiKey = env.BRAILS_API_KEY || env.SAFEHAVEN_API_KEY;
  const clientAssertion = env.BRAILS_CLIENT_ASSERTION || env.SAFEHAVEN_CLIENT_ASSERTION;

  if (!clientId && !apiKey) return null;

  const test = !env.BRAILS_LIVE || env.BRAILS_LIVE === '0' || /^test_/.test(String(apiKey || clientId));
  const base = test ? BASE_TEST : BASE_LIVE;
  let cachedToken = null;
  let tokenExpiresAt = 0;

  async function getAccessToken() {
    if (cachedToken && Date.now() < tokenExpiresAt - 60000) return cachedToken;
    if (apiKey && !clientAssertion) {
      return apiKey;
    }

    try {
      const sig = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
      const r = await f(base + '/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
          client_assertion: clientAssertion
        }),
        ...(sig ? { signal: sig } : {})
      });
      const j = await r.json();
      if (!r.ok || !j.access_token) {
        throw new BrailsError('auth_failed', 'Brails / Safe Haven authentication failed.');
      }
      cachedToken = j.access_token;
      tokenExpiresAt = Date.now() + (j.expires_in || 3600) * 1000;
      return cachedToken;
    } catch (e) {
      if (e instanceof BrailsError) throw e;
      throw new BrailsError('network', 'Could not authenticate with Brails / Safe Haven.', { unknown: true });
    }
  }

  async function call(method, path, body) {
    const token = await getAccessToken();
    let r;
    try {
      r = await f(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          ClientID: clientId || '',
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
      });
    } catch {
      throw new BrailsError('network', 'Brails / Safe Haven rail could not be reached.', { unknown: true });
    }

    let j = {};
    try { j = await r.json(); } catch {}
    if (r.status >= 500) throw new BrailsError('server', 'Brails / Safe Haven server error.', { http: r.status, unknown: true });
    if (!r.ok || j.statusCode >= 400 || j.status === false) {
      throw new BrailsError('rejected', String(j.message || 'Brails rejected request.').slice(0, 160), { http: r.status });
    }
    return j.data || j.responseBody || j;
  }

  return {
    test,
    id: 'brails',

    async initCharge({ reference, amountKobo, name, email }) {
      const d = await call('POST', '/virtual-accounts', {
        externalReference: reference,
        accountName: name || 'DOVI Client',
        amount: Number(naira(amountKobo)),
        currency: 'NGN',
        customer: { email: email || 'client@dovi.finance', name: name || 'DOVI Client' },
        settlementBank: 'Safe Haven MFB',
        expiresInMinutes: 30
      });

      const acctNumber = d.accountNumber || d.account_number || (d.account && d.account.accountNumber);
      if (!acctNumber) {
        throw new BrailsError('no_account', 'Brails / Safe Haven did not return an account number.');
      }

      return {
        amountExpectedKobo: amountKobo.toString(),
        account: {
          bankName: d.bankName || d.bank_name || 'Safe Haven MFB',
          accountNumber: acctNumber,
          accountName: d.accountName || d.account_name || 'DOVI SETTLEMENT',
          expiresAt: Date.now() + 30 * 60 * 1000
        }
      };
    },

    async getCharge(reference) {
      const d = await call('GET', '/virtual-accounts/' + encodeURIComponent(reference));
      return {
        status: statusMap(d.status),
        amountPaidKobo: BigInt(Math.round(Number(d.amountPaid || d.amount || 0) * 100)).toString()
      };
    },

    async resolve({ bank, account }) {
      const d = await call('POST', '/transfers/name-enquiry', {
        bankCode: bank,
        accountNumber: account
      });
      return {
        accountName: d.accountName || d.account_name || null
      };
    },

    async disburse({ reference, amountKobo, bank, account, name }) {
      const d = await call('POST', '/transfers', {
        amount: Number(naira(amountKobo)),
        reference,
        narration: 'DOVI Payout',
        destinationBankCode: bank,
        destinationAccountNumber: account,
        destinationAccountName: name,
        currency: 'NGN'
      });
      return {
        status: statusMap(d.status || 'pending')
      };
    },

    async getPayout(reference) {
      const d = await call('GET', '/transfers/' + encodeURIComponent(reference));
      return {
        status: statusMap(d.status || d.transactionStatus)
      };
    }
  };
}

module.exports = {
  makeBrails,
  BrailsError,
  statusMap
};
