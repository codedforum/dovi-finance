'use strict';
/* Locked rate quotes. A partner asks for a quote, gets a rate that holds for fifteen minutes,
   and the order that consumes it is priced at exactly that rate. */

const { randomBytes } = require('node:crypto');
const { ngnQuote } = require('./fx');

class RateError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'RateError';
    this.code = code;
    this.status = status;
  }
}

const TTL_MINUTES = 15;
const MAX_TTL_MINUTES = 60;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newId = () => 'rq_' + randomBytes(7).toString('hex');

async function live(ctx) {
  const fx = await ngnQuote(ctx);
  if (!fx.available) throw new RateError('rate_unavailable', 'The naira rate is not available right now. Try again in a moment.', 503);
  return {
    pair: 'USD/NGN',
    rate: fx.rate,
    rateMilli: Math.round(fx.rate * 1000),
    source: fx.source,
    updatedAt: fx.updatedAt,
    stale: !!fx.stale,
    indicative: true,
  };
}

function shape(row) {
  return {
    id: row.id, pair: row.pair, side: row.side, rateMilli: Number(row.rate_milli),
    rate: Number(row.rate_milli) / 1000, feeBps: row.fee_bps,
    amountKobo: row.amount_kobo, amountMicro: row.amount_micro,
    expiresAt: row.expires_at, usedAt: row.used_at || null, createdAt: row.created_at,
  };
}

async function create(ctx, { userId = null, side = 'sell', amountKobo = null, amountMicro = null, ttlMinutes = TTL_MINUTES }) {
  const dir = side === 'buy' ? 'buy' : 'sell';
  const fx = await live(ctx);
  const ttl = Math.max(1, Math.min(MAX_TTL_MINUTES, Number(ttlMinutes) || TTL_MINUTES));
  const id = newId();
  const t = nowMs(ctx);
  ctx.db.prepare(`
    INSERT INTO rate_quotes (id, user_id, pair, side, rate_milli, fee_bps, amount_kobo, amount_micro, expires_at, created_at)
    VALUES (?, ?, 'USD/NGN', ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, dir, String(fx.rateMilli), Number(require('./naira').FEE_BPS), amountKobo == null ? null : String(amountKobo), amountMicro == null ? null : String(amountMicro), t + ttl * 60000, t);
  const row = ctx.db.prepare('SELECT * FROM rate_quotes WHERE id = ?').get(id);
  return { ...shape(row), ttlMinutes: ttl };
}

/* a quote is single use, so two orders can never share one locked rate */
function consume(ctx, { userId, quoteId, side = null }) {
  const row = ctx.db.prepare('SELECT * FROM rate_quotes WHERE id = ?').get(String(quoteId || ''));
  if (!row) throw new RateError('quote_not_found', 'That rate quote was not found.', 404);
  if (row.user_id != null && userId != null && row.user_id !== userId) throw new RateError('quote_not_yours', 'That rate quote belongs to another account.', 403);
  if (row.used_at) throw new RateError('quote_used', 'That rate quote has already been used.', 409);
  if (nowMs(ctx) > row.expires_at) throw new RateError('quote_expired', 'That rate quote has expired. Ask for a new one.', 409);
  if (side && row.side !== side) throw new RateError('quote_side', 'That rate quote was issued for a different direction.', 409);
  const won = ctx.db.prepare('UPDATE rate_quotes SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowMs(ctx), row.id);
  if (!Number(won.changes)) throw new RateError('quote_used', 'That rate quote has already been used.', 409);
  return shape({ ...row, used_at: nowMs(ctx) });
}

function list(ctx, userId, { limit = 20 } = {}) {
  return ctx.db.prepare('SELECT * FROM rate_quotes WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, Math.max(1, Math.min(50, Number(limit) || 20))).map(shape);
}

module.exports = { RateError, TTL_MINUTES, live, create, consume, list };
