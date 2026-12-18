'use strict';
/* Switch (onswitch.xyz) client for the naira leg.
   Pay-ins are an onramp: Switch returns one bank account per order, the payer sends naira to it,
   and the stablecoin is delivered to our wallet. Payouts are an offramp: Switch debits the amount
   from a Switch wallet (or a one-time deposit address) and pays the bank at its quoted rate.
   Sandbox and production share the host and differ only by key. */

const crypto = require('node:crypto');

const BASE = 'https://api.onswitch.xyz';
const DEFAULT_TIMEOUT_MS = 20000;

class SwitchError extends Error {
  constructor(code, message, { http = 0, unknown = false, details = null } = {}) {
    super(message || code);
    this.name = 'SwitchError';
    this.code = code;
    this.http = http;
    this.unknown = unknown;
    this.details = details;
  }
}

/* Switch states a payment, not a rail. COMPLETED is the only success and the three terminal
   failures must never read as pending or a poller will wait forever. */
const PAYMENT_STATUS = {
  COMPLETED: 'success',
  FAILED: 'failed',
  REVERSED: 'failed',
  BLOCKED: 'failed',
  AWAITING_DEPOSIT: 'pending',
  PROCESSING: 'pending',
  SCHEDULED: 'pending',
};

function mapStatus(status) {
  const raw = String(status || '').toUpperCase();
  return { status: PAYMENT_STATUS[raw] || 'pending', raw };
}

function classify(http, message) {
  const m = String(message || '');
  if (http === 401 || http === 403 || /access key/i.test(m)) return 'auth';
  if (http === 404) return 'not_found';
  if (http === 409) return 'conflict';
  if (http === 429) return 'rate_limited';
  if (http === 400 || http === 422) return 'validation';
  if (http >= 500) return 'server';
  return 'rejected';
}

/* The API types reference as a uuid, while our order ids are not uuids. Derive one from the
   reference so a retried call reuses the same idempotency key instead of creating a second payment. */
function uuidFor(reference) {
  const h = crypto.createHash('sha256').update(String(reference)).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-5' + h.slice(13, 16) + '-' + variant + h.slice(17, 20) + '-' + h.slice(20, 32);
}

const nairaNumber = (kobo) => {
  const v = BigInt(amount(kobo));
  const whole = v / 100n;
  const cents = v % 100n;
  return Number(whole.toString() + '.' + cents.toString().padStart(2, '0'));
};

function amount(kobo) {
  if (typeof kobo === 'bigint') return kobo.toString();
  const s = String(kobo == null ? '' : kobo).trim();
  if (!/^\d+$/.test(s)) throw new SwitchError('amount', 'Amount must be integer kobo.');
  return s;
}

const koboFrom = (value) => {
  const n = Number(value);
  if (!isFinite(n) || n < 0) return '0';
  return BigInt(Math.round(n * 100)).toString();
};

