'use strict';
// Web Push for DOVI. Off unless DOVI_VAPID_PUBLIC_KEY, DOVI_VAPID_PRIVATE_KEY and DOVI_VAPID_SUBJECT are set.
// Payment amounts show by default. Sender names, handles and extra details stay private unless the user turned on "show amounts".

const { formatUsd } = require('./money');

const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];
const B64URL = /^[A-Za-z0-9_-]+$/;
const MAX_PER_USER = 10;

function validSubscription(sub, { extraHosts = [] } = {}) {
  if (!sub || typeof sub !== 'object') return null;
  const endpoint = String(sub.endpoint || '');
  if (endpoint.length > 1000) return null;
  let u; try { u = new URL(endpoint); } catch { return null; }
  const local = extraHosts.includes(u.host);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
  if (u.username || u.password) return null;
  if (!local && (u.port || !PUSH_HOSTS.some((re) => re.test(u.hostname)))) return null;
  const keys = sub.keys || {};
  const p256dh = String(keys.p256dh || ''); const auth = String(keys.auth || '');
  if (!B64URL.test(p256dh) || p256dh.length < 86 || p256dh.length > 88) return null;
  if (!B64URL.test(auth) || auth.length < 21 || auth.length > 24) return null;
  return { endpoint: u.toString(), p256dh, auth };
}

function safePath(href) {
  const s = String(href || '');
  if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || s.length > 200) return '/app#activity';
  return s;
}

/* A payment notification has to name the amount on a lock screen. Titles are the only place
   the token amount lives, so read it from the same strings the inbox uses. */
function paymentAmount(view) {
  if (!view || view.type !== 'payment_received') return '';
  const title = String(view.title || '').trim();
  if (title.startsWith('You received ')) {
    let amount = title.slice('You received '.length);
    const fromAt = amount.indexOf(' from ');
    if (fromAt >= 0) amount = amount.slice(0, fromAt);
    return /\d/.test(amount) ? amount.trim() : '';
  }
  for (const phrase of [' sent you ', ' gifted you ']) {
    const at = title.lastIndexOf(phrase);
    if (at >= 0) {
      const amount = title.slice(at + phrase.length).trim();
      if (/\d/.test(amount)) return amount;
    }
  }
  if (/^Money added\b/i.test(title) && view.amountMicro != null) {
    try { return formatUsd(BigInt(view.amountMicro)); } catch { /* no usable amount */ }
  }
  return '';
}

function payloadFor(view, showAmounts) {
  const show = showAmounts || view.type === 'naira_rate';
  const amount = paymentAmount(view);
  let title = show ? view.title : (view.privateTitle || 'You have a DOVI update');
  let body = show ? String(view.body || '') : 'Open DOVI to see the details.';
  if (amount && !show) {
    if (/waiting/i.test(String(view.privateTitle || ''))) {
      title = (/gift/i.test(String(view.privateTitle || '')) ? 'Gift' : 'Payment') + ' waiting: ' + amount;
      body = 'Tap to claim in DOVI.';
    } else {
      title = 'You received ' + amount;
      body = 'Tap to open DOVI.';
    }
  }
  return { title: String(title).slice(0, 120), body: body.slice(0, 240), tag: 'dovi-' + view.type, url: view.type === 'announcement' ? '/app#news' : safePath(view.action && view.action.href), id: view.id };
}

function makePush(env, db, { webpush = null, now = Date.now, log = console } = {}) {
  const pub = String(env.DOVI_VAPID_PUBLIC_KEY || ''); const priv = String(env.DOVI_VAPID_PRIVATE_KEY || ''); const subject = String(env.DOVI_VAPID_SUBJECT || '');
  const enabled = !!(pub && priv && /^(mailto:|https:\/\/)/.test(subject));
  const extraHosts = String(env.DOVI_PUSH_TEST_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const lib = enabled ? (webpush || require('web-push')) : null;
  // one global cap on push sends in flight, shared by every notify and broadcast (finding: announce fan-out)
  const MAX_INFLIGHT = 20; let inflight = 0; const waiting = [];
  const acquire = () => new Promise((r) => { if (inflight < MAX_INFLIGHT) { inflight++; r(); } else waiting.push(r); });
  const release = () => { const n = waiting.shift(); if (n) n(); else inflight--; };
  const vapidDetails = enabled ? { subject, publicKey: pub, privateKey: priv } : null;

  const api = {
    enabled, publicKey: enabled ? pub : null,
    save(userId, sub, label) {
      const v = validSubscription(sub, { extraHosts });
      if (!v) return { ok: false, error: 'bad_subscription' };
      const t = now();
      // A browser endpoint belongs to one device. If another account had it, that binding ends here,
      // so the old account's notifications never reach whoever is signed in now.
      db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id <> ?').run(v.endpoint, userId);
      db.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, fail_count = 0')
        .run(userId, v.endpoint, v.p256dh, v.auth, label ? String(label).slice(0, 60) : null, t);
      const extra = db.prepare('SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?').all(userId, MAX_PER_USER);
      for (const r of extra) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(r.id);
      return { ok: true };
    },
    remove(userId, endpoint) {
      if (endpoint == null) return Number(db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(userId).changes);
      return Number(db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, String(endpoint).slice(0, 1000)).changes);
    },
    count(userId) { return db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').get(userId).n; },
    has(userId, endpoint) { return !!db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').get(userId, String(endpoint || '').slice(0, 1000)); },
    showAmounts(userId) { const p = db.prepare('SELECT push_amounts FROM notification_prefs WHERE user_id = ?').get(userId); return !!(p && p.push_amounts); },
    setShowAmounts(userId, on) {
      db.prepare('INSERT INTO notification_prefs (user_id, push_amounts) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET push_amounts = excluded.push_amounts').run(userId, on ? 1 : 0);
      return api.showAmounts(userId);
    },
    async sendRaw(userId, payload) {
      if (!enabled) return { sent: 0, removed: 0 };
      const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
      let sent = 0; let removed = 0;
      const body = JSON.stringify(payload);
      await Promise.all(subs.map(async (s) => {
        await acquire();
        try {
          await lib.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { vapidDetails, TTL: 6 * 3600, urgency: 'high', timeout: 10000 });
          sent++;
          db.prepare('UPDATE push_subscriptions SET last_ok_at = ?, fail_count = 0 WHERE id = ?').run(now(), s.id);
        } catch (e) {
          const code = e && e.statusCode;
          if (code === 404 || code === 410) { db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id); removed++; return; }
          db.prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?').run(s.id);
          db.prepare('DELETE FROM push_subscriptions WHERE id = ? AND fail_count >= 20').run(s.id);
          if (log && log.error) log.error('[dovi] push failed', code || (e && e.message) || 'error');
        } finally { release(); }
      }));
      return { sent, removed };
    },
    notify(userId, view) {
      if (!enabled) return Promise.resolve({ sent: 0, removed: 0 });
      let show = false; try { show = api.showAmounts(userId); } catch { show = false; }
      return api.sendRaw(userId, payloadFor(view, show)).catch(() => ({ sent: 0, removed: 0 }));
    },
  };
  return api;
}

module.exports = { makePush, validSubscription, payloadFor, paymentAmount, safePath, PUSH_HOSTS };
