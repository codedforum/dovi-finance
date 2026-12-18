'use strict';

/* Delivered to the phone's pull-down shade through Web Push, but never kept in the in-app bell.
   The naira rate is already on the Home and Money cards, so a drawer row for it is noise. The row
   is still written, because it carries the dedupe key and the push history, it is just never
   listed and never counted as unread. */
const SHADE_ONLY = ['naira_rate'];
const notShadeOnly = (types) => types.filter((t) => !SHADE_ONLY.includes(t));

const TYPES = ['payment_received', 'claim_created', 'claim_opened', 'claim_completed', 'claim_expiring', 'claim_returned', 'pot_funded', 'request_received', 'send_confirmed', 'send_failed', 'swap_completed', 'cap_reached', 'security_login', 'system', 'dm_failed', 'dm_skipped', 'recovery', 'intent_updated', 'invoice_paid', 'withdraw_failed', 'giveaway_drawn', 'new_address', 'announcement', 'naira_rate', 'stock_bought', 'stock_sold', 'stock_note', 'borrow_health'];
const GROUPS = {
  money: ['payment_received', 'send_confirmed', 'send_failed', 'swap_completed', 'intent_updated', 'withdraw_failed', 'pot_funded', 'stock_bought', 'stock_sold', 'stock_note'],
  claims: ['claim_created', 'claim_opened', 'claim_completed', 'claim_expiring', 'claim_returned', 'dm_failed', 'dm_skipped', 'giveaway_drawn'],
  links: ['invoice_paid', 'request_received'],
  security: ['security_login', 'cap_reached', 'system', 'recovery', 'new_address', 'borrow_health'],
  news: ['announcement', 'naira_rate'],
};
// Every notification opens something. A caller that forgets to say where is still given a real
// destination by its type, so no row is ever a dead end to tap. Stock rows carry their own deep
// link with the symbol, which is why they are the only ones filled in at the source.
const DEFAULT_ACTION = {
  payment_received: { label: 'Open', href: '/app#activity' },
  claim_created: { label: 'View', href: '/app#activity' },
  claim_opened: { label: 'View', href: '/app#activity' },
  claim_completed: { label: 'View', href: '/app#activity' },
  claim_expiring: { label: 'Review', href: '/app#activity' },
  claim_returned: { label: 'View', href: '/app#activity' },
  pot_funded: { label: 'Open pot', href: '/app#pots' },
  request_received: { label: 'Open', href: '/app#activity' },
  send_confirmed: { label: 'View', href: '/app#activity' },
  send_failed: { label: 'View', href: '/app#activity' },
  swap_completed: { label: 'View', href: '/app#activity' },
  withdraw_failed: { label: 'View', href: '/app#activity' },
  intent_updated: { label: 'View', href: '/app#activity' },
  dm_failed: { label: 'Open', href: '/app#activity' },
  dm_skipped: { label: 'Share', href: '/app#activity' },
  cap_reached: { label: 'Open', href: '/app#account' },
  borrow_health: { label: 'Open', href: '/app#borrow' },
  security_login: { label: 'Review', href: '/app#account' },
  new_address: { label: 'Review', href: '/app#account' },
  recovery: { label: 'Open', href: '/app#account' },
  invoice_paid: { label: 'View', href: '/app#invoices' },
  giveaway_drawn: { label: 'Open', href: '/app#giveaways' },
  system: { label: 'Open', href: '/app' },
  announcement: { label: 'Read', href: '/app#news' },
  naira_rate: { label: 'Open Naira', href: '/app#naira' },
  stock_bought: { label: 'View', href: '/app#stocks' },
  stock_sold: { label: 'View', href: '/app#stocks' },
  stock_note: { label: 'View', href: '/app#stocks' },
};
// Security is always on. The other groups follow the user's switches (news is opt out, like the rest).
const DEDUPE_MS = 10 * 60000;
const PUSH_WINDOW_MS = 10 * 60000;
const PUSH_MAX = 20;

function toView(r) {
  return {
    id: r.id, type: r.type, title: r.title, privateTitle: r.private_title, body: r.body,
    amountMicro: r.amount_micro, ref: r.ref || null, action: r.action_label ? { label: r.action_label, href: r.action_href } : null,
    read: r.read_at != null, createdAt: r.created_at,
  };
}

function frame(view) {
  return 'id: ' + view.id + '\nevent: notification\ndata: ' + JSON.stringify(view) + '\n\n';
}

function makeHub({ heartbeatMs = 25000 } = {}) {
  const subs = new Map();
  const timers = new Set();
  return {
    subscribe(db, userId, res, lastEventId) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 3000\n\n');
      const last = Number(lastEventId);
      if (Number.isInteger(last) && last >= 0) {
        const missed = db.prepare('SELECT * FROM notifications WHERE user_id = ? AND id > ? ORDER BY id ASC LIMIT 200').all(userId, last);
        for (const m of missed) res.write(frame(toView(m)));
      }
      if (!subs.has(userId)) subs.set(userId, new Set());
      const mine = subs.get(userId);
      if (mine.size >= 5) { const oldest = mine.values().next().value; try { oldest.end(); } catch { /* closed */ } mine.delete(oldest); }
      mine.add(res);
      const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* closed */ } }, heartbeatMs);
      if (hb.unref) hb.unref();
      timers.add(hb);
      const done = () => { clearInterval(hb); timers.delete(hb); const s = subs.get(userId); if (s) { s.delete(res); if (!s.size) subs.delete(userId); } };
      if (res.on) { res.on('close', done); res.on('error', done); }
      return done;
    },
    emit(userId, view) {
      const s = subs.get(userId);
      if (!s) return 0;
      const f = frame(view);
      let n = 0;
      for (const res of s) { try { res.write(f); n++; } catch { /* closed */ } }
      return n;
    },
    count(userId) { const s = subs.get(userId); return s ? s.size : 0; },
    close() { for (const t of timers) clearInterval(t); timers.clear(); subs.clear(); },
  };
}

