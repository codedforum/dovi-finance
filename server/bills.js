'use strict';
/* Paying a bill with USDC.

   The pattern is Pocket's best idea and it does not need a bank rail: the person pays USDC to
   DOVI's treasury on Base, we confirm the transfer on chain, and the bill is delivered through a
   licensed aggregator. Airtime, data, TV and electricity, one flow.

   Nothing is enabled until three things exist (VTPASS_API_KEY, VTPASS_SECRET_KEY,
   DOVI_BILLS_TREASURY), and `configured()` says so out loud rather than failing at payment time.
   The price in USDC comes from the live parallel rate, never a constant. */
const crypto = require('node:crypto');
const { encodeFunctionData, parseAbi } = require('viem');
// The shared ERC20_ABI is read-only (balances, allowance, approve); a bill payment needs a
// transfer, so the one function is declared here rather than widening a shared ABI.
const TRANSFER_ABI = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);
const { recordActivity } = require('./activity');
const { audit } = require('./audit');
const { ngnQuote } = require('./fx');
const { tx } = require('./db');
const { getAddress: userAddress } = require('./identity');

// Live and sandbox are different hosts, and the keys differ per environment, so the base is
// config, not a constant. VTPass wants public-key on GET and secret-key on POST.
const LIVE_BASE = 'https://vtpass.com/api';
const SANDBOX_BASE = 'https://sandbox.vtpass.com/api';
const CATEGORIES = ['airtime', 'data', 'tv', 'electricity'];
const ERR = (code, message, status = 400) => { const e = new Error(message || code); e.code = code; e.status = status; return e; };

function cfgOf(ctx) { return (ctx.cfg && ctx.cfg.bills) || {}; }
function baseUrl(ctx) {
  const c = cfgOf(ctx);
  const b = String(c.base || '').trim();
  return b || LIVE_BASE;
}
function configured(ctx) {
  const c = cfgOf(ctx);
  // A GET needs the public key, a POST needs the secret key, so both are required.
  return !!(c.apiKey && c.secretKey && c.publicKey && c.treasury);
}
function assertReady(ctx) {
  if (!configured(ctx)) throw ERR('bills_off', 'Bills are not switched on yet.', 503);
}
function headers(ctx, method) {
  const c = cfgOf(ctx);
  const h = { 'api-key': c.apiKey, 'content-type': 'application/json' };
  // Documented split: GET reads with the public key, POST spends with the secret key.
  if (String(method || 'GET').toUpperCase() === 'GET') h['public-key'] = c.publicKey;
  else h['secret-key'] = c.secretKey;
  return h;
}

async function call(ctx, path, init, { timeoutMs = 15000 } = {}) {
  const f = ctx.fetch || fetch;
  const method = String((init && init.method) || 'GET').toUpperCase();
  const r = await f(baseUrl(ctx) + path, Object.assign({}, init || {}, { headers: headers(ctx, method), signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined }));
  const text = await (typeof r.text === 'function' ? r.text() : JSON.stringify(await r.json()));
  let j = null;
  try { j = JSON.parse(text); } catch (e) { j = null; }
  if (!r.ok) throw ERR('vtpass_http', 'The bill provider answered ' + r.status + '.', 502);
  if (!j) throw ERR('vtpass_body', 'The bill provider sent an unreadable answer.', 502);
  return j;
}

// Catalog is provider data and rarely changes: cached per process for ten minutes.
const cache = new Map();
const TTL = 10 * 60 * 1000;

async function services(ctx, category) {
  const key = 'svc:' + category;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const j = await call(ctx, '/services?identifier=' + encodeURIComponent(category), { method: 'GET' });
  const rows = (Array.isArray(j && j.content) ? j.content : [])
    .map((s) => ({ id: String(s.serviceID || s.identifier || ''), name: String(s.name || s.serviceID || '') }))
    .filter((s) => s.id);
  cache.set(key, { at: Date.now(), v: rows });
  return rows;
}

