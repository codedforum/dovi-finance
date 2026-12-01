'use strict';
/* Developer keys for the v1 API. The secret is shown once, only its SHA-256 digest is stored,
   and every call a key makes is logged so a partner can see what happened. */

const crypto = require('node:crypto');

class ApiKeyError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'ApiKeyError';
    this.code = code;
    this.status = status;
  }
}

const PREFIX = 'dovi_sk_';
const SCOPES = ['read', 'write', 'payouts', 'invoices', 'webhooks'];
const MAX_KEYS = 10;
const LOG_KEEP = 5000;
const LOG_RETURN = 100;
const DAY_MS = 86400000;
const LEGACY_DAYS = 365;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const pathStamp = new WeakMap();

function spanDays(days) {
  if (days == null || days === '') return LEGACY_DAYS;
  const n = Number(days);
  if (!Number.isFinite(n)) return LEGACY_DAYS;
  return Math.max(1, Math.min(730, n || LEGACY_DAYS));
}

/* NULL expires_at is the legacy shape: the key dies 365 days after it was created. */
function effectiveExpiry(row) {
  if (!row) return 0;
  if (row.expires_at != null && row.expires_at !== '') {
    const exp = Number(row.expires_at);
    return Number.isFinite(exp) ? exp : 0;
  }
  const created = Number(row.created_at);
  if (!Number.isFinite(created)) return 0;
  return created + LEGACY_DAYS * DAY_MS;
}

function classify(path) {
  const p = String(path || '');
  if (/^\/api\/v1\/payouts/.test(p)) return 'payouts';
  if (/^\/api\/v1\/invoices/.test(p)) return 'invoices';
  if (/^\/api\/v1\/webhooks/.test(p)) return 'webhooks';
  if (p === '/api/v1' || p.startsWith('/api/v1/')) return 'general';
  return 'denied';
}

const digest = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function mask(token) {
  return token.slice(0, 14) + '...' + token.slice(-4);
}

function normalizeScopes(raw) {
  if (raw == null) return ['*'];
  const list = Array.isArray(raw) ? raw : String(raw).split(/[,\s]+/);
  const clean = [...new Set(list.map((s) => String(s).trim().toLowerCase()).filter((s) => SCOPES.includes(s)))];
  if (!clean.length) throw new ApiKeyError('bad_scopes', 'Choose at least one scope: ' + SCOPES.join(', ') + '.');
  return clean;
}