function makeNotifier(db, hub, now = Date.now, push = null) {
  const pushLog = new Map();
  const pushAllowed = (userId, type, t) => {
    if (GROUPS.security.includes(type)) return true;
    const arr = (pushLog.get(userId) || []).filter((x) => t - x < PUSH_WINDOW_MS);
    if (arr.length >= PUSH_MAX) { pushLog.set(userId, arr); return false; }
    arr.push(t); pushLog.set(userId, arr);
    if (pushLog.size > 5000) pushLog.delete(pushLog.keys().next().value);
    return true;
  };
  return function notify(userId, evt) {
    if (!TYPES.includes(evt.type)) throw new Error('bad_notification_type:' + evt.type);
    if (!evt.action) evt = Object.assign({}, evt, { action: DEFAULT_ACTION[evt.type] || { label: 'Open', href: '/app' } });
    const t = now();
    const pref = db.prepare('SELECT * FROM notification_prefs WHERE user_id = ?').get(userId);
    if (pref) {
      if (GROUPS.money.includes(evt.type) && !pref.money) return null;
      if (GROUPS.claims.includes(evt.type) && !pref.claims) return null;
      if (GROUPS.links.includes(evt.type) && pref.links === 0) return null;
      if (GROUPS.news.includes(evt.type) && pref.news === 0) return null;
    }
    // the same event for the same thing within ten minutes is one notification
    // (a new state of the same thing, like failed after pending, has a new title and still goes out)
    if (evt.ref && db.prepare('SELECT 1 FROM notifications WHERE user_id = ? AND type = ? AND ref = ? AND title = ? AND amount_micro IS ? AND created_at > ? LIMIT 1').get(userId, evt.type, String(evt.ref).slice(0, 80), String(evt.title || ''), evt.amountMicro == null ? null : String(evt.amountMicro), t - DEDUPE_MS)) return null;
    const mins = Math.floor(t / 60000); const local = (((mins + (pref ? pref.tz_offset : 0)) % 1440) + 1440) % 1440;
    const quiet = !!(pref && pref.quiet_on && (pref.quiet_start <= pref.quiet_end ? local >= pref.quiet_start && local < pref.quiet_end : local >= pref.quiet_start || local < pref.quiet_end));
    const r = db.prepare('INSERT INTO notifications (user_id, type, title, body, private_title, amount_micro, action_label, action_href, created_at, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, evt.type, String(evt.title).slice(0, 140), String(evt.body || '').slice(0, 400), String(evt.privateTitle || 'You have a notification').slice(0, 140), evt.amountMicro == null ? null : String(evt.amountMicro), evt.action ? evt.action.label : null, evt.action ? evt.action.href : null, t, evt.ref ? String(evt.ref).slice(0, 80) : null);
    const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(r.lastInsertRowid));
    const view = toView(row);
    if (hub && !quiet) hub.emit(userId, view);
    if (push && push.enabled && !quiet && pushAllowed(userId, evt.type, t)) { try { Promise.resolve(push.notify(userId, view)).catch(() => {}); } catch { /* push is best effort */ } }
    return view;
  };
}

function listNotifications(db, userId, { limit = 30, before = null, group = null } = {}) {
  const lim = Math.max(1, Math.min(100, Number(limit) || 30));
  const types = group && GROUPS[group] ? notShadeOnly(GROUPS[group]) : null;
  let sql = 'SELECT * FROM notifications WHERE user_id = ?' + (SHADE_ONLY.length ? ' AND type NOT IN (' + SHADE_ONLY.map(() => '?').join(',') + ')' : '');
  const args = [userId, ...SHADE_ONLY];
  if (before != null) { sql += ' AND id < ?'; args.push(Number(before)); }
  if (types) { sql += ' AND type IN (' + types.map(() => '?').join(',') + ')'; args.push(...types); }
  sql += ' ORDER BY id DESC LIMIT ?';
  args.push(lim);
  return db.prepare(sql).all(...args).map(toView);
}

function markRead(db, userId, ids, now = Date.now()) {
  if (ids === 'all') return Number(db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now, userId).changes);
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
  if (!list.length) return 0;
  return Number(db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (' + list.map(() => '?').join(',') + ')').run(now, userId, ...list).changes);
}

function unreadCount(db, userId) {
  /* A shade-only row can never be read in the app, so it must not light the badge either. */
  return db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL' + (SHADE_ONLY.length ? ' AND type NOT IN (' + SHADE_ONLY.map(() => '?').join(',') + ')' : '')).get(userId, ...SHADE_ONLY).n;
}

module.exports = { TYPES, GROUPS, SHADE_ONLY, DEDUPE_MS, PUSH_MAX, DEFAULT_ACTION, makeHub, makeNotifier, listNotifications, markRead, unreadCount, toView, frame };
