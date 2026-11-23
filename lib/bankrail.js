'use strict';
const crypto = require('node:crypto');

const BASE_LIVE = 'https://api.bankrail.co';
const BASE_TEST = 'https://api.bankrail.dev';
const API_VERSION = '2026-02-06';
const DEFAULT_TIMEOUT_MS = 15000;
const BANK_TTL_MS = 6 * 60 * 60 * 1000;

class BankrailError extends Error {
  constructor(code, message, { http = 0, unknown = false, retryAfter = null } = {}) {
    super(message || code);
    this.name = 'BankrailError';
    this.code = code;
    this.http = http;
    this.unknown = unknown;
    this.retryAfter = retryAfter;
  }
}

const naira = (kobo) => (Number(BigInt(kobo)) / 100).toFixed(2);
const coin = (v) => BigInt(Math.round(Number(v || 0) * 100)).toString();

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

function classify(http) {
  if (http === 401) return 'auth';
  if (http === 403) return 'forbidden';
  if (http === 404) return 'not_found';
  if (http === 409) return 'conflict';
  if (http === 422 || http === 400) return 'validation';
  if (http === 429) return 'rate_limited';
  if (http >= 500) return 'server';
  return 'rejected';
}

function makeBankrail(env = process.env, f = fetch) {
  const key = env.BANKRAIL_API_KEY;
  if (!key) return null;

  const test = !env.BANKRAIL_LIVE || env.BANKRAIL_LIVE === '0' || /^test_/.test(String(key));
  const base = String(env.BANKRAIL_BASE_URL || (test ? BASE_TEST : BASE_LIVE)).replace(/\/$/, '');
  const timeout = Math.max(3000, Number(env.BANKRAIL_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
  const retries = Math.max(0, Math.min(3, Number(env.BANKRAIL_RETRIES) || 1));
  const webhookSecret = env.BANKRAIL_WEBHOOK_SECRET || null;
  const bankCache = { at: 0, list: null };
  const stats = { calls: 0, errors: 0, lastError: null, lastAt: null };

  async function once(method, path, body, idempotencyKey) {
    stats.calls++;
    let r;
    try {
      r = await f(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + key,
          'X-API-Version': API_VERSION,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey).slice(0, 80) } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined,
      });
    } catch {
      throw new BankrailError('network', 'The Bankrail rail could not be reached.', { unknown: true });
    }

    let j = {};
    try { j = await r.json(); } catch { /* an empty body is allowed */ }

    if (r.status >= 500) throw new BankrailError('server', 'The Bankrail rail had a server problem.', { http: r.status, unknown: true });
    if (!r.ok || j.status === 'error' || j.success === false) {
      const code = classify(r.status);
      const message = String(j.message || j.error || 'The Bankrail rail rejected the request.').slice(0, 180);
      const ra = Number(r.headers && r.headers.get ? r.headers.get('retry-after') : 0) || null;
      throw new BankrailError(code, message, { http: r.status, retryAfter: ra });
    }
    return j.data || j;
  }

  async function call(method, path, body, { idempotencyKey = null, retry = null } = {}) {
    const tries = retry == null ? (method === 'GET' ? retries : 0) : retry;
    let last;
    for (let i = 0; i <= tries; i++) {
      try {
        const out = await once(method, path, body, idempotencyKey);
        stats.lastAt = Date.now();
        return out;
      } catch (e) {
        last = e;
        const retryable = e.code === 'network' || e.code === 'server' || e.code === 'rate_limited';
        if (!retryable || i === tries) break;
        await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      }
    }
    stats.errors++;
    stats.lastError = { code: last.code, message: last.message, at: Date.now() };
    throw last;
  }

  return {
    test,
    id: 'bankrail',
    base,
    stats: () => ({ ...stats }),

    async initCharge({ reference, amountKobo, name, email, autoComplete = true }) {
      const d = await call('POST', '/v1/accounts/virtual-bank-account', {
        reference,
        amount: Number(naira(amountKobo)),
        currency: 'NGN',
        settlementAsset: 'USDC',
        customer: { name, email },
        preferredBank: 'Providus Bank',
        expiresInMinutes: 30,
        ...(test ? { auto_complete: autoComplete } : {}),
      }, { idempotencyKey: reference });

      const b = d.accountDetails || d.bankDetails || d;
      const acctNumber = b.accountNumber || b.account_number;
      if (!acctNumber) throw new BankrailError('no_account', 'The Bankrail rail did not return a virtual account.');

      return {
        amountExpectedKobo: BigInt(Math.round(Number(d.amountExpected || d.amount || naira(amountKobo)) * 100)).toString(),
        account: {
          bankName: b.bankName || b.bank_name || 'Providus Bank',
          accountNumber: acctNumber,
          accountName: b.accountName || b.account_name || 'DOVI SETTLEMENT',
          expiresAt: b.expiresAt ? Date.parse(b.expiresAt) : Date.now() + 30 * 60 * 1000,
        },
      };
    },

    async getCharge(reference) {
      const d = await call('GET', '/v1/transfers/' + encodeURIComponent(reference));
      return {
        status: chargeStatus(d.status),
        amountPaidKobo: coin(d.amountPaid || d.amount || 0),
        feeKobo: d.fee ? coin(d.fee) : null,
        reason: d.failureReason || d.reason || null,
        updatedAt: d.updatedAt ? Date.parse(d.updatedAt) : null,
      };
    },

    async resolve({ bank, account }) {
      const d = await call('POST', '/v1/counterparties/resolve', {
        bankCode: String(bank),
        accountNumber: String(account),
        currency: 'NGN',
      }, { idempotencyKey: 'resolve_' + bank + '_' + account });
      const name = d.accountName || d.account_name || null;
      if (!name) throw new BankrailError('no_name', 'The Bankrail rail did not find that account name.');
      return { accountName: name, bankCode: d.bankCode || String(bank), accountNumber: d.accountNumber || String(account) };
    },

    async disburse({ reference, amountKobo, bank, account, name, email }) {
      const d = await call('POST', '/v1/transfers', {
        reference,
        sourceAsset: 'USDC',
        destinationAsset: 'NGN',
        amount: Number(naira(amountKobo)),
        counterparty: { type: 'bank_account', bankCode: String(bank), accountNumber: String(account), name, email },
        narration: 'DOVI Payout',
      }, { idempotencyKey: reference });
      return { status: payoutStatus(d.status || 'pending'), reference: d.reference || reference };
    },

    async getPayout(reference) {
      const d = await call('GET', '/v1/transfers/' + encodeURIComponent(reference));
      return {
        status: payoutStatus(d.status),
        amountKobo: d.amount ? coin(d.amount) : null,
        feeKobo: d.fee ? coin(d.fee) : null,
        reason: d.failureReason || d.reason || null,
        updatedAt: d.updatedAt ? Date.parse(d.updatedAt) : null,
      };
    },

    /* bank codes the rail can actually pay. Cached in memory, the caller caches it on disk. */
    async banks() {
      const now = Date.now();
      if (bankCache.list && now - bankCache.at < BANK_TTL_MS) return bankCache.list;
      const d = await call('GET', '/v1/banks');
      const rows = Array.isArray(d) ? d : (d.banks || d.data || []);
      const list = rows.map((b) => ({ code: String(b.code || b.bankCode || b.cbnCode || ''), name: String(b.name || b.bankName || '').trim() })).filter((b) => b.code && b.name);
      if (!list.length) throw new BankrailError('no_banks', 'The Bankrail rail returned an empty bank list.');
      bankCache.at = now;
      bankCache.list = list;
      return list;
    },

    async limits() {
      const d = await call('GET', '/v1/limits');
      const pick = (v) => (v == null ? null : coin(v));
      return {
        minKobo: pick(d.minAmount || d.minimum),
        perTransferKobo: pick(d.maxAmount || d.maxPerTransfer || d.perTransfer),
        perDayKobo: pick(d.dailyLimit || d.maxPerDay || d.perDay),
        velocityPerMinute: d.velocityPerMinute == null ? null : Number(d.velocityPerMinute),
      };
    },

    async health() {
      const t0 = Date.now();
      try {
        await call('GET', '/v1/health', null, { retry: 0 });
        return { ok: true, ms: Date.now() - t0 };
      } catch (e) {
        return { ok: false, ms: Date.now() - t0, code: e.code, message: e.message };
      }
    },

    verifyWebhook(rawPayload, signatureHeader, secretOverride) {
      const secret = secretOverride || webhookSecret;
      if (!signatureHeader || !secret || !rawPayload) return false;
      const header = String(signatureHeader).trim().replace(/^sha256=/i, '');
      const expected = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
      const candidates = [header];
      const parts = header.split('.');
      if (parts.length === 2) candidates.push(parts[1]);
      for (const c of candidates) {
        try {
          const sigBuf = Buffer.from(c, /^[0-9a-f]+$/i.test(c) ? 'hex' : 'base64');
          const expBuf = Buffer.from(expected, 'hex');
          if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) return true;
        } catch { /* try the next shape */ }
      }
      return false;
    },
  };
}

module.exports = { makeBankrail, BankrailError, chargeStatus, payoutStatus, classify, API_VERSION, BASE_LIVE, BASE_TEST };