function create(ctx, { userId, name, scopes = ['*'], days = 365, mode = 'test' }) {
  if (!userId) throw new ApiKeyError('unauthorized', 'User authentication required.', 401);
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (clean.length < 2) throw new ApiKeyError('bad_name', 'Give the key a name of at least two characters.');
  const open = ctx.db.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL').get(userId).n;
  if (open >= MAX_KEYS) throw new ApiKeyError('too_many_keys', 'You can keep up to ' + MAX_KEYS + ' live keys.');
  const span = spanDays(days);
  const kind = mode === 'live' ? 'live' : 'test';
  const token = PREFIX + kind + '_' + crypto.randomBytes(24).toString('hex');
  const t = nowMs(ctx);
  const expiresAt = t + span * DAY_MS;
  const res = ctx.db.prepare(`
    INSERT INTO api_keys (user_id, name, prefix, hash, scopes_json, mode, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, clean, mask(token), digest(token), JSON.stringify(normalizeScopes(scopes)), kind, t, expiresAt);
  return {
    id: Number(res.lastInsertRowid),
    name: clean,
    prefix: mask(token),
    scopes: normalizeScopes(scopes),
    mode: kind,
    createdAt: t,
    expiresAt,
    key: token,
    note: 'Copy this key now. Only its digest is stored, so it is never shown again.',
  };
}

function list(ctx, userId) {
  const rows = ctx.db.prepare('SELECT * FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC').all(userId);
  return rows.map((r) => {
    let scopes = ['*'];
    try { scopes = JSON.parse(r.scopes_json); } catch { /* keep the default */ }
    return {
      id: r.id, name: r.name, prefix: r.prefix, scopes, mode: r.mode,
      requests: Number(r.requests), lastUsedAt: r.last_used_at || null, createdAt: r.created_at,
      expiresAt: effectiveExpiry(r),
    };
  });
}

function revoke(ctx, { userId, id }) {
  const r = ctx.db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(nowMs(ctx), Number(id), userId);
  if (!Number(r.changes)) throw new ApiKeyError('not_found', 'That key was not found.', 404);
  return { id: Number(id), revoked: true };
}

function resolve(ctx, token) {
  const raw = String(token || '');
  if (!raw.startsWith(PREFIX)) return null;
  const row = ctx.db.prepare('SELECT * FROM api_keys WHERE hash = ? AND revoked_at IS NULL').get(digest(raw));
  if (!row) return null;
  if (nowMs(ctx) >= effectiveExpiry(row)) return null;
  let scopes = ['*'];
  try { scopes = JSON.parse(row.scopes_json); } catch { /* keep the default */ }
  ctx.db.prepare('UPDATE api_keys SET last_used_at = ?, requests = requests + 1 WHERE id = ?').run(nowMs(ctx), row.id);
  return { keyId: row.id, userId: row.user_id, scopes, mode: row.mode };
}

/* Resource scopes grant every method on their own prefix only.
   read grants GET and HEAD on other /api/v1 paths. write grants every method there.
   scoped() records the path class so allows() cannot widen a resource scope. */
function allows(scopes, method) {
  if (!Array.isArray(scopes)) return false;
  if (scopes.includes('*')) return true;
  const kind = pathStamp.get(scopes);
  const verb = String(method || '').toUpperCase();
  if (kind === 'payouts' || kind === 'invoices' || kind === 'webhooks') return scopes.includes(kind);
  if (kind === 'denied') return false;
  if (verb === 'GET' || verb === 'HEAD') return scopes.includes('read') || scopes.includes('write');
  return scopes.includes('write');
}

function scoped(key, path) {
  if (!key || !Array.isArray(key.scopes)) return false;
  const kind = classify(path);
  pathStamp.set(key.scopes, kind);
  if (key.scopes.includes('*')) return true;
  if (kind === 'payouts' || kind === 'invoices' || kind === 'webhooks') return key.scopes.includes(kind);
  if (kind === 'general') return key.scopes.includes('read') || key.scopes.includes('write');
  return false;
}

function record(ctx, { keyId, userId, method, path, status, ms }) {
  try {
    ctx.db.prepare('INSERT INTO api_requests (key_id, user_id, method, path, status, ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(keyId || null, userId, String(method).slice(0, 8), String(path).slice(0, 160), Number(status) || 0, Number(ms) || 0, nowMs(ctx));
    const n = ctx.db.prepare('SELECT COUNT(*) AS n FROM api_requests WHERE user_id = ?').get(userId).n;
    if (n > LOG_KEEP) {
      ctx.db.prepare('DELETE FROM api_requests WHERE id IN (SELECT id FROM api_requests WHERE user_id = ? ORDER BY id ASC LIMIT ?)').run(userId, n - LOG_KEEP);
    }
  } catch (e) {
    console.error('[dovi] api log', e && e.message);
  }
}

function requestLog(ctx, userId, { limit = 50 } = {}) {
  const n = Math.max(1, Math.min(LOG_RETURN, Number(limit) || 50));
  return ctx.db.prepare('SELECT method, path, status, ms, created_at FROM api_requests WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(userId, n)
    .map((r) => ({ method: r.method, path: r.path, status: r.status, ms: r.ms, at: r.created_at }));
}

module.exports = { ApiKeyError, PREFIX, SCOPES, MAX_KEYS, create, list, revoke, resolve, allows, scoped, record, requestLog, digest };
