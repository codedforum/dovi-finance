'use strict';
const crypto = require('node:crypto');

const BASE_LIVE = 'https://api.bankrail.co';
const BASE_TEST = 'https://api.bankrail.dev';
const API_VERSION = '2026-02-06';

class BankrailError extends Error {
  constructor(code, message, { http = 0, unknown = false } = {}) {
    super(message || code);
    this.name = 'BankrailError';
    this.code = code;
    this.http = http;
    this.unknown = unknown;
  }
}

const naira = (kobo) => (Number(BigInt(kobo)) / 100).toFixed(2);

const chargeStatus = (s) => {
  const v = String(s || '').toLowerCase();
  return v === 'completed' || v === 'success' || v === 'settled'
    ? 'success'
    : ['processing', 'pending', 'initiated', 'in_progress'].includes(v)
      ? 'pending'
      : 'failed';
};

const payoutStatus = (s) => {
  const v = String(s || '').toLowerCase();
  return v === 'completed' || v === 'success' || v === 'settled'
    ? 'success'
    : ['processing', 'pending', 'initiated', 'in_progress', 'queued'].includes(v)
      ? 'pending'
      : 'failed';
};

function makeBankrail(env = process.env, f = fetch) {
  const key = env.BANKRAIL_API_KEY;
  if (!key) return null;

  const test = !env.BANKRAIL_LIVE || env.BANKRAIL_LIVE === '0' || /^test_/.test(String(key));
  const base = test ? BASE_TEST : BASE_LIVE;

  async function call(method, path, body) {
    let r;
    try {
      r = await f(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + key,
          'X-API-Version': API_VERSION,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
      });
    } catch {
      throw new BankrailError('network', 'Bankrail rail could not be reached.', { unknown: true });
    }

    let j = {};
    try {
      j = await r.json();
    } catch {}

    if (r.status >= 500) {
      throw new BankrailError('server', 'Bankrail rail had a server problem.', { http: r.status, unknown: true });
    }
    if (!r.ok || j.status === 'error' || j.success === false) {
      throw new BankrailError('rejected', String(j.message || 'Bankrail rejected the request.').slice(0, 160), { http: r.status });
    }

    return j.data || j;
  }

  return {
    test,
    id: 'bankrail',

    async initCharge({ reference, amountKobo, name, email, autoComplete = true }) {
      const d = await call('POST', '/v1/accounts/virtual-bank-account', {
        reference,
        amount: Number(naira(amountKobo)),
        currency: 'NGN',
        settlementAsset: 'USDC',
        customer: { name, email },
        preferredBank: 'Providus Bank',
        expiresInMinutes: 30,
        ...(test ? { auto_complete: autoComplete } : {})
      });

      const b = d.accountDetails || d.bankDetails || d;
      const acctNumber = b.accountNumber || b.account_number;
      if (!acctNumber) {
        throw new BankrailError('no_account', 'Bankrail did not return a valid virtual account.');
      }

      return {
        amountExpectedKobo: BigInt(Math.round(Number(d.amountExpected || d.amount || naira(amountKobo)) * 100)).toString(),
        account: {
          bankName: b.bankName || b.bank_name || 'Providus Bank',
          accountNumber: acctNumber,
          accountName: b.accountName || b.account_name || 'DOVI SETTLEMENT',
          expiresAt: b.expiresAt ? Date.parse(b.expiresAt) : Date.now() + 30 * 60 * 1000
        }
      };
    },

    async getCharge(reference) {
      const d = await call('GET', '/v1/transfers/' + encodeURIComponent(reference));
      return {
        status: chargeStatus(d.status),
        amountPaidKobo: BigInt(Math.round(Number(d.amountPaid || d.amount || 0) * 100)).toString()
      };
    },

    async resolve({ bank, account }) {
      const d = await call('POST', '/v1/counterparties/resolve', {
        bankCode: bank,
        accountNumber: account,
        currency: 'NGN'
      });
      return {
        accountName: d.accountName || d.account_name || null
      };
    },

    async disburse({ reference, amountKobo, bank, account, name, email }) {
      const d = await call('POST', '/v1/transfers', {
        reference,
        sourceAsset: 'USDC',
        destinationAsset: 'NGN',
        amount: Number(naira(amountKobo)),
        counterparty: {
          type: 'bank_account',
          bankCode: bank,
          accountNumber: account,
          name,
          email
        },
        narration: 'DOVI Payout'
      });
      return {
        status: payoutStatus(d.status || 'pending')
      };
    },

    async getPayout(reference) {
      const d = await call('GET', '/v1/transfers/' + encodeURIComponent(reference));
      return {
        status: payoutStatus(d.status)
      };
    },

    verifyWebhook(rawPayload, signatureHeader, webhookSecret) {
      if (!signatureHeader || !webhookSecret || !rawPayload) return false;
      const expected = crypto.createHmac('sha256', webhookSecret).update(rawPayload).digest('hex');
      try {
        const sigBuf = Buffer.from(signatureHeader, 'hex');
        const expBuf = Buffer.from(expected, 'hex');
        if (sigBuf.length !== expBuf.length) return false;
        return crypto.timingSafeEqual(sigBuf, expBuf);
      } catch {
        return false;
      }
    }
  };
}

module.exports = {
  makeBankrail,
  BankrailError,
  chargeStatus,
  payoutStatus
};
