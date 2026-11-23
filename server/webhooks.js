'use strict';
/* Signed webhooks with a durable outbox. Every event is written before the first attempt,
   retried on a fixed backoff schedule, and every attempt is kept so a receiver can audit it. */

const crypto = require('node:crypto');

class WebhookError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'WebhookError';
    this.code = code;
    this.status = status;
  }
}

const MAX_ENDPOINTS = 5;
const MAX_ATTEMPTS = 5;
const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600];
const AUTO_DISABLE_AFTER = 10;
const TIMEOUT_MS = 6000;
const nowMs = (ctx) => (ctx && ctx.now ? ctx.now() : Date.now());

function generateSecret() {
  return 'whsec_' + crypto.randomBytes(24).toString('hex');
}

function generateSignature(secret, rawPayload, timestamp) {
  const ts = timestamp || Math.floor(Date.now() / 1000);
  const data = 't=' + ts + '.' + rawPayload;
  const hmac = crypto.createHmac('sha256', secret).update(data).digest('hex');
  return 't=' + ts + ',v1=' + hmac;
}

function verifySignature(secret, header, rawPayload, toleranceSeconds = 300, currentTimestampSec = null) {
  if (!header || !secret || typeof rawPayload !== 'string') return false;

  const parts = String(header).split(',');
  let timestamp = null;
  let signature = null;

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't') timestamp = parseInt(v, 10);
    if (k === 'v1') signature = v;
  }

  if (!timestamp || !signature || isNaN(timestamp)) return false;

  const nowSec = currentTimestampSec != null ? currentTimestampSec : Math.floor(Date.now() / 1000);
  if (toleranceSeconds > 0 && Math.abs(nowSec - timestamp) > toleranceSeconds) return false;

  const expectedData = 't=' + timestamp + '.' + rawPayload;
  const expectedHmac = crypto.createHmac('sha256', secret).update(expectedData).digest('hex');

  try {
    const sigBuf = Buffer.from(signature, 'hex');
    const expBuf = Buffer.from(expectedHmac, 'hex');
    if (sigBuf.length !== expBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}

function parseEvents(raw) {
  try {
    const v = JSON.parse(raw || '["*"]');
    return Array.isArray(v) && v.length ? v.map(String) : ['*'];
  } catch { return ['*']; }
}

function registerEndpoint(ctx, { userId, url, events = ['*'] }) {
  if (!url || !/^https:\/\/[a-z0-9.-]+/i.test(url)) {
    throw new WebhookError('invalid_url', 'Provide a secure HTTPS webhook endpoint URL.');
  }

  const openCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM webhook_endpoints WHERE user_id = ? AND active = 1').get(userId).c;
  if (openCount >= MAX_ENDPOINTS) {
    throw new WebhookError('too_many_endpoints', 'Maximum ' + MAX_ENDPOINTS + ' webhook endpoints allowed.');
  }

  const eventsArray = Array.isArray(events) && events.length ? events.map(String).slice(0, 40) : ['*'];
  const secret = generateSecret();
  const t = nowMs(ctx);

  const res = ctx.db.prepare(`
    INSERT INTO webhook_endpoints (user_id, url, secret, events_json, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
  `).run(userId, url, secret, JSON.stringify(eventsArray), t, t);

  return {
    id: res.lastInsertRowid,
    url,
    secret,
    events: eventsArray,
    active: true,
    createdAt: t,
  };
}

function listEndpoints(ctx, userId) {
  const rows = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE user_id = ? AND (active = 1 OR disabled_at IS NOT NULL) ORDER BY id DESC').all(userId);
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    secret: r.secret,
    events: parseEvents(r.events_json),
    active: !!r.active && !r.disabled_at,
    disabledAt: r.disabled_at || null,
    lastStatus: r.last_status || null,
    lastError: r.last_error || null,
    consecutiveFailures: Number(r.consecutive_failures || 0),
    createdAt: r.created_at,
  }));
}

function deleteEndpoint(ctx, { userId, id }) {
  const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ? AND user_id = ?').get(id, userId);
  if (!ep) throw new WebhookError('not_found', 'Webhook endpoint not found.', 404);

  ctx.db.prepare('UPDATE webhook_endpoints SET active = 0, updated_at = ? WHERE id = ?').run(nowMs(ctx), id);
  return { id, deleted: true };
}