async function variations(ctx, serviceId) {
  const key = 'var:' + serviceId;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.v;
  const j = await call(ctx, '/service-variations?serviceID=' + encodeURIComponent(serviceId), { method: 'GET' });
  const rows = (Array.isArray(j && j.content && j.content.variations) ? j.content.variations : [])
    .map((v) => ({ code: String(v.variation_code || v.code || ''), name: String(v.name || ''), amountNgn: v.variation_amount == null ? null : Number(v.variation_amount) }))
    .filter((v) => v.code);
  cache.set(key, { at: Date.now(), v: rows });
  return rows;
}

/** Everything the picker needs, in one call. */
async function catalog(ctx) {
  if (!configured(ctx)) return { enabled: false, categories: [] };
  const out = [];
  for (const c of CATEGORIES) {
    try {
      const list = await services(ctx, c);
      out.push({ category: c, services: list });
    } catch (e) { out.push({ category: c, services: [], error: e.code || 'failed' }); }
  }
  return { enabled: true, categories: out };
}

/**
 * Price a bill in USDC. Naira price is what the provider charges; the USDC amount uses the live
 * parallel rate, and the fee is the same one percent with the same floor as a claim.
 */
async function quote(ctx, { serviceId, amountNgn }) {
  assertReady(ctx);
  const ngn = Number(amountNgn);
  if (!(ngn > 0)) throw ERR('bad_amount', 'Enter the amount in naira.');
  if (ngn < 50) throw ERR('below_minimum', 'The minimum bill is 50 naira.');
  if (ngn > 500000) throw ERR('above_cap', 'The maximum bill is 500,000 naira.');
  const fx = await ngnQuote(ctx);
  if (!fx.available) throw ERR('rate_unavailable', 'The naira rate is not available right now.', 503);
  // USDC micro = naira / rate, rounded up, so the treasury is never short.
  const micro = BigInt(Math.ceil((ngn / fx.rate) * 1e6));
  const c = ctx.cfg.claim;
  let fee = (micro * BigInt(c.feeBps)) / 10000n;
  if (fee < BigInt(c.feeMinMicro)) fee = BigInt(c.feeMinMicro);
  const maxFee = (micro * BigInt(c.maxFeeBps)) / 10000n;
  if (fee > maxFee) fee = maxFee;
  return { serviceId, ngn, rate: fx.rate, basis: fx.basis, source: fx.source, usdcMicro: micro.toString(), feeMicro: fee.toString(), totalMicro: (micro + fee).toString() };
}

/** The transaction that pays the treasury, ready to sign. */
async function prepare(ctx, { userId, billersCode, serviceId, variationCode, amountNgn, phone }) {
  assertReady(ctx);
  const q = await quote(ctx, { serviceId, amountNgn });
  const code = String(billersCode || '').trim();
  if (!code) throw ERR('need_billers_code', 'Enter the meter, smartcard or phone number.');
  const c = cfgOf(ctx);
  const ref = 'bill_' + crypto.randomUUID().replace(/-/g, '');
  ctx.db.prepare(`INSERT INTO bill_orders (id, user_id, service_id, variation_code, billers_code, phone, amount_ngn, usdc_micro, fee_micro, rate, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?, 'draft', ?, ?)`).run(ref, userId, q.serviceId, String(variationCode || ''), code, String(phone || ''), String(q.ngn), q.usdcMicro, q.feeMicro, String(q.rate), Date.now(), Date.now());
  const tx = { to: ctx.cfg.base.usdc, value: '0', data: encodeFunctionData({ abi: TRANSFER_ABI, functionName: 'transfer', args: [c.treasury, BigInt(q.totalMicro)] }), label: 'Pay bill' };
  return { ref, quote: q, tx, treasury: c.treasury };
}

/**
 * Confirm the on-chain payment, then deliver the bill. The chain check is the gate: a delivery
 * is never attempted against a transaction that did not pay the treasury the right amount.
 */
