'use strict';
/* Saved recipients.

   A contact is only a shortcut for typing: it stores the same (kind, provider_id) pair an identity
   uses, so sending to a contact goes through exactly the same resolve and the same rail as typing
   the handle by hand. Nothing here can move money on its own.

   The cap exists because this list is rendered as chips on the send screen, and a list that grows
   without limit stops being a shortcut. */

const { normalizeProviderId } = require('./ids');

class ContactsError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'ContactsError'; this.code = code; this.status = status; }
}

const MAX_CONTACTS = 200;
const LABEL_MAX = 60;
const now = (ctx) => (ctx.now ? ctx.now() : Date.now());

function clean(label, fallback) {
  const v = String(label == null ? '' : label).replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
  return v || String(fallback || '').slice(0, LABEL_MAX);
}

function list(ctx, userId) {
  const rows = ctx.db.prepare('SELECT id, kind, provider_id, label, created_at FROM contacts WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(String(userId));
  return { contacts: rows.map((r) => ({ id: r.id, kind: r.kind, providerId: r.provider_id, label: r.label, createdAt: r.created_at })) };
}

function add(ctx, { userId, kind, providerId, label }) {
  let k; let pid;
  try { k = String(kind || '').trim(); pid = normalizeProviderId(k, providerId); } catch (e) { throw new ContactsError(e.code || 'bad_recipient', e.message); }
  if (!k || !pid) throw new ContactsError('bad_recipient', 'That is not something DOVI can send to.');
  const me = ctx.db.prepare('SELECT 1 FROM identities WHERE user_id = ? AND kind = ? AND provider_id = ?').get(String(userId), k, pid);
  if (me) throw new ContactsError('self_contact', 'That is your own account.');
  const existing = ctx.db.prepare('SELECT id FROM contacts WHERE user_id = ? AND kind = ? AND provider_id = ?').get(String(userId), k, pid);
  if (existing) {
    // Saving the same person again updates the name rather than making a second row.
    ctx.db.prepare('UPDATE contacts SET label = ? WHERE id = ?').run(clean(label, pid), existing.id);
    return { ok: true, id: existing.id, updated: true };
  }
  const n = ctx.db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?').get(String(userId)).n;
  if (n >= MAX_CONTACTS) throw new ContactsError('too_many', 'You have ' + MAX_CONTACTS + ' saved contacts. Remove one to add another.', 429);
  const r = ctx.db.prepare('INSERT INTO contacts (user_id, kind, provider_id, label, created_at) VALUES (?, ?, ?, ?, ?)').run(String(userId), k, pid, clean(label, pid), now(ctx));
  return { ok: true, id: Number(r.lastInsertRowid) };
}

function remove(ctx, { userId, id }) {
  const r = ctx.db.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').run(String(id), String(userId));
  if (!r.changes) throw new ContactsError('not_found', 'That contact is already gone.', 404);
  return { ok: true };
}

module.exports = { list, add, remove, ContactsError, MAX_CONTACTS };
