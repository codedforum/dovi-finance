'use strict';
/* Rail glue: the payable bank list, the rail limits, a health read and the inbound webhook.
   The webhook is the fast path. The pollers stay as the slow path, so a lost event still settles. */

const crypto = require('node:crypto');
const naira = require('./naira');
const payouts = require('./payouts');
const { bankName } = require('./banks');
const { BANKS } = require('./banks');

class RailError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'RailError';
    this.code = code;
    this.status = status;
  }
}

const BANK_TTL_MS = 24 * 60 * 60 * 1000;
const LIMIT_TTL_MS = 10 * 60 * 1000;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

const kvGet = (ctx, key) => {
  const row = ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get(key);
  if (!row) return null;
  try { return JSON.parse(row.v); } catch { return null; }
};

const kvSet = (ctx, key, value) => {
  ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(value), nowMs(ctx));
};

function railOf(ctx) {
  const r = naira.rail(ctx);
  if (!r) return null;
  const provider = naira.payoutProvider(ctx) || r.provider || null;
  return { ...r, provider, id: provider && provider.id ? provider.id : r.id };
}

/* the codes we may show are the ones the live rail confirms, so nobody picks a bank the rail cannot pay */
async function banks(ctx, { refresh = false } = {}) {
  const r = railOf(ctx);
  const t = nowMs(ctx);
  const cached = kvGet(ctx, 'rail:banks');
  if (r && r.provider && r.provider.banks) {
    if (!refresh && cached && t - cached.at < BANK_TTL_MS && Array.isArray(cached.list) && cached.list.length) {
      return { banks: cached.list, source: 'cache', fetchedAt: cached.at, rail: r.id };
    }
    try {
      const list = await r.provider.banks('NG');
      const byCode = new Map(list.map((b) => [String(b.code), b.name]));
      const merged = BANKS.filter((b) => byCode.has(b.code)).map((b) => ({ code: b.code, name: b.name, words: b.words }));
      const extra = list.filter((b) => !bankName(b.code)).map((b) => ({ code: b.code, name: b.name, words: b.name.toLowerCase() }));
      const out = [...merged, ...extra];
      if (out.length) {
        kvSet(ctx, 'rail:banks', { at: t, list: out });
        return { banks: out, source: 'rail', fetchedAt: t, rail: r.id };
      }
    } catch (e) {
      if (cached && Array.isArray(cached.list) && cached.list.length) {
        return { banks: cached.list, source: 'stale', fetchedAt: cached.at, rail: r.id, error: e && e.code || 'rail_error' };
      }
      if (e && (e.code === 'auth' || e.code === 'forbidden')) throw new RailError('rail_auth', 'The payout rail rejected our key. Check NUVION_API_KEY.', 502);
      return { banks: BANKS, source: 'local', fetchedAt: null, rail: r.id, error: e && e.code || 'rail_error' };
    }
  }
  return { banks: BANKS, source: 'local', fetchedAt: null, rail: r ? r.id : null };
}

async function limits(ctx) {
  const r = railOf(ctx);
  const t = nowMs(ctx);
  const cached = kvGet(ctx, 'rail:limits');
  if (cached && t - cached.at < LIMIT_TTL_MS) return { ...cached.v, source: 'cache', fetchedAt: cached.at };
  const env = ctx.env || {};
  const fallback = {
    minKobo: String(naira.MIN_KOBO),
    perTransferKobo: env.DOVI_RAIL_MAX_KOBO || null,
    perDayKobo: env.DOVI_RAIL_DAY_KOBO || null,
    velocityPerMinute: env.DOVI_RAIL_VELOCITY ? Number(env.DOVI_RAIL_VELOCITY) : null,
  };
  if (!r || !r.provider || !r.provider.limits) return { ...fallback, source: 'config' };
  try {
    const live = await r.provider.limits();
    const v = {
      minKobo: live.minKobo || fallback.minKobo,
      perTransferKobo: live.perTransferKobo || fallback.perTransferKobo,
      perDayKobo: live.perDayKobo || fallback.perDayKobo,
      velocityPerMinute: live.velocityPerMinute || fallback.velocityPerMinute,
    };
    kvSet(ctx, 'rail:limits', { at: t, v });
    return { ...v, source: 'rail', fetchedAt: t };
  } catch (e) {
    return { ...fallback, source: 'config', error: e && e.code || 'rail_error' };
  }
}

