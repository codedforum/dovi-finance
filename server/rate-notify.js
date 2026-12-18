'use strict';
// Sends a live USD/NGN rate update to every user's notification drawer and mobile Web Push
// tray every 4 hours. Respects each user's news preference and quiet hours through ctx.notify.
const { ngnQuote } = require('./fx');
const { audit } = require('./audit');

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const CHUNK = 200;

function formatNgnInt(rate) {
  return Math.round(Number(rate)).toLocaleString('en-US');
}

function buildRateEvent(quote, bucket) {
  const rateStr = formatNgnInt(quote.rate);
  const title = '$1 = ₦' + rateStr + " Today's rate live update";
  const body = 'Live USD to Naira rate on DOVI. Tap to buy or cash out USDC.';
  return {
    type: 'naira_rate',
    title,
    privateTitle: title,
    body,
    ref: 'naira_rate:' + bucket,
    action: { label: 'Open Naira', href: '/app#naira' },
  };
}

function intervalMsOf(ctx) {
  const raw = Number(ctx.env && ctx.env.DOVI_NAIRA_RATE_PUSH_MS);
  return Number.isFinite(raw) && raw >= 60 * 1000 ? raw : FOUR_HOURS_MS;
}

function lastSentAt(db) {
  let a = 0;
  try { const r = db.prepare("SELECT MAX(ts) AS t FROM audit WHERE action = 'naira.rate_push'").get(); a = Number(r && r.t) || 0; } catch { /* ignore */ }
  const n = db.prepare("SELECT MAX(created_at) AS t FROM notifications WHERE type = 'naira_rate'").get();
  return Math.max(a, Number(n && n.t) || 0);
}

async function tick(ctx, { force = false, chunk = CHUNK } = {}) {
  const env = ctx.env || {};
  if (!force && env.DOVI_NAIRA_RATE_PUSH === '0') return { sent: 0, skipped: 0, reason: 'disabled' };
  const now = ctx.now ? ctx.now() : Date.now();
  const intervalMs = intervalMsOf(ctx);
  if (!force) {
    const prev = lastSentAt(ctx.db);
    if (prev && now - prev < intervalMs) {
      return { sent: 0, skipped: 0, reason: 'not_due', nextAt: prev + intervalMs };
    }
  }
  let q;
  try { q = await ngnQuote(ctx); } catch { q = null; }
  if (!q || !q.available || !Number.isFinite(Number(q.rate))) {
    return { sent: 0, skipped: 0, reason: 'fx_unavailable' };
  }
  const bucket = Math.floor(now / intervalMs);
  const evt = buildRateEvent(q, bucket);
  const stats = { rate: Math.round(Number(q.rate)), source: q.source || null, notified: 0, skipped: 0, ref: evt.ref };
  let after = 0;
  for (;;) {
    const rows = ctx.db.prepare('SELECT id FROM users WHERE id > ? ORDER BY id LIMIT ?').all(after, chunk);
    if (!rows.length) break;
    after = rows[rows.length - 1].id;
    ctx.db.exec('BEGIN IMMEDIATE');
    try {
      for (const u of rows) {
        try {
          if (ctx.notify && ctx.notify(u.id, evt)) stats.notified++;
          else stats.skipped++;
        } catch { stats.skipped++; }
      }
      ctx.db.exec('COMMIT');
    } catch {
      try { ctx.db.exec('ROLLBACK'); } catch { /* ignore */ }
    }
    await new Promise((r) => setImmediate(r));
  }
  try { audit(ctx.db, { actor: 'system:rate_notify', action: 'naira.rate_push', data: stats, ts: now }); } catch { /* best effort */ }
  return stats;
}

module.exports = { FOUR_HOURS_MS, CHUNK, formatNgnInt, buildRateEvent, tick };
