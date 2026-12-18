'use strict';
const { MoneyError, parseUsd, formatUsd } = require('./money');

function utcDay(ts = Date.now()) { return new Date(ts).toISOString().slice(0, 10); }

function checkLimits(db, cfg, { userId, amountMicro, firstTimeRecipient = false, now = Date.now(), excludeIntent = null, forGift = false }) {
  let a;
  try { a = typeof amountMicro === 'bigint' ? amountMicro : BigInt(amountMicro); } catch { return { ok: false, reason: 'bad_amount' }; }
  const c = cfg.claim;
  if (a <= 0n) return { ok: false, reason: 'bad_amount' };
  if (!forGift && a < c.minAmountMicro) return { ok: false, reason: 'below_minimum', message: 'The minimum is ' + formatUsd(c.minAmountMicro) + '.' };
  const ov = db.prepare('SELECT per_claim_micro, per_day_micro FROM user_limits WHERE user_id = ?').get(userId);
  const perClaimCap = ov && ov.per_claim_micro != null ? BigInt(ov.per_claim_micro) : c.perClaimCapMicro;
  const perDayCap = ov && ov.per_day_micro != null ? BigInt(ov.per_day_micro) : c.perUserDayCapMicro;
  if (!forGift && a > perClaimCap) return { ok: false, reason: 'above_cap', message: 'The limit per payment on your account is ' + formatUsd(perClaimCap) + '.' };
  const row = db.prepare('SELECT spent_micro FROM limits_usage WHERE user_id = ? AND day = ?').get(userId, utcDay(now));
  const draftWindow = now - 30 * 60 * 1000;
  const drafts = db.prepare("SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS s FROM claims WHERE sender_user_id = ? AND status = 'draft' AND created_at > ?").get(userId, draftWindow).s;
  /* A direct send has no draft row, so preparing one writes an intent row that is counted here. The
     caller passes that row's id back as excludeIntent, because the amount being measured is already
     one of the pending rows. */
  const intents = db.prepare('SELECT COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS s FROM send_intents WHERE user_id = ? AND created_at > ? AND id != ?').get(userId, draftWindow, excludeIntent || '').s;
  const giftDrafts = db.prepare("SELECT COALESCE(SUM(CAST(gift_usd_micro AS INTEGER)), 0) AS s FROM token_claims WHERE sender_user_id = ? AND is_gift = 1 AND status = 'draft' AND created_at > ?").get(userId, draftWindow).s;
  const spent = (row ? BigInt(row.spent_micro) : 0n) + BigInt(drafts) + BigInt(intents) + BigInt(giftDrafts);
  if (spent + a > perDayCap) return { ok: false, reason: 'day_cap', message: 'The limit per day on your account is ' + formatUsd(perDayCap) + '.' };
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

class LimitError extends Error {
  constructor(code, message, status = 403) {
    super(message || code);
    this.name = 'LimitError';
    this.code = code;
    this.status = status;
  }
}

function parseMinKycTier(raw) {
  if (raw == null) return 1;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return 1;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

function checkFiatPayoutAccess(db, env, userId, amountKobo = 0n) {
  if (!userId) throw new LimitError('unauthorized', 'User authentication required.', 401);
  const e = env || {};
  const row = db.prepare('SELECT kyc_tier FROM users WHERE id = ?').get(userId);
  const tier = row && row.kyc_tier != null && Number.isFinite(Number(row.kyc_tier)) ? Number(row.kyc_tier) : 0;
  const isProd = e.DOVI_ENV === 'production';
  const kycRequired = isProd || e.DOVI_KYC_REQUIRED_PAYOUT !== '0';
  if (kycRequired) {
    const minTier = parseMinKycTier(e.DOVI_KYC_MIN_TIER_PAYOUT);
    if (tier < minTier) {
      throw new LimitError('kyc_required', 'Complete identity verification (Tier ' + minTier + ') before making bank payouts.', 403);
    }
  }
  let kobo = 0n;
  if (amountKobo != null && amountKobo !== '') {
    try { kobo = typeof amountKobo === 'bigint' ? amountKobo : BigInt(amountKobo); } catch {
      throw new LimitError('bad_amount', 'Invalid payout amount.', 400);
    }
  }
  const tierCapKey = 'DOVI_TIER' + tier + '_PAYOUT_MAX_KOBO';
  const capRaw = e[tierCapKey];
  if (capRaw && /^\d+$/.test(String(capRaw)) && kobo > BigInt(capRaw)) {
    throw new LimitError('kyc_tier_cap', 'Verify to a higher tier to unlock larger bank payouts.', 403);
  }
  return { tier };
}

module.exports = { checkLimits, recordSpend, utcDay, parseUsd, LimitError, checkFiatPayoutAccess };
