'use strict';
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

function registerEndpoint(ctx, { userId, url, events = ['*'] }) {
  if (!url || !/^https:\/\/[a-z0-9.-]+/i.test(url)) {
    throw new WebhookError('invalid_url', 'Provide a secure HTTPS webhook endpoint URL.');
  }

  const openCount = ctx.db.prepare('SELECT COUNT(*) AS c FROM webhook_endpoints WHERE user_id = ? AND active = 1').get(userId).c;
  if (openCount >= MAX_ENDPOINTS) {
    throw new WebhookError('too_many_endpoints', 'Maximum ' + MAX_ENDPOINTS + ' webhook endpoints allowed.');
  }

  const eventsArray = Array.isArray(events) && events.length ? events.map(String) : ['*'];
  const secret = generateSecret();
  const t = nowMs(ctx);

  const res = ctx.db.prepare(`
    INSERT INTO webhook_endpoints (user_id, url, secret, events_json, active, created_at)
    VALUES (?, ?, ?, ?, 1, ?)
  `).run(userId, url, secret, JSON.stringify(eventsArray), t);

  return {
    id: res.lastInsertRowid,
    url,
    secret,
    events: eventsArray,
    active: true,
    createdAt: t
  };
}

function listEndpoints(ctx, userId) {
  const rows = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE user_id = ? AND active = 1 ORDER BY id DESC').all(userId);
  return rows.map((r) => {
    let events = ['*'];
    try { events = JSON.parse(r.events_json); } catch {}
    return {
      id: r.id,
      url: r.url,
      secret: r.secret,
      events,
      active: !!r.active,
      createdAt: r.created_at
    };
  });
}

function deleteEndpoint(ctx, { userId, id }) {
  const ep = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE id = ? AND user_id = ?').get(id, userId);
  if (!ep) throw new WebhookError('not_found', 'Webhook endpoint not found.', 404);

  ctx.db.prepare('UPDATE webhook_endpoints SET active = 0 WHERE id = ?').run(id);
  return { id, deleted: true };
}

async function dispatchWebhook(ctx, { userId, eventType, data }) {
  const endpoints = ctx.db.prepare('SELECT * FROM webhook_endpoints WHERE user_id = ? AND active = 1').all(userId);
  if (!endpoints.length) return [];

  const f = ctx.fetch || fetch;
  const results = [];

  for (const ep of endpoints) {
    let events = ['*'];
    try { events = JSON.parse(ep.events_json); } catch {}

    const matches = events.includes('*') || events.includes(eventType);
    if (!matches) continue;

    const deliveryId = 'whd_' + crypto.randomBytes(8).toString('hex');
    const nowSec = Math.floor(nowMs(ctx) / 1000);
    const envelope = {
      id: deliveryId,
      event: eventType,
      createdAt: nowMs(ctx),
      data
    };

    const rawPayload = JSON.stringify(envelope);
    const signature = generateSignature(ep.secret, rawPayload, nowSec);

    ctx.db.prepare(`
      INSERT INTO webhook_deliveries (id, endpoint_id, event_type, payload_json, signature, status, attempts, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', 1, ?)
    `).run(deliveryId, ep.id, eventType, rawPayload, signature, nowMs(ctx));

    try {
      const res = await f(ep.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Dovi-Signature': signature,
          'User-Agent': 'DOVI-Webhook-Dispatcher/2.0'
        },
        body: rawPayload,
        signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined
      });

      const ok = res.status >= 200 && res.status < 300;
      ctx.db.prepare(`
        UPDATE webhook_deliveries
        SET status = ?, response_code = ?, last_attempt_at = ?
        WHERE id = ?
      `).run(ok ? 'delivered' : 'failed', res.status, nowMs(ctx), deliveryId);

      results.push({ deliveryId, endpointId: ep.id, status: ok ? 'delivered' : 'failed', statusCode: res.status });
    } catch {
      ctx.db.prepare(`
        UPDATE webhook_deliveries
        SET status = 'failed', response_code = 0, last_attempt_at = ?
        WHERE id = ?
      `).run(nowMs(ctx), deliveryId);

      results.push({ deliveryId, endpointId: ep.id, status: 'failed', statusCode: 0 });
    }
  }

  return results;
}

module.exports = {
  WebhookError,
  generateSecret,
  generateSignature,
  verifySignature,
  registerEndpoint,
  listEndpoints,
  deleteEndpoint,
  dispatchWebhook
};
