'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../server/db');
const { makeNotifier, listNotifications, unreadCount } = require('../server/notifications');
const { payloadFor } = require('../server/push');
const rateNotify = require('../server/rate-notify');

test('naira rate push notifies users every 4 hours, shows rate in push even when amounts are hidden, and respects news opt-out', async () => {
  const db = openDb(':memory:');
  let clock = 1_770_000_000_000;
  const now = () => clock;
  const pushed = [];
  const push = {
    enabled: true,
    notify(userId, view) { pushed.push({ userId, payload: payloadFor(view, false) }); return Promise.resolve({ sent: 1, removed: 0 }); },
  };
  const u1 = Number(db.prepare('INSERT INTO users (cdp_sub, display_name, created_at) VALUES (?, ?, ?)').run('email:a@dovi.test', 'A', clock).lastInsertRowid);
  const u2 = Number(db.prepare('INSERT INTO users (cdp_sub, display_name, created_at) VALUES (?, ?, ?)').run('email:b@dovi.test', 'B', clock).lastInsertRowid);
  db.prepare('INSERT INTO notification_prefs (user_id, news) VALUES (?, 0)').run(u2);

  const ctx = {
    db,
    env: { DOVI_NAIRA: '1' },
    now,
    notify: makeNotifier(db, null, now, push),
    fetch: async () => ({
      ok: true,
      text: async () => JSON.stringify({ data: { sell: [{ price: '1502' }, { price: '1503' }, { price: '1504' }] } }),
    }),
  };

  const first = await rateNotify.tick(ctx);
  assert.equal(first.notified, 1);
  assert.equal(first.skipped, 1);
  assert.equal(first.rate, 1503);

  /* The rate reaches the phone's pull-down shade, not the in-app bell: it is already on the
     Home and Money cards, and a drawer row for it was noise. */
  const rows = listNotifications(db, u1);
  assert.equal(rows.length, 0);
  assert.equal(unreadCount(db, u1), 0);

  // Even with showAmounts=false, public rate shows in mobile push drawer
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].payload.title, "$1 = ₦1,503 Today's rate live update");
  assert.equal(pushed[0].payload.tag, 'dovi-naira_rate');
  assert.equal(pushed[0].payload.url, '/app#naira');
  assert.match(pushed[0].payload.body, /Live USD to Naira rate/);

  // Within 4 hours -> skipped
  clock += 3 * 3600 * 1000;
  const tooSoon = await rateNotify.tick(ctx);
  assert.equal(tooSoon.reason, 'not_due');
  assert.equal(listNotifications(db, u1).length, 0);

  // After 4 hours -> sends next update
  clock += 2 * 3600 * 1000;
  ctx.fxCache = null;
  const second = await rateNotify.tick(ctx);
  assert.equal(second.notified, 1);
  assert.equal(listNotifications(db, u1).length, 0);
  assert.equal(pushed.length, 2);
});