function rotateSecret(ctx, { userId, id }) {
  const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ? AND user_id = ?').get(id, userId);
  if (!ep) throw new WebhookError('not_found', 'Webhook endpoint not found.', 404);
  const secret = generateSecret();
  ctx.db.prepare('UPDATE webhook_endpoints SET secret = ?, updated_at = ? WHERE id = ?').run(secret, nowMs(ctx), id);
  return { id, secret };
}

function setEndpointActive(ctx, { userId, id, active }) {
  const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ? AND user_id = ?').get(id, userId);
  if (!ep) throw new WebhookError('not_found', 'Webhook endpoint not found.', 404);
  ctx.db.prepare('UPDATE webhook_endpoints SET active = ?, disabled_at = NULL, consecutive_failures = 0, updated_at = ? WHERE id = ?')
    .run(active ? 1 : 0, nowMs(ctx), id);
  return listEndpoints(ctx, userId).find((e) => e.id === Number(id));
}

function matches(events, eventType) {
  if (events.includes('*')) return true;
  if (events.includes(eventType)) return true;
  const head = eventType.split('.')[0];
  return events.includes(head + '.*');
}

function enqueue(ctx, ep, eventType, data, eventId) {
  const id = 'whd_' + crypto.randomBytes(8).toString('hex');
  const t = nowMs(ctx);
  const envelope = { id, event: eventType, createdAt: t, data };
  const raw = JSON.stringify(envelope);
  const nowSec = Math.floor(t / 1000);
  const signature = generateSignature(ep.secret, raw, nowSec);
  ctx.db.prepare(`
    INSERT OR IGNORE INTO webhook_deliveries (id, endpoint_id, event_type, payload_json, signature, status, attempts, next_attempt_at, event_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)
  `).run(id, ep.id, eventType, raw, signature, t, eventId || id, t);
  const row = eventId
    ? ctx.db.prepare('SELECT * FROM webhook_deliveries WHERE endpoint_id = ? AND event_id = ?').get(ep.id, eventId)
    : ctx.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id);
  return row || null;
}

async function attempt(ctx, delivery, ep) {
  const f = ctx.fetch || fetch;
  const attempts = Number(delivery.attempts) + 1;
  const started = Date.now();
  let statusCode = 0;
  let error = null;
  let ok = false;
  try {
    const res = await f(ep.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Dovi-Signature': delivery.signature,
        'X-Dovi-Delivery': delivery.id,
        'X-Dovi-Event': delivery.event_type,
        'User-Agent': 'DOVI-Webhook-Dispatcher/2.0',
      },
      body: delivery.payload_json,
      signal: AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
    });
    statusCode = Number(res.status) || 0;
    ok = statusCode >= 200 && statusCode < 300;
    if (!ok) error = 'http_' + statusCode;
  } catch (e) {
    error = String((e && e.message) || 'network_error').slice(0, 160);
  }

  const duration = Date.now() - started;
  const t = nowMs(ctx);
  const exhausted = !ok && attempts >= MAX_ATTEMPTS;
  const next = ok || exhausted ? null : t + BACKOFF_SECONDS[Math.min(attempts - 1, BACKOFF_SECONDS.length - 1)] * 1000;
  const status = ok ? 'delivered' : exhausted ? 'exhausted' : 'failed';

  ctx.db.prepare(`
    UPDATE webhook_deliveries SET status = ?, response_code = ?, attempts = ?, last_attempt_at = ?, next_attempt_at = ? WHERE id = ?
  `).run(status, statusCode, attempts, t, next, delivery.id);

  ctx.db.prepare('INSERT INTO webhook_attempts (delivery_id, attempt, status_code, error, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(delivery.id, attempts, statusCode, error, duration, t);

  const failures = ok ? 0 : Number(ep.consecutive_failures || 0) + 1;
  ctx.db.prepare('UPDATE webhook_endpoints SET last_status = ?, last_error = ?, consecutive_failures = ?, disabled_at = ?, updated_at = ? WHERE id = ?')
    .run(status, error, failures, failures >= AUTO_DISABLE_AFTER ? t : null, t, ep.id);

  return { deliveryId: delivery.id, endpointId: ep.id, status, statusCode, attempts, error, nextAttemptAt: next };
}

