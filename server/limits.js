'use strict';
const { MoneyError, parseUsd, formatUsd } = require('./money');

function utcDay(ts = Date.now()) { return new Date(ts).toISOString().slice(0, 10); }

function checkLimits(db, cfg, { userId, amountMicro, firstTimeRecipient = false, now = Date.now() }) {
  let a;
  try { a = typeof amountMicro === 'bigint' ? amountMicro : BigInt(amountMicro); } catch { return { ok: false, reason: 'bad_amount' }; }
  const c = cfg.claim;
  if (a <= 0n) return { ok: false, reason: 'bad_amount' };
  if (a < c.minAmountMicro) return { ok: false, reason: 'below_minimum', message: 'The minimum is ' + formatUsd(c.minAmountMicro) + '.' };
  if (a > c.perClaimCapMicro) return { ok: false, reason: 'above_cap', message: 'The beta limit per payment is ' + formatUsd(c.perClaimCapMicro) + '.' };
  const row = db.prepare('SELECT spent_micro FROM limits_usage WHERE user_id = ? AND day = ?').get(userId, utcDay(now));
  const draftWindow = now - 30 * 60 * 1000;
  const drafts = db.prepare("SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS s FROM claims WHERE sender_user_id = ? AND status = 'draft' AND created_at > ?").get(userId, draftWindow).s;
  const spent = (row ? BigInt(row.spent_micro) : 0n) + BigInt(drafts);
  if (spent + a > c.perUserDayCapMicro) return { ok: false, reason: 'day_cap', message: 'The beta limit per day is ' + formatUsd(c.perUserDayCapMicro) + '.' };
  const locked = db.prepare("SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER) + CAST(fee_micro AS INTEGER)), 0) AS s FROM claims WHERE status IN ('funded', 'expired') OR (status = 'draft' AND created_at > ?)").get(draftWindow).s;
  if (BigInt(locked) + a > c.globalCapMicro) return { ok: false, reason: 'global_cap', message: 'DOVI is at its beta limit for now. Try again soon.' };
  return { ok: true, firstTimeRecipient: !!firstTimeRecipient };
}

function recordSpend(db, userId, amountMicro, ts = Date.now()) {
  const day = utcDay(ts);
  const row = db.prepare('SELECT spent_micro FROM limits_usage WHERE user_id = ? AND day = ?').get(userId, day);
  const next = (row ? BigInt(row.spent_micro) : 0n) + BigInt(amountMicro);
  db.prepare('INSERT INTO limits_usage (user_id, day, spent_micro) VALUES (?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET spent_micro = excluded.spent_micro').run(userId, day, next.toString());
}

module.exports = { checkLimits, recordSpend, utcDay, parseUsd };
