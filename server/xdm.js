'use strict';
/* direct message to an X recipient of a claim: queued once per claim, sent by the poster with its own caps */
const { audit } = require('./audit');
const PER_SENDER_DAY = 2000;
const GLOBAL_DAY = 2000;
const MAX_QUEUED = 300;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

function dmText({ amt, from, link, days, testnet = false }) {
  const lines = [
    '\u{1F4B8} You have ' + amt + ' waiting on DOVI',
    '',
    from + ' sent you ' + amt + ' in USDC.',
    '',
    'How to claim it:',
    '1. Open your claim link below',
    '2. Sign in with this X account (no wallet needed)',
    '3. Tap Claim and choose where it goes',
    '',
    link,
    '',
    'It is held safely for ' + days + ' days, then it goes back to ' + from + '.',
  ];
  if (testnet === true) lines.push('This is a test payment on Base Sepolia, so no real money yet.');
  return lines.join('\n');
}

/* a display name is user typed: letters, digits, spaces, underscore and hyphen only, so it can never carry a link or a tag */
function safeName(s) {
  const t = String(s == null ? '' : s).normalize('NFKC').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  return t || 'Someone';
}

function senderUsed(ctx, userId, now) {
  return ctx.db.prepare("SELECT COUNT(*) AS n FROM x_dms d WHERE d.created_at > ? AND (EXISTS (SELECT 1 FROM claims c WHERE c.id = d.claim_id AND c.sender_user_id = ?) OR EXISTS (SELECT 1 FROM token_claims t WHERE t.id = d.claim_id AND t.sender_user_id = ?))").get(now - 86400000, userId, userId).n;
}

function dmGiftText({ amt, from, link, days, testnet = false }) {
  const lines = [
    'You have a gift waiting on DOVI',
    '',
    from + ' gifted you ' + amt + '.',
    '',
    'How to claim it:',
    '1. Open your claim link below',
    '2. Sign in with this X account (no wallet needed)',
    '3. Tap Claim and choose where it goes',
    '',
    link,
    '',
    'It is held safely for ' + days + ' days, then it goes back to ' + from + '.',
  ];
  if (testnet === true) lines.push('This is a test gift on Base Sepolia, so no real value.');
  return lines.join('\n');
}

function queueClaimDm(ctx, row, { from, link, amt }) {
  if (ctx.env && ctx.env.DOVI_XDM === '0') return false;
  if (row.recipient_kind !== 'x' || !/^\d+$/.test(String(row.recipient_provider_id))) return false;
  const used = senderUsed(ctx, row.sender_user_id, nowMs(ctx));
  const senderCap = Number(ctx.env && ctx.env.DOVI_XDM_PER_SENDER) > 0 ? Number(ctx.env.DOVI_XDM_PER_SENDER) : PER_SENDER_DAY;
  if (used >= senderCap) { audit(ctx.db, { actor: 'system', action: 'xdm.capped', subject: row.id, data: { reason: 'sender_day', cap: senderCap } }); return false; }
  const day = ctx.db.prepare("SELECT COUNT(*) AS n FROM x_dms WHERE created_at > ?").get(nowMs(ctx) - 86400000).n;
  const queued = ctx.db.prepare("SELECT COUNT(*) AS n FROM x_dms WHERE status = 'queued'").get().n;
  if (day >= GLOBAL_DAY || queued >= MAX_QUEUED) { audit(ctx.db, { actor: 'system', action: 'xdm.capped', subject: row.id, data: { reason: day >= GLOBAL_DAY ? 'global_day' : 'queue_full' } }); return false; }
  const days = Math.max(1, Math.round((Number(row.expiry) - Math.floor(nowMs(ctx) / 1000)) / 86400));
  const testnet = Boolean(ctx && ctx.cfg && ctx.cfg.base && ctx.cfg.base.testnet === true);
  const r = ctx.db.prepare('INSERT OR IGNORE INTO x_dms (to_x_id, claim_id, text, status, created_at) VALUES (?, ?, ?, ?, ?)').run(String(row.recipient_provider_id), row.id, dmText({ amt, from, link, days, testnet }), 'queued', nowMs(ctx));
  return r.changes > 0;
}

function queueTokenClaimDm(ctx, row, { from, link, amt }) {
  if (ctx.env && ctx.env.DOVI_XDM === '0') return false;
  if (row.recipient_kind !== 'x' || !/^\d+$/.test(String(row.recipient_provider_id))) return false;
  const used = senderUsed(ctx, row.sender_user_id, nowMs(ctx));
  const senderCap = Number(ctx.env && ctx.env.DOVI_XDM_PER_SENDER) > 0 ? Number(ctx.env.DOVI_XDM_PER_SENDER) : PER_SENDER_DAY;
  if (used >= senderCap) { audit(ctx.db, { actor: 'system', action: 'xdm.capped', subject: row.id, data: { reason: 'sender_day', cap: senderCap } }); return false; }
  const day = ctx.db.prepare("SELECT COUNT(*) AS n FROM x_dms WHERE created_at > ?").get(nowMs(ctx) - 86400000).n;
  const queued = ctx.db.prepare("SELECT COUNT(*) AS n FROM x_dms WHERE status = 'queued'").get().n;
  if (day >= GLOBAL_DAY || queued >= MAX_QUEUED) { audit(ctx.db, { actor: 'system', action: 'xdm.capped', subject: row.id, data: { reason: day >= GLOBAL_DAY ? 'global_day' : 'queue_full' } }); return false; }
  const days = Math.max(1, Math.round((Number(row.expiry) - Math.floor(nowMs(ctx) / 1000)) / 86400));
  const testnet = Boolean(ctx && ctx.cfg && ctx.cfg.base && ctx.cfg.base.testnet === true);
  const r = ctx.db.prepare('INSERT OR IGNORE INTO x_dms (to_x_id, claim_id, text, status, created_at) VALUES (?, ?, ?, ?, ?)').run(String(row.recipient_provider_id), row.id, dmGiftText({ amt, from, link, days, testnet }), 'queued', nowMs(ctx));
  return r.changes > 0;
}

module.exports = { dmText, dmGiftText, queueClaimDm, queueTokenClaimDm, safeName, PER_SENDER_DAY };