async function confirm(ctx, { userId, ref, txHash }) {
  assertReady(ctx);
  const row = ctx.db.prepare('SELECT * FROM bill_orders WHERE id = ? AND user_id = ?').get(String(ref), userId);
  if (!row) throw ERR('not_found', 'That bill was not found.', 404);
  if (row.status === 'delivered') return { ok: true, ref, status: 'delivered', already: true };
  if (!txHash) throw ERR('need_tx', 'The payment transaction is missing.');
  const c = cfgOf(ctx);
  const reader = (ctx.reader && typeof ctx.reader.getTransfer === 'function') ? ctx.reader : ctx.chain;
  const rawFound = await reader.getTransfer(String(txHash));
  if (rawFound && !Array.isArray(rawFound) && rawFound.status !== 'success') {
    throw ERR('not_paid', 'That transaction is not confirmed on Base yet.', 409);
  }
  const list = Array.isArray(rawFound) ? rawFound : ((rawFound && rawFound.transfers) || []);
  const payer = userAddress(ctx.db, userId, 'base');
  if (!payer) throw ERR('no_wallet', 'Connect your wallet first.', 409);
  const paid = list.find((t) => t.to && t.to.toLowerCase() === c.treasury.toLowerCase()
    && t.token && String(t.token).toLowerCase() === ctx.cfg.base.usdc.toLowerCase()
    && t.from && String(t.from).toLowerCase() === String(payer).toLowerCase()
    && BigInt(t.value) >= BigInt(row.usdc_micro) + BigInt(row.fee_micro));
  if (!paid) throw ERR('not_paid', 'That transaction did not pay the bill to the treasury.', 409);

  const hashLower = String(txHash).toLowerCase();
  const consumed = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
  if (consumed && !(consumed.kind === 'bill' && consumed.ref === ref)) {
    throw ERR('mismatch', 'That transaction already settled another operation.', 409);
  }
  let wonChanges = 0;
  tx(ctx.db, () => {
    const won = ctx.db.prepare("UPDATE bill_orders SET status = 'paid', tx_hash = ?, updated_at = ? WHERE id = ? AND status = 'draft'").run(String(txHash), Date.now(), ref);
    wonChanges = Number(won.changes);
    if (!wonChanges) return;
    const ins = ctx.db.prepare('INSERT OR IGNORE INTO consumed_transfers (tx_hash, kind, ref, created_at) VALUES (?, ?, ?, ?)').run(hashLower, 'bill', ref, Date.now());
    if (!Number(ins.changes)) {
      const existing = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
      if (!existing || existing.kind !== 'bill' || existing.ref !== ref) {
        throw ERR('mismatch', 'That transaction already settled another operation.', 409);
      }
    }
  });
  if (!wonChanges) return { ok: true, ref, status: ctx.db.prepare('SELECT status FROM bill_orders WHERE id = ?').get(ref).status };

  let delivered = null;
  try {
    delivered = await call(ctx, '/pay', {
      method: 'POST',
      body: JSON.stringify({
        request_id: ref,
        serviceID: row.service_id,
        billersCode: row.billers_code,
        variation_code: row.variation_code || undefined,
        amount: Number(row.amount_ngn),
        phone: row.phone || row.billers_code,
      }),
    });
  } catch (e) {
    ctx.db.prepare("UPDATE bill_orders SET status = 'paid_pending_delivery', updated_at = ? WHERE id = ?").run(Date.now(), ref);
    audit(ctx.db, { actor: 'user:' + userId, action: 'bill.delivery_failed', subject: ref, data: { error: String(e.code || e.message).slice(0, 120) } });
    throw ERR('delivery_pending', 'The payment went through and the bill is being delivered. Check again in a minute.', 202);
  }

  const ok = String((delivered && delivered.code) || '') === '000';
  ctx.db.prepare('UPDATE bill_orders SET status = ?, response = ?, updated_at = ? WHERE id = ?')
    .run(ok ? 'delivered' : 'paid_pending_delivery', JSON.stringify(delivered).slice(0, 4000), Date.now(), ref);
  if (ok) recordActivity(ctx.db, { userId, kind: 'bill', ref, counterparty: row.service_id, amountText: Number(row.amount_ngn).toFixed(0) + ' NGN', now: Date.now() });
  return { ok, ref, status: ok ? 'delivered' : 'paid_pending_delivery', tokens: (delivered && delivered.token) || null };
}

/* ---------------------------------------------------------------------------------------------
   The provider calls back. It signs nothing, so a callback is a claim, not a fact: the order has to
   already exist, and the USDC that was already counted as paid is what stands. A callback may only
   change the delivery outcome, and `reversed` is always an escalation, because a reversal means the
   bill did not land after all. A callback for a draft is recorded, never promoted.
   --------------------------------------------------------------------------------------------- */