async function dispatchWebhook(ctx, { userId, eventType, data, eventId = null }) {
  const endpoints = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE user_id = ? AND active = 1 AND disabled_at IS NULL').all(userId);
  if (!endpoints.length) return [];

  const results = [];
  for (const ep of endpoints) {
    if (!matches(parseEvents(ep.events_json), eventType)) continue;
    const delivery = enqueue(ctx, ep, eventType, data, eventId);
    if (!delivery) continue;
    if (delivery.status === 'delivered' || delivery.status === 'exhausted') {
      results.push({ deliveryId: delivery.id, endpointId: ep.id, status: delivery.status, statusCode: delivery.response_code || 0 });
      continue;
    }
    results.push(await attempt(ctx, delivery, ep));
  }
  return results;
}

/* the outbox worker. It only picks rows that are due, so a long backoff costs nothing. */
async function tick(ctx) {
  const due = ctx.db.prepare(`
    SELECT d.* FROM webhook_deliveries d
    JOIN webhook_endpoints e ON e.id = d.endpoint_id
    WHERE d.status IN ('pending', 'failed') AND e.active = 1 AND e.disabled_at IS NULL
      AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= ?)
    ORDER BY d.next_attempt_at LIMIT 20
  `).all(nowMs(ctx));
  const out = [];
  for (const delivery of due) {
    const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ?').get(delivery.endpoint_id);
    if (!ep) continue;
    out.push(await attempt(ctx, delivery, ep));
  }
  return out;
}

function deliveries(ctx, userId, { limit = 50, endpointId = null } = {}) {
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  const rows = endpointId
    ? ctx.db.prepare(`
        SELECT d.*, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
        WHERE e.user_id = ? AND d.endpoint_id = ? ORDER BY d.created_at DESC LIMIT ?
      `).all(userId, endpointId, n)
    : ctx.db.prepare(`
        SELECT d.*, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
        WHERE e.user_id = ? ORDER BY d.created_at DESC LIMIT ?
      `).all(userId, n);
  return rows.map((r) => ({
    id: r.id, endpointId: r.endpoint_id, url: r.url, event: r.event_type, status: r.status,
    attempts: Number(r.attempts), responseCode: r.response_code, nextAttemptAt: r.next_attempt_at || null,
    createdAt: r.created_at, lastAttemptAt: r.last_attempt_at || null,
  }));
}

function deliveryDetail(ctx, userId, deliveryId) {
  const row = ctx.db.prepare(`
    SELECT d.*, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
    WHERE d.id = ? AND e.user_id = ?
  `).get(deliveryId, userId);
  if (!row) throw new WebhookError('not_found', 'That delivery was not found.', 404);
  const attempts = ctx.db.prepare('SELECT attempt, status_code, error, duration_ms, created_at FROM webhook_attempts WHERE delivery_id = ? ORDER BY attempt').all(deliveryId);
  return {
    id: row.id, endpointId: row.endpoint_id, url: row.url, event: row.event_type, status: row.status,
    attempts: attempts.map((a) => ({ attempt: a.attempt, statusCode: a.status_code, error: a.error, durationMs: a.duration_ms, at: a.created_at })),
    payload: row.payload_json, signature: row.signature, createdAt: row.created_at,
  };
}

async function replay(ctx, { userId, deliveryId }) {
  const row = ctx.db.prepare(`
    SELECT d.* FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
    WHERE d.id = ? AND e.user_id = ?
  `).get(deliveryId, userId);
  if (!row) throw new WebhookError('not_found', 'That delivery was not found.', 404);
  const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ?').get(row.endpoint_id);
  if (!ep || !ep.active) throw new WebhookError('endpoint_off', 'That endpoint is switched off.', 409);
  ctx.db.prepare("UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = ?, attempts = 0 WHERE id = ?").run(nowMs(ctx), deliveryId);
  return attempt(ctx, { ...row, attempts: 0, status: 'pending' }, ep);
}

async function testPing(ctx, { userId, endpointId }) {
  const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ? AND user_id = ? AND active = 1').get(endpointId, userId);
  if (!ep) throw new WebhookError('not_found', 'Webhook endpoint not found.', 404);
  const delivery = enqueue(ctx, ep, 'endpoint.test', { ok: true, message: 'DOVI test event' }, null);
  return attempt(ctx, delivery, ep);
}

module.exports = {
  WebhookError, MAX_ENDPOINTS, MAX_ATTEMPTS, BACKOFF_SECONDS,
  generateSecret, generateSignature, verifySignature,
  registerEndpoint, listEndpoints, deleteEndpoint, rotateSecret, setEndpointActive,
  dispatchWebhook, tick, deliveries, deliveryDetail, replay, testPing,
};