function makeSwitch(env = process.env, f = fetch) {
  const key = env.SWITCH_SERVICE_KEY;
  if (!key) return null;

  const mode = String(env.SWITCH_MODE || 'sandbox');
  const live = mode === 'live';
  const base = String(env.SWITCH_BASE_URL || BASE).replace(/\/$/, '');
  const asset = String(env.SWITCH_ASSET || 'base:usdc');
  const country = String(env.SWITCH_COUNTRY || 'NG').toUpperCase();
  const currency = String(env.SWITCH_CURRENCY || 'NGN').toUpperCase();
  const walletId = env.SWITCH_WALLET_ID || null;
  const walletAddress = env.SWITCH_WALLET_ADDRESS || null;
  const holderName = env.SWITCH_HOLDER_NAME || 'DOVI';
  const timeout = Math.max(3000, Number(env.SWITCH_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
  const stats = { calls: 0, errors: 0, lastError: null, lastAt: null };

  async function call(method, path, body) {
    stats.calls++;
    let r;
    try {
      r = await f(base + path, {
        method,
        headers: { 'x-service-key': key, 'Content-Type': 'application/json', 'User-Agent': 'DOVI-Rail/3.0' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined,
      });
    } catch (e) {
      stats.errors++;
      const err = new SwitchError('network', 'Switch could not be reached.', { unknown: true });
      stats.lastError = { code: err.code, message: err.message, at: Date.now() };
      throw err;
    }

    let j = {};
    try { j = await r.json(); } catch { /* an empty body is allowed on some endpoints */ }

    if (!r.ok || j.success === false) {
      const code = classify(r.status, j.message);
      const err = new SwitchError(code, String(j.message || 'Switch rejected the request.').slice(0, 200), {
        http: r.status,
        unknown: r.status >= 500,
        details: j.data || null,
      });
      stats.errors++;
      stats.lastError = { code, message: err.message, at: Date.now() };
      throw err;
    }
    stats.lastAt = Date.now();
    return j.data === undefined ? j : j.data;
  }

  const pair = { asset, country, currency };

  return {
    id: 'switch',
    mode,
    test: !live,
    base,
    asset,
    country,
    currency,
    walletId,
    stats: () => ({ ...stats }),

    /* the quoted rate the payer or payee gets, in local currency per unit of the asset */
    async rate({ direction = 'OFFRAMP' } = {}) {
      const d = await call('POST', direction === 'ONRAMP' ? '/onramp/rate' : '/offramp/rate', pair);
      const rate = Number(d && d.rate);
      if (!(rate > 0)) throw new SwitchError('no_rate', 'Switch returned no usable rate.');
      return { direction, rate };
    },

    /* a priced quote. OFF RAMP takes the amount in the asset, ONRAMP takes it in naira. */
    async quote({ direction = 'OFFRAMP', amountKobo, assetAmount }) {
      const body = { ...pair, channel: 'BANK' };
      if (direction === 'ONRAMP') body.amount = nairaNumber(amountKobo);
      else body.amount = Number(assetAmount);
      const d = await call('POST', direction === 'ONRAMP' ? '/onramp/quote' : '/offramp/quote', body);
      return {
        rate: Number(d && d.rate) || null,
        source: d && d.source ? { amount: Number(d.source.amount), currency: d.source.currency } : null,
        destination: d && d.destination ? { amount: Number(d.destination.amount), currency: d.destination.currency } : null,
      };
    },

    async banks(cc = country) {
      const c = String(cc || country).toUpperCase().slice(0, 2);
      const rows = await call('GET', '/institution?country=' + encodeURIComponent(c) + '&currency=' + encodeURIComponent(currency) + '&channel=BANK');
      const list = (Array.isArray(rows) ? rows : (rows && Array.isArray(rows.institutions) ? rows.institutions : []))
        .map((b) => ({ code: String(b.bank_code || b.code || '').trim(), name: String(b.bank_name || b.name || '').trim() }))
        .filter((b) => b.code && b.name);
      return list;
    },

    async resolve({ bank, account }) {
      const d = await call('POST', '/institution/lookup', {
        country,
        beneficiary: { account_number: String(account), bank_code: String(bank) },
      });
      const name = d && (d.account_name || d.holder_name || (d.beneficiary && d.beneficiary.holder_name));
      return { accountName: name ? String(name) : null };
    },

    /* naira in: one bank account for this order, and the stablecoin arrives in our wallet */
    /* `walletAddress` is the payer's own address and wins over the configured one. Switch opens a
       bank account per order, so without it every payer's stablecoin would land in one DOVI wallet
       and the order would no longer be direct. */
    async initCharge({ reference, amountKobo, walletAddress: toAddress = null }) {
      const paidTo = String(toAddress || walletAddress || '').trim();
      if (!paidTo && !walletId) throw new SwitchError('config', 'SWITCH_WALLET_ADDRESS or SWITCH_WALLET_ID is required for pay-ins.');
      const body = {
        amount: nairaNumber(amountKobo),
        country,
        currency,
        asset,
        channel: 'BANK',
        reference: uuidFor(reference),
        beneficiary: toAddress
          ? { holder_type: 'INDIVIDUAL', holder_name: holderName, wallet_address: paidTo }
          : (walletId ? { wallet: walletId } : { holder_type: 'INDIVIDUAL', holder_name: holderName, wallet_address: paidTo }),
      };
      const d = await call('POST', '/onramp/initiate', body);
      const dep = (d && d.deposit) || {};
      if (!dep.account_number) throw new SwitchError('no_account', 'Switch did not return a deposit account.');
      // 🚨 The answer must echo the amount asked for. An account priced for a different sum is
      // worse than an error, because the payer transfers real naira into it.
      const asked = Number(amountKobo) / 100;
      const echoed = Number(dep.amount == null ? body.amount : dep.amount);
      if (Number.isFinite(echoed) && Math.abs(echoed - asked) > 0.5) {
        throw new SwitchError('amount_mismatch', 'Switch priced ' + echoed + ' naira for a ' + asked + ' naira transfer.');
      }
      return {
        amountExpectedKobo: koboFrom(dep.amount || body.amount),
        account: {
          bankName: dep.bank_name || null,
          bankCode: dep.bank_code || null,
          accountNumber: dep.account_number,
          accountName: dep.account_name || null,
          expiresAt: dep.expires_at ? Date.parse(dep.expires_at) : null,
        },
        rate: Number(d && d.rate) || null,
        reference: (d && d.reference) || body.reference,
      };
    },

    async getCharge(reference) {
      const d = await call('GET', '/payment/status?reference=' + encodeURIComponent(uuidFor(reference)));
      const m = mapStatus(d && d.status);
      const type = String((d && d.type) || '').toUpperCase();
      const srcCur = String((d && d.source && d.source.currency) || '').toUpperCase();
      const dstCur = String((d && d.destination && d.destination.currency) || '').toUpperCase();
      let paid = '0';
      if (srcCur === currency && d && d.source && d.source.amount != null) paid = koboFrom(d.source.amount);
      else if (dstCur === currency && d && d.destination && d.destination.amount != null) paid = koboFrom(d.destination.amount);
      else if (type === 'ONRAMP') paid = koboFrom((d && d.source && d.source.amount != null ? d.source.amount : null) ?? (d && d.amount != null ? d.amount : null) ?? (d && d.destination && d.destination.amount));
      else if (d && d.destination && d.destination.amount != null) paid = koboFrom(d.destination.amount);
      const dstAmt = d && d.destination && d.destination.amount != null ? Number(d.destination.amount) : null;
      const usdcMinor = (dstCur === 'USDC' || (type === 'ONRAMP' && srcCur === currency && dstCur !== currency)) && Number.isFinite(dstAmt) && dstAmt > 0
        ? String(Math.round(dstAmt * 1e6))
        : null;
      return { status: m.status, raw: m.raw, amountPaidKobo: paid, ...(usdcMinor ? { destination: usdcMinor } : {}) };
    },

    /* naira out. With a Switch wallet the amount is debited from it; otherwise Switch returns a
       one-time deposit address that must receive the exact stablecoin amount. */
    async disburse({ reference, amountKobo, bank, account, name }) {
      const body = {
        amount: nairaNumber(amountKobo),
        country,
        currency,
        asset,
        channel: 'BANK',
        reference: uuidFor(reference),
        sender_name: holderName,
        beneficiary: { account_number: String(account), bank_code: String(bank), holder_name: String(name || holderName), holder_type: 'INDIVIDUAL' },
      };
      if (walletId) body.wallet = walletId;
      const d = await call('POST', '/offramp/initiate', body);
      const m = mapStatus(d && d.status);
      const dep = d && d.deposit && d.deposit.address ? {
        address: d.deposit.address,
        amount: Number(d.deposit.amount),
        asset: d.deposit.asset || asset,
        expiresAt: d.deposit.expires_at ? Date.parse(d.deposit.expires_at) : null,
      } : null;
      /* AWAITING_DEPOSIT without a wallet means the treasury still has to send the stablecoin. */
      return {
        status: m.status,
        raw: m.raw,
        reference: (d && d.reference) || body.reference,
        rate: Number(d && d.rate) || null,
        deposit: dep,
        needsDeposit: !!dep,
      };
    },

    async getPayout(reference) {
      const d = await call('GET', '/payment/status?reference=' + encodeURIComponent(uuidFor(reference)));
      const m = mapStatus(d && d.status);
      return { status: m.status, raw: m.raw };
    },

    async coverage({ direction = 'OFFRAMP' } = {}) {
      return call('GET', '/coverage?direction=' + encodeURIComponent(direction) + '&country=' + encodeURIComponent(country) + '&currency=' + encodeURIComponent(currency));
    },

    async health() {
      const t0 = Date.now();
      try {
        await call('GET', '/coverage?direction=OFFRAMP&country=' + encodeURIComponent(country) + '&currency=' + encodeURIComponent(currency));
        return { ok: true, ms: Date.now() - t0 };
      } catch (e) {
        return { ok: false, ms: Date.now() - t0, code: e.code || 'error', message: e.message };
      }
    },
  };
}

module.exports = { makeSwitch, SwitchError, mapStatus, classify, uuidFor };