const DELIVERED = new Set(['delivered', 'success', 'successful', 'completed']);
const REVERSED = new Set(['reversed', 'reversal', 'refunded', 'refund']);
const MAX_REFUND_ATTEMPTS = 8;

async function webhook(ctx, payload) {
  const reqId = String((payload && (payload.requestId || (payload.data && payload.data.requestId))) || '').trim();
  const t = (payload && payload.data && payload.data.content && payload.data.content.transactions) || {};
  const status = String(t.status || '').toLowerCase();
  const raw = JSON.stringify(payload || {}).slice(0, 4000);
  const at = Date.now();

  if (!reqId) { audit(ctx.db, { actor: 'vtpass', action: 'bill.webhook_no_ref', data: { raw: raw.slice(0, 200) } }); return { handled: false, reason: 'no_request_id' }; }
  const row = ctx.db.prepare('SELECT * FROM bill_orders WHERE id = ?').get(reqId);
  if (!row) { audit(ctx.db, { actor: 'vtpass', action: 'bill.webhook_unknown', subject: reqId }); return { handled: false, reason: 'unknown_order' }; }

  // An order that was never paid cannot have been delivered; keep the callback so it is visible.
  if (row.status === 'draft' || row.status === 'cancelled') {
    ctx.db.prepare('UPDATE bill_orders SET response = ?, webhook_at = ?, updated_at = ? WHERE id = ?').run(raw, at, at, reqId);
    return { handled: false, reason: 'not_paid', status: row.status };
  }

  // What the provider says it charged. A mismatch is worth seeing, but the reference is the key.
  const charged = Number(t.total_amount == null ? NaN : t.total_amount);
  const mismatch = Number.isFinite(charged) && Math.abs(charged - Number(row.amount_ngn)) > 1;

  if (REVERSED.has(status)) {
    // VTPass callbacks are unsigned; verify reversal server-side via authenticated /requery before refunding USDC.
    let verified = false;
    if (configured(ctx)) {
      try {
        const rq = await call(ctx, '/requery', { method: 'POST', body: JSON.stringify({ request_id: reqId }) });
        const rs = String((rq && rq.content && rq.content.transactions && rq.content.transactions.status) || '').toLowerCase();
        verified = REVERSED.has(rs);
      } catch { verified = false; }
    }
    if (!verified) {
      audit(ctx.db, { actor: 'vtpass', action: 'bill.webhook_unverified', subject: reqId, data: { claimed: status } });
      return { handled: false, reason: 'requery_unverified' };
    }
    // Idempotent: a repeat callback must not queue a second refund.
    const won = ctx.db.prepare(`UPDATE bill_orders SET status = 'reversed', response = ?, webhook_at = ?,
      refund_state = COALESCE(refund_state, 'queued'), updated_at = ? WHERE id = ? AND status <> 'reversed'`).run(raw, at, at, reqId);
    if (Number(won.changes)) audit(ctx.db, { actor: 'vtpass', action: 'bill.reversed', subject: reqId, data: { amountNgn: row.amount_ngn, mismatch } });
    await refund(ctx, reqId).catch(() => {});
    return { handled: true, status: 'reversed', refund: true };
  }

  if (DELIVERED.has(status)) {
    // VTPass callbacks are unsigned, so a "delivered" claim is only written once the authenticated
    // /requery agrees. Without that, anyone could hide a failed bill by marking it delivered.
    let verified = false;
    if (configured(ctx)) {
      try {
        const rq = await call(ctx, '/requery', { method: 'POST', body: JSON.stringify({ request_id: reqId }) });
        const rs = String((rq && rq.content && rq.content.transactions && rq.content.transactions.status) || '').toLowerCase();
        verified = DELIVERED.has(rs);
      } catch { verified = false; }
    }
    if (!verified) {
      audit(ctx.db, { actor: 'vtpass', action: 'bill.webhook_unverified', subject: reqId, data: { claimed: status } });
      ctx.db.prepare('UPDATE bill_orders SET response = ?, webhook_at = ?, updated_at = ? WHERE id = ?').run(raw, at, at, reqId);
      return { handled: false, reason: 'requery_unverified' };
    }
    ctx.db.prepare("UPDATE bill_orders SET status = 'delivered', response = ?, webhook_at = ?, updated_at = ? WHERE id = ? AND status <> 'delivered'").run(raw, at, at, reqId);
    return { handled: true, status: 'delivered' };
  }

  // Pending and anything unrecognised: keep it, change nothing.
  ctx.db.prepare('UPDATE bill_orders SET response = ?, webhook_at = ?, updated_at = ? WHERE id = ?').run(raw, at, at, reqId);
  return { handled: true, status: status || 'unknown' };
}

