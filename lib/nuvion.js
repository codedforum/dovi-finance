'use strict';
/* Nuvion adapter, written against docs.nuvion.co (August 2026 revision of their API).
   Sandbox is api.nuvion.dev, production is api.nuvion.co. Money amounts are the smallest unit. */

const crypto = require('node:crypto');

const BASE_SANDBOX = 'https://api.nuvion.dev';
const BASE_LIVE = 'https://api.nuvion.co';
const DEFAULT_TIMEOUT_MS = 20000;
const BANK_TTL_MS = 6 * 60 * 60 * 1000;

class NuvionError extends Error {
  constructor(code, message, { http = 0, unknown = false, type = null, details = null, retryAfter = null } = {}) {
    super(message || code);
    this.name = 'NuvionError';
    this.code = code;
    this.http = http;
    this.unknown = unknown;
    this.type = type;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

const TRANSFER_STATUS = {
  new: { status: 'pending', reason: 'new' },
  pending: { status: 'pending', reason: 'pending' },
  successful: { status: 'success', reason: null },
  failed: { status: 'failed', reason: 'failed' },
};

function mapTransfer(status, statusReason = null) {
  const m = TRANSFER_STATUS[String(status || '').toLowerCase()];
  if (m) return { status: m.status, raw: String(status || '').toLowerCase(), reason: memReason(statusReason) || m.reason };
  return { status: 'pending', raw: String(status || '').toLowerCase(), reason: memReason(statusReason) || 'unknown' };
}

const memReason = (v) => (v == null ? null : String(v).slice(0, 120));

/* one shape for every card response, so the app never learns two names for the same field */
function cardView(c) {
  const src = c || {};
  const number = src.number == null ? null : String(src.number);
  return {
    id: src.id || src.card_id || null,
    name: src.name || src.card_name || null,
    type: src.type || null,
    status: src.status ? String(src.status).toLowerCase() : null,
    expMonth: src.expiration_month || null,
    expYear: src.expiration_year || null,
    currency: src.currency || null,
    last4: src.last4 || (number ? number.slice(-4) : null),
  };
}

/* their error types are stable, the messages are not */
function classify(http, type) {
  const t = String(type || '');
  if (t === 'error_auth_credentials_invalid') return 'auth';
  if (t === 'error_auth_permission_denied') return 'forbidden';
  if (t === 'error_resource_not_found') return 'not_found';
  if (t === 'error_duplicate_resource') return 'conflict';
  if (t === 'error_operation_invalid_for_state') return 'state';
  if (t === 'error_fx_currency_pair_unsupported') return 'fx_pair';
  if (t === 'error_system_dependency_unavailable') return 'unavailable';
  if (t.startsWith('error_validation')) return 'validation';
  if (http === 401) return 'auth';
  if (http === 403) return 'forbidden';
  if (http === 404) return 'not_found';
  if (http === 409) return 'conflict';
  if (http === 422 || http === 400) return 'validation';
  if (http === 429) return 'rate_limited';
  if (http >= 500) return 'server';
  return 'rejected';
}

function makeNuvion(env = process.env, f = fetch) {
  const key = env.NUVION_API_KEY;
  if (!key) return null;

  const mode = String(env.NUVION_MODE || (env.NUVION_LIVE === '1' ? 'live' : 'sandbox'));
  const live = mode === 'live';
  const base = String(env.NUVION_BASE_URL || (live ? BASE_LIVE : BASE_SANDBOX)).replace(/\/$/, '');
  const timeout = Math.max(3000, Number(env.NUVION_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
  const retries = Math.max(0, Math.min(3, Number(env.NUVION_RETRIES) || 1));
  const webhookSecret = env.NUVION_WEBHOOK_SECRET || null;
  const bankCache = new Map();
  const stats = { calls: 0, errors: 0, lastError: null, lastAt: null };

  async function once(method, path, body, idempotencyKey) {
    stats.calls++;
    let r;
    try {
      r = await f(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json',
          'User-Agent': 'DOVI-Rail/3.0',
          ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey).slice(0, 100) } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined,
      });
    } catch {
      throw new NuvionError('network', 'The Nuvion API could not be reached.', { unknown: true });
    }

    let j = {};
    try { j = await r.json(); } catch { /* an empty body is allowed */ }

    /* `message` is Nuvion's own envelope. A proxy in front of them (and every wrapper we have
       met so far) says `error`, so without the fallback the one string that explains a rejection
       is dropped and the operator only sees "rejected". */
    const reason = j.message || j.error || null;
    if (r.status >= 500) {
      throw new NuvionError('server', String(reason || 'Nuvion had a server problem.').slice(0, 180), { http: r.status, unknown: true, type: j.type || null });
    }
    if (!r.ok || j.status === 'error') {
      const code = classify(r.status, j.type);
      const ra = Number(r.headers && r.headers.get ? r.headers.get('retry-after') : 0) || null;
      const unknown = r.status === 408 || r.status === 409 || r.status === 429;
      throw new NuvionError(code, String(reason || 'Nuvion rejected the request.').slice(0, 200), { http: r.status, unknown, type: j.type || null, details: j.validations || null, retryAfter: ra });
    }
    return j.data === undefined ? j : j.data;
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
    stats.lastError = { code: last.code, type: last.type, message: last.message, at: Date.now() };
    throw last;
  }

  const accountId = env.NUVION_ACCOUNT_ID || null;
  const entityId = env.NUVION_ENTITY_ID || null;

  return {
    id: 'nuvion',
    mode,
    test: !live,
    base,
    accountId,
    entityId,
    stats: () => ({ ...stats }),

    /* the account the payout is debited from */
    sourceAccount() {
      if (!accountId) throw new NuvionError('no_account', 'Set NUVION_ACCOUNT_ID to the NGN account that pays out.', { });
      return accountId;
    },

    async accounts() {
      const d = await call('GET', '/accounts');
      return (Array.isArray(d) ? d : d.accounts || []).map((a) => ({
        id: a.id, currency: a.currency, balance: a.balance == null ? null : Number(a.balance),
        available: a.available == null ? null : Number(a.available), status: a.status || null, entityId: a.entity_id || null,
      }));
    },

    async account(id) {
      const a = await call('GET', '/accounts/' + encodeURIComponent(id));
      return { id: a.id, currency: a.currency, balance: a.balance == null ? null : Number(a.balance), available: a.available == null ? null : Number(a.available), status: a.status || null };
    },

    /* NG returns about 539 banks with 3, 4 or 6 digit codes */
    async banks(country = 'NG') {
      const cc = String(country || 'NG').toUpperCase().slice(0, 2);
      const hit = bankCache.get(cc);
      if (hit && Date.now() - hit.at < BANK_TTL_MS) return hit.list;
      const d = await call('GET', '/bank-codes/' + encodeURIComponent(cc));
      const rows = Array.isArray(d) ? d : [];
      const list = rows.map((b) => ({ code: String(b.bank_code || '').trim(), name: String(b.bank_name || '').trim(), swift: b.swift_bic || null })).filter((b) => b.code && b.name);
      if (list.length) bankCache.set(cc, { at: Date.now(), list });
      return list;
    },

    async createCounterparty({ type = 'individual', nickname, profile }) {
      const body = { type: type === 'business' ? 'business' : 'individual', profile };
      if (nickname) body.nickname = String(nickname).slice(0, 80);
      if (entityId) body.entity_id = entityId;
      const d = await call('POST', '/counterparties', body);
      return { id: d.id, type: d.type, nickname: d.nickname || null, status: d.status || 'active' };
    },

    async createPaymentDetail({ counterpartyId, bankCode, accountNumber, accountHolderName, bankName, currency = 'NGN', country = 'NG', scheme = 'nip' }) {
      const d = await call('POST', '/payment-details', {
        payment_method: 'bank-transfer',
        currency,
        country,
        scheme,
        account_holder_name: String(accountHolderName || '').slice(0, 80),
        counterparty_id: counterpartyId,
        ...(entityId ? { entity_id: entityId } : {}),
        bank_code: String(bankCode),
        account_number: String(accountNumber),
        bank_name: String(bankName || '').slice(0, 80),
      });
      return { id: d.id, scheme: d.scheme || scheme, bankCode: d.bank_code || String(bankCode), accountNumber: d.account_number || String(accountNumber) };
    },

    /* one payout to one bank account. The caller supplies the counterparty and payment detail ids. */
    async payBank({ reference, amountKobo, currency = 'NGN', paymentDetailId, counterpartyId, narration = 'DOVI payout', accountId = null, fxQuoteId = null, meta = null }) {
      const body = {
        account_id: accountId || this.sourceAccount(),
        payment_detail_id: paymentDetailId,
        counterparty_id: counterpartyId,
        amount: Number(amountKobo),
        currency: String(currency).toUpperCase(),
        payment_type: 'bank-transfer',
        narration: String(narration).slice(0, 255),
        unique_reference: String(reference).slice(0, 100),
      };
      if (fxQuoteId) body.fx_quote_id = fxQuoteId;
      if (meta) body.meta = meta;
      const d = await call('POST', '/transfers', body);
      const st = mapTransfer(d.status, d.status_reason);
      return { id: d.id, status: st.status, raw: st.raw, reason: st.reason, fee: d.applicable_fee == null ? null : Number(d.applicable_fee), reference: d.unique_reference || reference };
    },

    async transfer(id) {
      const d = await call('GET', '/transfers/' + encodeURIComponent(id));
      const st = mapTransfer(d.status, d.status_reason);
      return {
        id: d.id, status: st.status, raw: st.raw, reason: st.reason,
        amount: d.amount == null ? null : Number(d.amount), currency: d.currency || null,
        reference: d.unique_reference || null, paymentType: d.payment_type || null,
        providerRef: d.meta && d.meta.provider_reference ? d.meta.provider_reference : null,
        fee: d.applicable_fee == null ? null : Number(d.applicable_fee),
        updated: d.updated || null,
      };
    },

    /* find a transfer by our own reference, used by the webhook path */
    async findByReference(reference) {
      const d = await call('GET', '/transfers?unique_reference=' + encodeURIComponent(String(reference).slice(0, 100)) + '&limit=1');
      const row = (Array.isArray(d) ? d : d.transfers || [])[0];
      if (!row) return null;
      const st = mapTransfer(row.status, row.status_reason);
      return { id: row.id, status: st.status, raw: st.raw, reason: st.reason, reference: row.unique_reference || null };
    },

    async fxQuote({ from, to, amountFrom = null, amountTo = null, accountId = null }) {
      const body = { from_currency: String(from).toUpperCase(), to_currency: String(to).toUpperCase() };
      if (amountFrom != null) body.amount_from = Number(amountFrom);
      else body.amount_to = Number(amountTo);
      if (accountId || this.accountId) body.account_id = accountId || this.accountId;
      const d = await call('POST', '/fx-quotes', body);
      return {
        id: d.id, from: d.from, to: d.to, amountFrom: Number(d.amount_from), amountTo: Number(d.amount_to),
        rate: Number(d.rate), status: d.quote ? d.quote.status : null,
        expiresAt: d.quote ? d.quote.expires_at : null, validFor: d.quote ? d.quote.valid_for : null,
      };
    },

    async fundingSession({ amountKobo, reference, redirectUrl, fundingType = 'open-banking', currency = null, accountId = null, narration = null }) {
      const body = {
        amount: Number(amountKobo),
        account_id: accountId || this.sourceAccount(),
        unique_reference: String(reference).slice(0, 100),
        funding_type: fundingType,
      };
      if (redirectUrl) body.redirect_url = redirectUrl;
      if (currency) body.currency = String(currency).toUpperCase();
      if (narration) body.narration = String(narration).slice(0, 120);
      if (entityId) body.entity_id = entityId;
      const d = await call('POST', '/funding-sessions', body);
      return { id: d.id, status: mapTransfer(d.status, d.status_reason).status, checkoutUrl: d.checkout_url || d.url || null, reference: d.unique_reference || reference };
    },

    /* Cards. The rail issues them against an account that must hold the card's currency, and the
       spending limit is that account's balance rather than a per-card figure. */
    async cards({ accountId = null, limit = 50 } = {}) {
      const q = new URLSearchParams();
      q.set('limit', String(Math.max(1, Math.min(100, Number(limit) || 50))));
      const acct = accountId || this.accountId;
      if (acct) q.set('account_id', String(acct));
      const d = await call('GET', '/cards?' + q.toString());
      const rows = Array.isArray(d) ? d : (Array.isArray(d.data) ? d.data : []);
      return rows.map(cardView).filter((c) => c.id);
    },

    async card(id) {
      const d = await call('GET', '/card-details/' + encodeURIComponent(String(id)));
      const base = cardView(d);
      return {
        ...base,
        number: d.number || null,
        cvv: d.cvv || null,
        firstName: d.first_name || null,
        lastName: d.last_name || null,
        currency: d.currency || base.currency,
      };
    },

    async cardFee({ accountId = null, currency = 'USD' } = {}) {
      const acct = accountId || this.accountId;
      if (!acct) throw new NuvionError('config', 'A card account id is required to read the creation fee.');
      const d = await call('GET', '/card-creation-fee/' + encodeURIComponent(String(acct)) + '?currency=' + encodeURIComponent(String(currency).toUpperCase()));
      return { feeMinor: Number(d.fee) || 0, currency: d.currency || String(currency).toUpperCase() };
    },

    /* creation is not idempotent at the rail: two requests issue two cards and charge two fees */
    async issueCard({ type = 'virtual', accountId = null, name, currency = 'USD', cardholder, entityId = null }) {
      const acct = accountId || this.accountId;
      if (!acct) throw new NuvionError('config', 'A card account id is required to issue a card.');
      const who = cardholder || {};
      if (!who.firstName || !who.lastName || !who.email) throw new NuvionError('validation', 'The cardholder needs a first name, last name and email.');
      const body = {
        account_id: String(acct),
        card_name: String(name).slice(0, 40),
        currency: String(currency).toUpperCase(),
        cardholder: { first_name: String(who.firstName).slice(0, 40), last_name: String(who.lastName).slice(0, 40), email: String(who.email).slice(0, 120) },
      };
      if (who.phone) body.cardholder.phone_number = String(who.phone).slice(0, 20);
      if (entityId || entityId === '') body.entity_id = entityId;
      const path = String(type) === 'disposable' ? '/disposable-cards' : '/virtual-cards';
      const d = await call('POST', path, body);
      return cardView(d);
    },

    async cardFreeze(id) {
      const d = await call('PATCH', '/card-details/' + encodeURIComponent(String(id)) + '/freeze');
      return cardView(d || {});
    },

    async cardUnfreeze(id) {
      const d = await call('PATCH', '/card-details/' + encodeURIComponent(String(id)) + '/unfreeze');
      return cardView(d || {});
    },

    async cardDelete(id) {
      await call('DELETE', '/card-details/' + encodeURIComponent(String(id)));
      return { ok: true };
    },

    async cardTransactions(id, { limit = 20 } = {}) {
      const d = await call('GET', '/card-transactions/' + encodeURIComponent(String(id)) + '?limit=' + String(Math.max(1, Math.min(100, Number(limit) || 20))));
      const rows = Array.isArray(d) ? d : (Array.isArray(d.data) ? d.data : []);
      return rows.map((t) => ({
        id: t.id || null,
        amountMinor: Number(t.amount) || 0,
        currency: t.currency || null,
        merchant: t.merchant || t.description || null,
        status: t.status || null,
        at: t.created_at || t.created || null,
      }));
    },

    async health() {
      const t0 = Date.now();
      try {
        await call('GET', '/accounts', null, { retry: 0 });
        return { ok: true, ms: Date.now() - t0 };
      } catch (e) {
        return { ok: false, ms: Date.now() - t0, code: e.code, type: e.type || null, message: e.message };
      }
    },

    /* signature is HMAC-SHA256 over `${x-nuvion-event-timestamp}.${rawBody}` with the full secret,
       which includes their nv_wsk_ prefix. The header carries a bare lowercase hex digest. */
    verifyWebhook(rawPayload, headers, secretOverride, { now = Date.now(), maxSkewSec = 300 } = {}) {
      const secret = secretOverride || webhookSecret;
      const h = headers || {};
      const sig = h['x-nuvion-event-signature'];
      const ts = h['x-nuvion-event-timestamp'];
      if (!secret || !sig || !ts || !rawPayload) return false;
      const tsNum = Number(ts);
      if (Number.isFinite(tsNum) && tsNum > 0) {
        const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
        if (Math.abs(now - tsMs) > maxSkewSec * 1000) return false;
      }
      const expected = crypto.createHmac('sha256', secret).update(String(ts) + '.' + rawPayload).digest('hex');
      try {
        const a = Buffer.from(String(sig).trim(), 'hex');
        const b = Buffer.from(expected, 'hex');
        return a.length === b.length && crypto.timingSafeEqual(a, b);
      } catch { return false; }
    },
  };
}

module.exports = { makeNuvion, NuvionError, classify, mapTransfer, cardView, BASE_SANDBOX, BASE_LIVE };
