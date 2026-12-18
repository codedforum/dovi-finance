'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { audit } = require('./audit');

const SPEND = new Set([
  '/api/send/prepare',
  '/api/claims/draft',
  '/api/tokens/draft',
  '/api/batches/draft',
  '/api/withdraw/prepare',
  '/api/swap/prepare',
  '/api/naira/sell/prepare',
  '/api/intents/withdraw',
  '/api/v1/payouts/batch',
  '/api/v1/payouts/runs',
  '/api/autopay/prepare',
  '/api/account/unfreeze',
  '/api/v1/keys',
  '/api/agent-keys',
  '/api/bills/prepare',
  '/api/stocks/swap/build',
  '/api/stocks/sell/build',
  '/api/stocks/flash/order',
  '/api/v1/borrow/prepare',
  '/api/v1/cards',
  '/api/v1/treasury/auto-sweep',
  '/api/v1/treasury/auto-sweep/trigger',
  '/api/auth/passkey/remove',
]);
const STEP_MS = 2 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;

function nowOf(ctx) {
  const n = ctx && typeof ctx.now === 'function' ? Number(ctx.now()) : Date.now();
  return Number.isFinite(n) ? n : Date.now();
}

function isSpend(method, pathname) {
  if (method !== 'POST') return false;
  const p = String(pathname || '').split('?')[0];
  if (SPEND.has(p)) return true;
  return (
    /^\/api\/agent\/[^/]+\/approve$/.test(p)
    || /^\/api\/v1\/cards\/[^/]+\/reveal$/.test(p)
    || /^\/api\/v1\/ledger\/pots\/[^/]+\/(?:fund|withdraw|refund|move)$/.test(p)
    || /^\/api\/claims\/[^/]+\/release$/.test(p)
    || /^\/api\/batches\/[^/]+\/release$/.test(p)
  );
}

function badPin(pin) {
  const s = String(pin || '');
  if (!/^\d{4}$/.test(s)) return 'Use a 4 digit PIN.';
  if (/^(\d)\1{3}$/.test(s) || s === '1234' || s === '2580') return 'Pick a PIN that is harder to guess.';
  return null;
}

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex');
}

function same(a, b) {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  if (x.length !== y.length || !x.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function tell(ctx, userId, evt) {
  if (!ctx.notify) return;
  try { ctx.notify(userId, evt); } catch { /* the PIN change still stands */ }
}

function rowOf(ctx, userId) {
  return ctx.db.prepare('SELECT * FROM tx_pins WHERE user_id = ?').get(userId) || null;
}

function status(ctx, user) {
  const row = rowOf(ctx, user.id);
  const now = nowOf(ctx);
  const n = ctx.db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(user.id).n;
  return {
    set: !!row,
    biometric: Number(n) > 0,
    locked: !!(row && row.locked_until && Number(row.locked_until) > now),
  };
}

function issue(ctx, userId) {
  const raw = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  const now = nowOf(ctx);
  ctx.db.prepare('INSERT INTO step_ups (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, userId, now + STEP_MS);
  return raw;
}

function miss(ctx, row) {
  const now = nowOf(ctx);
  const failed = Number(row.failed) + 1;
  const until = failed >= 5 ? now + LOCK_MS : null;
  ctx.db.prepare('UPDATE tx_pins SET failed = ?, locked_until = ? WHERE user_id = ?').run(failed, until, row.user_id);
  if (until) {
    tell(ctx, row.user_id, {
      type: 'system',
      title: 'Your transaction PIN is locked',
      privateTitle: 'Your transaction PIN is locked',
      body: 'Too many wrong tries. Wait a bit, then try again. If this was not you, freeze the account.',
      action: { label: 'Open', href: '/app#account' },
    });
  }
  throw new HttpError(until ? 429 : 401, until ? 'pin_locked' : 'pin_wrong', until ? 'Too many tries. Wait a bit, then try again.' : 'That PIN is not right.');
}

function match(ctx, row, pin) {
  const now = nowOf(ctx);
  if (row.locked_until && Number(row.locked_until) > now) throw new HttpError(429, 'pin_locked', 'Too many tries. Wait a bit, then try again.');
  const parts = String(row.pin_hash).split(':');
  const salt = parts[0];
  const hash = parts[1];
  let ok = false;
  try { ok = !!(salt && hash && same(hashPin(pin, Buffer.from(salt, 'hex')), hash)); } catch { ok = false; }
  if (!ok) miss(ctx, row);
  ctx.db.prepare('UPDATE tx_pins SET failed = 0, locked_until = NULL WHERE user_id = ?').run(row.user_id);
}

function setPin(ctx, { userId, pin, current }) {
  const why = badPin(pin);
  if (why) throw new HttpError(400, 'pin_weak', why);
  const row = rowOf(ctx, userId);
  if (row) {
    if (current == null || current === '') throw new HttpError(400, 'pin_current', 'Enter your current PIN.');
    match(ctx, row, current);
  }
  const salt = crypto.randomBytes(16);
  const stored = salt.toString('hex') + ':' + hashPin(pin, salt);
  const now = nowOf(ctx);
  ctx.db.prepare('INSERT INTO tx_pins (user_id, pin_hash, failed, locked_until, updated_at) VALUES (?, ?, 0, NULL, ?) ON CONFLICT(user_id) DO UPDATE SET pin_hash = excluded.pin_hash, failed = 0, locked_until = NULL, updated_at = excluded.updated_at')
    .run(userId, stored, now);
  audit(ctx.db, { actor: 'user:' + userId, action: row ? 'pin.change' : 'pin.set' });
  if (row) {
    tell(ctx, userId, {
      type: 'system',
      title: 'Your transaction PIN was changed',
      privateTitle: 'Your transaction PIN changed',
      body: 'If this was not you, freeze the account from Account.',
      action: { label: 'Open', href: '/app#account' },
    });
    return { ok: true };
  }
  tell(ctx, userId, {
    type: 'system',
    title: 'Your transaction PIN is on',
    privateTitle: 'Your transaction PIN is on',
    body: 'Sends now ask for this PIN. Face ID or your fingerprint can approve the same step on this device.',
    action: { label: 'Open', href: '/app#account' },
  });
  return { ok: true, stepUp: issue(ctx, userId) };
}

function checkPin(ctx, { userId, pin }) {
  const row = rowOf(ctx, userId);
  if (!row) throw new HttpError(400, 'pin_missing', 'Set a transaction PIN in Account first.');
  match(ctx, row, pin);
  return { stepUp: issue(ctx, userId) };
}

function hasBio(ctx, userId) {
  return Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(userId).n) > 0;
}

function assertSpend(ctx, user, body) {
  if (!user || (!rowOf(ctx, user.id) && !hasBio(ctx, user.id))) return;
  const token = body && body.stepUp;
  if (!token || typeof token !== 'string' || token.length > 80) throw new HttpError(403, 'pin_required', 'Enter your transaction PIN to continue.');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const now = nowOf(ctx);
  const row = ctx.db.prepare('SELECT * FROM step_ups WHERE token_hash = ?').get(tokenHash);
  if (!row || Number(row.user_id) !== Number(user.id) || row.used_at || Number(row.expires_at) <= now) {
    throw new HttpError(403, 'pin_required', 'Enter your transaction PIN to continue.');
  }
  const won = ctx.db.prepare('UPDATE step_ups SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(now, tokenHash);
  if (!Number(won.changes)) throw new HttpError(403, 'pin_required', 'Enter your transaction PIN to continue.');
}

module.exports = { isSpend, status, setPin, checkPin, issue, assertSpend };