/* Give the USDC back, from the treasury to the person's own address. The claim on the row is taken
   before the transfer so two callers cannot both send, and a failure returns it to the queue rather
   than losing it. The one narrow gap left is a confirmed transfer whose bookkeeping then fails; the
   transaction hash is written the moment it exists to keep that window small. */
async function refund(ctx, id) {
  const row = ctx.db.prepare('SELECT * FROM bill_orders WHERE id = ?').get(String(id));
  if (!row || row.refund_state !== 'queued') return null;
  const at = Date.now();
  const give = (state, extra = {}) => ctx.db.prepare('UPDATE bill_orders SET refund_state = ?, refund_error = ?, refund_tx = COALESCE(?, refund_tx), updated_at = ? WHERE id = ?')
    .run(state, extra.error || null, extra.tx || null, at, row.id);

  if (Number(row.refund_attempts) >= MAX_REFUND_ATTEMPTS) { give('failed', { error: row.refund_error || 'too many attempts' }); return null; }

  const addr = require('./identity').getAddress(ctx.db, row.user_id, 'base');
  if (!addr) { give('queued', { error: 'no_wallet' }); return null; }
  if (!ctx.executor || typeof ctx.executor.sendUsdc !== 'function') { give('queued', { error: 'no_executor' }); return null; }

  const won = ctx.db.prepare("UPDATE bill_orders SET refund_state = 'sending', refund_attempts = refund_attempts + 1, updated_at = ? WHERE id = ? AND refund_state = 'queued'").run(at, row.id);
  if (!Number(won.changes)) return null;

  const amount = (BigInt(row.usdc_micro) + BigInt(row.fee_micro)).toString();
  try {
    const out = await ctx.executor.sendUsdc({ to: addr, amountMicro: amount });
    give('sent', { tx: out && out.txHash });
    recordActivity(ctx.db, { userId: row.user_id, kind: 'bill', ref: row.id, counterparty: 'refund', amountText: Number(row.amount_ngn).toFixed(0) + ' NGN', now: Date.now() });
    audit(ctx.db, { actor: 'system', action: 'bill.refunded', subject: row.id, data: { tx: out && out.txHash, amount } });
    return { txHash: out && out.txHash };
  } catch (e) {
    const again = Number(row.refund_attempts) + 1 >= MAX_REFUND_ATTEMPTS ? 'failed' : 'queued';
    give(again, { error: String(e.code || e.message).slice(0, 160) });
    return null;
  }
}

/** Retry anything a reversal left behind, on the normal sweep. */
async function refundsDue(ctx, limit = 5) {
  if (!configured(ctx)) return 0;
  const rows = ctx.db.prepare("SELECT id FROM bill_orders WHERE refund_state = 'queued' AND refund_attempts < ? ORDER BY updated_at LIMIT ?").all(MAX_REFUND_ATTEMPTS, limit);
  for (const r of rows) await refund(ctx, r.id).catch(() => {});
  return rows.length;
}

function listFor(ctx, userId) {
  return ctx.db.prepare('SELECT id, service_id, billers_code, amount_ngn, usdc_micro, status, refund_state, refund_tx, created_at FROM bill_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20').all(userId)
    .map((r) => ({ ref: r.id, serviceId: r.service_id, billersCode: r.billers_code, ngn: Number(r.amount_ngn), usdcMicro: r.usdc_micro, status: r.status, refund: r.refund_state, refundTx: r.refund_tx, createdAt: r.created_at }));
}

module.exports = { configured, catalog, services, variations, quote, prepare, confirm, webhook, refund, refundsDue, listFor, baseUrl, CATEGORIES, TRANSFER_ABI, LIVE_BASE, SANDBOX_BASE };