/* enforces the limits the rail reports, before any money is drafted */
async function checkLimits(ctx, { totalKobo, itemKobo = null, userId = null }) {
  const l = await limits(ctx);
  const total = BigInt(totalKobo || 0);
  const per = itemKobo == null ? null : BigInt(itemKobo);
  const min = BigInt(l.minKobo || 0);
  if (total > 0n && total < min) throw new RailError('below_rail_minimum', 'The rail minimum is ' + naira.ngnText(min) + '.', 409);
  if (l.perTransferKobo && per != null && per > BigInt(l.perTransferKobo)) {
    throw new RailError('above_rail_transfer', 'One bank transfer can be at most ' + naira.ngnText(BigInt(l.perTransferKobo)) + '.', 409);
  }
  if (l.perTransferKobo && per == null && total > BigInt(l.perTransferKobo)) {
    throw new RailError('above_rail_transfer', 'This rail can move at most ' + naira.ngnText(BigInt(l.perTransferKobo)) + ' per transfer.', 409);
  }
  if (l.perDayKobo && userId) {
    const dayStart = nowMs(ctx) - 24 * 3600 * 1000;
    const used = ctx.db.prepare("SELECT COALESCE(SUM(CAST(ngn_kobo AS INTEGER)), 0) AS n FROM naira_orders WHERE user_id = ? AND side = 'sell' AND created_at > ? AND status IN ('prepared','processing','completed','refunding','refunded')").get(userId, dayStart).n;
    const batchUsed = ctx.db.prepare("SELECT COALESCE(SUM(CAST(total_ngn_kobo AS INTEGER)), 0) AS n FROM payout_runs WHERE user_id = ? AND created_at > ? AND status <> 'cancelled'").get(userId, dayStart).n;
    if (BigInt(used) + BigInt(batchUsed) + total > BigInt(l.perDayKobo)) {
      throw new RailError('rail_day_limit', 'The daily payout limit is ' + naira.ngnText(BigInt(l.perDayKobo)) + ' on this rail.', 429);
    }
  }
  return l;
}

/* a bank account is registered with the rail once. A counterparty is not idempotent, so the ids
   are stored against the bank code and account number. */
