'use strict';
/* Cards, issued by the Nuvion rail and owned by a DOVI user.
   The rail issues against one treasury account, so the ownership table here is the only thing that
   stops one user revealing another user's card number. Card numbers and CVVs are never stored, they
   are read from the rail when a user asks to see them. */

const { audit } = require('./audit');

class CardsError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'CardsError'; this.code = code; this.status = status; }
}

const DEFAULT_CURRENCY = 'USD';
const MAX_CARDS = 5;
const NAME_MIN = 2;
const NAME_MAX = 40;
const DUP_WINDOW_MS = 30000;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

const money = (minor, currency) => {
  const n = Math.max(0, Number(minor) || 0);
  const sign = String(currency || DEFAULT_CURRENCY).toUpperCase() === 'USD' ? '$' : '';
  return sign + (n / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (sign ? '' : ' ' + String(currency || '').toUpperCase());
};

/* what the deployment can actually do right now, so the screen never pretends */
function config(ctx) {
  const env = ctx.env || {};
  const accountId = env.NUVION_CARD_ACCOUNT_ID || env.NUVION_ACCOUNT_ID || null;
  const currency = String(env.NUVION_CARD_CURRENCY || DEFAULT_CURRENCY).toUpperCase();
  const rail = ctx.nuvion;
  if (!rail || typeof rail.issueCard !== 'function') return { ok: false, reason: 'rail_not_configured', currency, accountId: null };
  if (!accountId) return { ok: false, reason: 'card_account_missing', currency, accountId: null };
  return { ok: true, reason: null, currency, accountId };
}

const rowView = (r) => ({
  id: r.id,
  name: r.name,
  type: r.type,
  status: r.status,
  currency: r.currency,
  createdAt: r.created_at,
  expMonth: r.exp_month || null,
  expYear: r.exp_year || null,
});

const owned = (ctx, userId, id) => {
  const row = ctx.db.prepare("SELECT * FROM cards WHERE id = ? AND user_id = ? AND status != 'deleted'").get(String(id), userId);
  if (!row) throw new CardsError('not_found', 'That card is not on your account.', 404);
  return row;
};

/* the rail is the source of truth for status, the table is the source of truth for ownership */
function refresh(ctx, userId, rows) {
  const rail = ctx.nuvion;
  if (!rail || typeof rail.cards !== 'function' || !rows.length) return Promise.resolve();
  return rail.cards({ limit: 100 }).then((live) => {
    const byId = new Map((live || []).map((c) => [c.id, c]));
    const upd = ctx.db.prepare('UPDATE cards SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?');
    for (const r of rows) {
      const c = byId.get(r.id);
      if (c && c.status && c.status !== r.status) upd.run(c.status, nowMs(ctx), r.id, userId);
    }
  }).catch(() => { /* a stale status is better than a failed screen */ });
}

async function overview(ctx, userId) {
  const cfg = config(ctx);
  const rows = ctx.db.prepare("SELECT * FROM cards WHERE user_id = ? AND status != 'deleted' ORDER BY created_at DESC LIMIT 20").all(userId);
  await refresh(ctx, userId, rows);
  const fresh = ctx.db.prepare("SELECT * FROM cards WHERE user_id = ? AND status != 'deleted' ORDER BY created_at DESC LIMIT 20").all(userId);

  let feeMinor = null;
  if (cfg.ok && cfg.accountId && typeof ctx.nuvion.cardFee === 'function') {
    try { feeMinor = (await ctx.nuvion.cardFee({ accountId: cfg.accountId, currency: cfg.currency })).feeMinor; }
    catch { /* the fee line is optional until the rail answers */ }
  }

  return {
    available: cfg.ok,
    reason: cfg.reason,
    currency: cfg.currency,
    feeMinor,
    feeLabel: feeMinor == null ? null : money(feeMinor, cfg.currency),
    limit: MAX_CARDS,
    cards: fresh.map(rowView),
  };
}

const cleanName = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || ''));

