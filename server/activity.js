'use strict';

function recordActivity(db, { userId, kind, ref = null, counterparty = null, amountMicro = null, status = 'done', now = Date.now() }) {
  db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, kind, ref, counterparty, amountMicro == null ? null : String(amountMicro), status, now);
}

function listActivity(db, userId, { limit = 30, before = null } = {}) {
  const lim = Math.max(1, Math.min(100, Number(limit) || 30));
  const rows = before != null
    ? db.prepare('SELECT * FROM activity WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(userId, Number(before), lim)
    : db.prepare('SELECT * FROM activity WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, lim);
  return rows.map((r) => ({ id: r.id, kind: r.kind, ref: r.ref, counterparty: r.counterparty, amountMicro: r.amount_micro, status: r.status, createdAt: r.created_at }));
}

module.exports = { recordActivity, listActivity };