async function ensureRecipient(ctx, { bankCode, accountNumber, accountName, bankName, email }) {
  const rail = (ctx.env && ctx.env.DOVI_PAYOUT_PROVIDER) || (ctx.env && ctx.env.DOVI_RAIL_PROVIDER) || 'nuvion';
  const code = String(bankCode || '');
  const account = String(accountNumber || '');
  const found = ctx.db.prepare('SELECT * FROM rail_recipients WHERE rail = ? AND bank_code = ? AND account_number = ?').get(rail, code, account);
  if (found) return { counterpartyId: found.counterparty_id, paymentDetailId: found.payment_detail_id, cached: true };
  const r = railOf(ctx);
  if (!r || !r.provider) throw new RailError('no_rail', 'No payout rail is switched on.', 503);
  if (!r.provider.createCounterparty || !r.provider.createPaymentDetail) throw new RailError('rail_unsupported', 'This rail cannot register a bank account.', 409);

  const name = String(accountName || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Account ' + account.slice(-4);
  const parts = name.split(' ');
  const counter = await r.provider.createCounterparty({
    type: 'individual',
    nickname: name,
    profile: {
      first_name: parts[0] || 'Account',
      last_name: parts.slice(1).join(' ') || parts[0] || 'Holder',
      relationship: 'vendor',
      email: String(email || ((ctx.env && ctx.env.DOVI_NAIRA_EMAIL) || 'naira@dovi.finance')).slice(0, 120),
      address: { line1: 'Not supplied', city: 'Lagos', country: 'NG' },
    },
  });
  const detail = await r.provider.createPaymentDetail({
    counterpartyId: counter.id,
    bankCode: code,
    accountNumber: account,
    accountHolderName: name,
    bankName: bankName || bankNameOf(code) || name,
    currency: 'NGN',
    country: 'NG',
    scheme: 'nip',
  });
  const t = nowMs(ctx);
  ctx.db.prepare('INSERT INTO rail_recipients (rail, bank_code, account_number, account_holder_name, bank_name, counterparty_id, payment_detail_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(rail, bank_code, account_number) DO UPDATE SET counterparty_id = excluded.counterparty_id, payment_detail_id = excluded.payment_detail_id, updated_at = excluded.updated_at')
    .run(rail, code, account, name, bankName || bankNameOf(code) || null, counter.id, detail.id, t, t);
  return { counterpartyId: counter.id, paymentDetailId: detail.id, cached: false };
}

function bankNameOf(code) {
  try { return require('./banks').bankName(code); } catch { return null; }
}

/* one payout, whatever the rail. Nuvion needs the counterparty and payment detail ids. */
async function pay(ctx, provider, { reference, amountKobo, bank, account, name, email, narration }) {
  if (provider.id === 'nuvion' && provider.payBank) {
    const rec = await ensureRecipient(ctx, { bankCode: bank, accountNumber: account, accountName: name, email });
    const out = await provider.payBank({ reference, amountKobo, paymentDetailId: rec.paymentDetailId, counterpartyId: rec.counterpartyId, narration: narration || 'DOVI payout' });
    return { status: out.status, transferId: out.id, raw: out.raw, reason: out.reason };
  }
  return provider.disburse({ reference, amountKobo, bank, account, name, email });
}

/* Nuvion keys transfers by its own id, and knows our reference. Look up by our reference. */
async function payoutStatus(ctx, provider, reference) {
  if (provider.id === 'nuvion' && provider.findByReference) return provider.findByReference(reference);
  return provider.getPayout(reference);
}

async function health(ctx) {
  const r = railOf(ctx);
  const out = {
    rail: r ? r.id : null,
    simulated: r ? !!r.simulated : null,
    configured: !!(r && r.provider),
    checkedAt: nowMs(ctx),
  };
  const bankCache = kvGet(ctx, 'rail:banks');
  out.banks = { cached: bankCache ? bankCache.list.length : 0, fetchedAt: bankCache ? bankCache.at : null };
  if (r && r.provider && r.provider.health) {
    const h = await r.provider.health();
    out.reachable = h.ok;
    out.latencyMs = h.ms;
    if (!h.ok) out.error = h.code || h.message;
    if (r.provider.stats) out.stats = r.provider.stats();
  }
  out.lastEvents = ctx.db.prepare('SELECT event_type, reference, status, received_at FROM rail_events ORDER BY received_at DESC LIMIT 5').all();
  return out;
}

function readEvent(payload) {
  const type = String(payload.type || payload.event || payload.eventType || payload.event_type || '').toLowerCase();
  const data = payload.data || payload.payload || payload;
  const reference = String(
    data.unique_reference || data.uniqueReference || data.reference ||
    data.merchantReference || data.paymentReference || data.transferReference ||
    payload.reference || '',
  ).slice(0, 120);
  const id = String(
    payload.id || payload.eventId || payload.event_id || payload.webhook_id ||
    (type + ':' + (reference || data.id || '') + ':' + (data.status || '')),
  ).slice(0, 120);
  return { id, type, reference, data, transferId: data.id ? String(data.id) : null };
}

/* one place that turns a rail event into a refresh. A duplicate event is ignored by event id. */
async function handleEvent(ctx, { eventId, type, reference, data }) {
  const exists = ctx.db.prepare('SELECT status FROM rail_events WHERE event_id = ?').get(eventId);
  if (exists && exists.status !== 'error') return { duplicate: true, status: exists.status };

  const rail = (ctx.env && ctx.env.DOVI_RAIL_PROVIDER) || (railOf(ctx) && railOf(ctx).id) || 'nuvion';
  if (exists) {
    ctx.db.prepare('UPDATE rail_events SET status = ?, detail = NULL, received_at = ? WHERE event_id = ?').run('received', nowMs(ctx), eventId);
  } else {
    ctx.db.prepare('INSERT INTO rail_events (event_id, rail, event_type, reference, payload_json, status, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(eventId, rail, type || 'unknown', reference || null, JSON.stringify(data).slice(0, 20000), 'received', nowMs(ctx));
  }

  const setStatus = (status, detail) => ctx.db.prepare('UPDATE rail_events SET status = ?, detail = ? WHERE event_id = ?').run(status, detail || null, eventId);

  if (/(inflow|deposit|virtual.?account|collection|credit|payment)/.test(type) && reference) {
    const order = ctx.db.prepare("SELECT id FROM naira_orders WHERE provider_ref = ? AND side = 'buy'").get(reference);
    if (order) {
      try { await naira.refreshByRef(ctx, reference); setStatus('settled', order.id); return { handled: true, kind: 'buy', id: order.id }; }
      catch (e) { setStatus('error', e && e.code || 'refresh_failed'); throw e; }
    }
  }

  if (/(outflow|payout|transfer|disburs|withdraw|refund)/.test(type) && reference) {
    const item = ctx.db.prepare('SELECT id, run_id FROM payout_run_items WHERE provider_ref = ?').get(reference);
    if (item) {
      try { await payouts.refreshByRef(ctx, reference); setStatus('settled', item.id + ':' + item.run_id); return { handled: true, kind: 'payout', id: item.id }; }
      catch (e) { setStatus('error', e && e.code || 'refresh_failed'); throw e; }
    }
    const sell = ctx.db.prepare("SELECT id FROM naira_orders WHERE provider_ref = ? AND side = 'sell'").get(reference);
    if (sell) {
      try { await naira.refreshByRef(ctx, reference); setStatus('settled', sell.id); return { handled: true, kind: 'sell', id: sell.id }; }
      catch (e) { setStatus('error', e && e.code || 'refresh_failed'); throw e; }
    }
  }

  setStatus('ignored');
  return { handled: false };
}

/* receives a raw body, the headers and returns what happened.
   Nuvion signs `${x-nuvion-event-timestamp}.${rawBody}` with the full webhook secret. */
async function inbound(ctx, { raw, headers }) {
  const r = railOf(ctx);
  if (!r || !r.provider) throw new RailError('no_rail', 'No payout rail is switched on.', 503);
  const provider = r.provider;
  const secret = (ctx.env && ctx.env.NUVION_WEBHOOK_SECRET) || null;
  /* fail closed: without a shared secret any stranger could post a completed event */
  if (!secret) throw new RailError('webhook_secret_missing', 'Set NUVION_WEBHOOK_SECRET to accept rail events.', 503);
  const ok = provider.verifyWebhook ? provider.verifyWebhook(raw, headers, secret) : false;
  if (!ok) throw new RailError('bad_signature', 'The webhook signature did not match.', 401);

  let payload;
  try { payload = JSON.parse(raw || '{}'); } catch { throw new RailError('bad_json', 'The webhook body was not valid JSON.'); }
  const ev = readEvent(payload);
  if (!ev.id) throw new RailError('no_event_id', 'The webhook had no event id.', 400);
  const out = await handleEvent(ctx, { eventId: ev.id, type: ev.type, reference: ev.reference, data: ev.data });
  return { ok: true, event: ev.id, type: ev.type, ...out };
}

function events(ctx, { limit = 30 } = {}) {
  return ctx.db.prepare('SELECT event_id, rail, event_type, reference, status, detail, received_at FROM rail_events ORDER BY received_at DESC LIMIT ?')
    .all(Number(limit) || 30)
    .map((e) => ({ id: e.event_id, rail: e.rail, type: e.event_type, reference: e.reference, status: e.status, detail: e.detail, at: e.received_at }));
}

module.exports = { RailError, banks, limits, checkLimits, health, inbound, events, handleEvent, readEvent, ensureRecipient, pay, payoutStatus };