async function create(ctx, userId, { type, name, cardholder } = {}) {
  const cfg = config(ctx);
  if (!cfg.ok) {
    throw new CardsError('rail_not_configured', cfg.reason === 'card_account_missing'
      ? 'Cards need a USD card account on the rail. Set one and they switch on.'
      : 'Cards are not switched on for this deployment yet.', 503);
  }

  const kind = String(type || 'virtual').toLowerCase();
  if (!['virtual', 'disposable'].includes(kind)) throw new CardsError('bad_type', 'Pick a virtual or a disposable card.');
  const label = cleanName(name);
  if (label.length < NAME_MIN) throw new CardsError('name_short', 'Give the card a name of at least two characters.');
  if (label.length > NAME_MAX) throw new CardsError('name_long', 'Keep the card name under forty characters.');

  const who = cardholder || {};
  const first = cleanName(who.firstName);
  const last = cleanName(who.lastName);
  const email = String(who.email || '').trim();
  if (!first || !last) throw new CardsError('cardholder', 'The card needs a first and last name.');
  if (!emailOk(email)) throw new CardsError('cardholder_email', 'That email is not valid, and the card provider checks it.');

  const count = ctx.db.prepare("SELECT count(*) AS n FROM cards WHERE user_id = ? AND status != 'deleted'").get(userId).n;
  if (count >= MAX_CARDS) throw new CardsError('too_many', 'You can hold up to ' + MAX_CARDS + ' cards. Delete one to make room.');

  /* creation is not idempotent at the rail and each call charges a fee, so a double tap returns the
     card it just made instead of buying a second one */
  const recent = ctx.db.prepare('SELECT * FROM cards WHERE user_id = ? AND name = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1')
    .get(userId, label, nowMs(ctx) - DUP_WINDOW_MS);
  if (recent) return rowView(recent);

  const card = await ctx.nuvion.issueCard({
    type: kind,
    accountId: cfg.accountId,
    name: label,
    currency: cfg.currency,
    cardholder: { firstName: first, lastName: last, email, phone: who.phone || null },
    entityId: (ctx.env && ctx.env.NUVION_CARD_ENTITY_ID) || null,
  });
  if (!card || !card.id) throw new CardsError('no_card', 'The card rail did not return a card. Try again.', 502);

  const t = nowMs(ctx);
  ctx.db.prepare('INSERT INTO cards (id, user_id, name, type, status, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(card.id, userId, label, kind, card.status || 'active', cfg.currency, t, t);
  audit(ctx.db, { actor: 'user:' + userId, action: 'card.create', subject: card.id, data: { type: kind, name: label } });
  return rowView(ctx.db.prepare('SELECT * FROM cards WHERE id = ?').get(card.id));
}

async function reveal(ctx, userId, id) {
  const row = owned(ctx, userId, id);
  if (!ctx.nuvion || typeof ctx.nuvion.card !== 'function') throw new CardsError('rail_not_configured', 'Cards are not switched on for this deployment yet.', 503);
  const c = await ctx.nuvion.card(row.id);
  if (!c || !c.number) throw new CardsError('no_details', 'The rail returned no card details.', 502);
  audit(ctx.db, { actor: 'user:' + userId, action: 'card.reveal', subject: row.id, data: {} });
  return {
    id: row.id,
    name: row.name,
    number: String(c.number),
    cvv: c.cvv ? String(c.cvv) : null,
    expMonth: c.expMonth || row.exp_month || null,
    expYear: c.expYear || row.exp_year || null,
    status: c.status || row.status,
  };
}

async function setStatus(ctx, userId, id, action) {
  const row = owned(ctx, userId, id);
  const rail = ctx.nuvion;
  const fn = action === 'freeze' ? rail && rail.cardFreeze : action === 'unfreeze' ? rail && rail.cardUnfreeze : null;
  if (typeof fn !== 'function') throw new CardsError('rail_not_configured', 'Cards are not switched on for this deployment yet.', 503);
  const out = await fn.call(rail, row.id);
  const next = (out && out.status) || (action === 'freeze' ? 'blocked' : 'active');
  ctx.db.prepare('UPDATE cards SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(next, nowMs(ctx), row.id, userId);
  audit(ctx.db, { actor: 'user:' + userId, action: 'card.' + action, subject: row.id, data: {} });
  return rowView(ctx.db.prepare('SELECT * FROM cards WHERE id = ?').get(row.id));
}

const freeze = (ctx, userId, id) => setStatus(ctx, userId, id, 'freeze');
const unfreeze = (ctx, userId, id) => setStatus(ctx, userId, id, 'unfreeze');

async function remove(ctx, userId, id) {
  const row = owned(ctx, userId, id);
  if (!ctx.nuvion || typeof ctx.nuvion.cardDelete !== 'function') throw new CardsError('rail_not_configured', 'Cards are not switched on for this deployment yet.', 503);
  await ctx.nuvion.cardDelete(row.id);
  ctx.db.prepare('UPDATE cards SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?').run('deleted', nowMs(ctx), row.id, userId);
  audit(ctx.db, { actor: 'user:' + userId, action: 'card.remove', subject: row.id, data: {} });
  return { ok: true, id: row.id };
}

async function transactions(ctx, userId, id) {
  const row = owned(ctx, userId, id);
  if (!ctx.nuvion || typeof ctx.nuvion.cardTransactions !== 'function') throw new CardsError('rail_not_configured', 'Cards are not switched on for this deployment yet.', 503);
  return { card: rowView(row), transactions: await ctx.nuvion.cardTransactions(row.id, { limit: 20 }) };
}

module.exports = { CardsError, config, overview, create, reveal, freeze, unfreeze, remove, transactions, money, MAX_CARDS };
