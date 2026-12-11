'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { makeCtx } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier, GROUPS, TYPES, DEDUPE_MS, PUSH_MAX } = require('../server/notifications');
const { userFromSession } = require('../server/auth/login');
const { makePush } = require('../server/push');

const OPEN = [];
test.after(async () => { for (const c of OPEN) { try { await c(); } catch { /* closed */ } } });
const VAPID = { DOVI_VAPID_PUBLIC_KEY: 'BPub' + 'x'.repeat(80), DOVI_VAPID_PRIVATE_KEY: 'priv-not-real', DOVI_VAPID_SUBJECT: 'mailto:ops@dovi.finance' };
const ADMIN = 'email:boss@mail.com';

function boot() {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test' } });
  ctx.cfg.admins = [ADMIN];
  ctx.hub = makeHub({ heartbeatMs: 1e9 });
  const sent = [];
  ctx.push = makePush(VAPID, ctx.db, { webpush: { sendNotification: async (s, body) => { sent.push({ endpoint: s.endpoint, body: JSON.parse(body) }); return { statusCode: 201 }; } }, now: ctx.now, log: null });
  ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now, ctx.push);
  const secret = 'test-secret';
  ctx.sessions = { mint: (id) => { const p = Buffer.from(JSON.stringify({ id, iat: Date.now() })).toString('base64url'); return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex'); }, read: (t) => { const i = String(t).lastIndexOf('.'); const p = t.slice(0, i); if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null; try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return { identity: j.id, jti: null, iatMs: j.iat }; } catch { return null; } }, verify: (t) => { const r = ctx.sessions.read(t); return r ? r.identity : null; } };
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = 'http://127.0.0.1:' + server.address().port;
    const origin = ctx.cfg.publicUrl;
    const call = (method, path, { body, identity } = {}) => fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), origin, ...(identity ? { cookie: 'dovi_sess=' + encodeURIComponent(ctx.sessions.mint(identity)) } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const close = () => { ctx.hub.close(); server.closeAllConnections(); return new Promise((r) => server.close(r)); };
    OPEN.push(close);
    resolve({ ctx, sent, call, close });
  }));
}
const subscribe = (ctx, userId, id = 'a') => ctx.push.save(userId, { endpoint: 'https://fcm.googleapis.com/fcm/send/' + id + userId, keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'a'.repeat(22) } });
const types = (ctx, userId) => ctx.db.prepare('SELECT type FROM notifications WHERE user_id = ? ORDER BY id').all(userId).map((r) => r.type);
const tick = () => new Promise((r) => setTimeout(r, 20));
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

test('events: every type sits in exactly one category and every category is known', () => {
  const all = Object.values(GROUPS).flat();
  for (const t of TYPES) assert.equal(all.filter((x) => x === t).length, 1, t);
  assert.deepEqual(Object.keys(GROUPS).sort(), ['claims', 'links', 'money', 'news', 'security']);
});

test('events: category switches gate in-app and push; security can never be turned off', async () => {
  const s = await boot();
  const u = userFromSession(s.ctx, 'email:cats@mail.com');
  subscribe(s.ctx, u.id);
  s.ctx.db.prepare('INSERT INTO notification_prefs (user_id, money, claims, links, news) VALUES (?, 0, 0, 0, 0)').run(u.id);
  for (const type of ['payment_received', 'withdraw_failed', 'giveaway_drawn', 'invoice_paid', 'request_received', 'announcement']) assert.equal(s.ctx.notify(u.id, { type, title: type }), null, type);
  for (const type of ['security_login', 'new_address', 'system', 'recovery']) assert.ok(s.ctx.notify(u.id, { type, title: type }), type);
  await tick();
  assert.deepEqual(types(s.ctx, u.id), ['security_login', 'new_address', 'system', 'recovery']);
  assert.equal(s.sent.length, 4);
  await s.close();
});

test('events: dedupe drops the same event for the same thing, keeps a new state, and expires', async () => {
  const s = await boot();
  const u = userFromSession(s.ctx, 'email:dedupe@mail.com');
  const e = { type: 'intent_updated', ref: 'int1', title: 'A Solana deposit is incomplete' };
  assert.ok(s.ctx.notify(u.id, e));
  assert.equal(s.ctx.notify(u.id, e), null);
  assert.ok(s.ctx.notify(u.id, { ...e, title: 'Money from Solana arrived' }), 'a new state still notifies');
  assert.ok(s.ctx.notify(u.id, { type: 'send_confirmed', title: 'Sent $1.00' }) && s.ctx.notify(u.id, { type: 'send_confirmed', title: 'Sent $1.00' }), 'no ref, no dedupe');
  s.ctx.clock.t += DEDUPE_MS + 1000;
  assert.ok(s.ctx.notify(u.id, e), 'after the window it goes out again');
  await s.close();
});

test('events: dedupe keeps two same-ref events that differ in amount', async () => {
  const s = await boot();
  const u = userFromSession(s.ctx, 'email:amt@mail.com');
  const e = { type: 'payment_received', ref: 'same', title: 'You received money' };
  assert.ok(s.ctx.notify(u.id, { ...e, amountMicro: '1000000' }));
  assert.equal(s.ctx.notify(u.id, { ...e, amountMicro: '1000000' }), null, 'identical repeat is one');
  assert.ok(s.ctx.notify(u.id, { ...e, amountMicro: '2000000' }), 'a different amount is a different event');
  await s.close();
});

test('events: push is rate limited per user, in-app is not, security always pushes', async () => {
  const s = await boot();
  const u = userFromSession(s.ctx, 'email:rl@mail.com');
  subscribe(s.ctx, u.id);
  for (let i = 0; i < PUSH_MAX + 5; i++) s.ctx.notify(u.id, { type: 'payment_received', title: 'You received $' + i });
  s.ctx.notify(u.id, { type: 'security_login', title: 'New sign-in' });
  await tick();
  assert.equal(types(s.ctx, u.id).length, PUSH_MAX + 6);
  assert.equal(s.sent.length, PUSH_MAX + 1);
  assert.equal(s.sent.at(-1).body.title !== undefined, true);
  await s.close();
});

test('events: no cross-user delivery in the list, the stream, push or mark-read', async () => {
  const s = await boot();
  const a = userFromSession(s.ctx, 'email:alice@mail.com');
  const b = userFromSession(s.ctx, 'email:bob@mail.com');
  subscribe(s.ctx, a.id, 'a'); subscribe(s.ctx, b.id, 'b');
  const n = s.ctx.notify(a.id, { type: 'payment_received', title: 'You received $5.00', privateTitle: 'You received a payment' });
  await tick();
  assert.equal(s.sent.length, 1);
  assert.ok(s.sent[0].endpoint.endsWith('/a' + a.id));
  const lb = await (await s.call('GET', '/api/notifications', { identity: 'email:bob@mail.com' })).json();
  assert.equal(lb.notifications.length, 0);
  await s.call('POST', '/api/notifications/read', { identity: 'email:bob@mail.com', body: { ids: [n.id] } });
  await s.call('POST', '/api/notifications/read', { identity: 'email:bob@mail.com', body: { ids: 'all' } });
  const la = await (await s.call('GET', '/api/notifications', { identity: 'email:alice@mail.com' })).json();
  assert.equal(la.unread, 1, 'bob cannot mark alice read');
  const m = await (await s.call('POST', '/api/notifications/read', { identity: 'email:alice@mail.com', body: { ids: [n.id] } })).json();
  assert.equal(m.unread, 0);
  await s.close();
});

test('events: every notification route needs a session; settings keep security on', async () => {
  const s = await boot();
  for (const [m, p, body] of [['GET', '/api/notifications'], ['POST', '/api/notifications/read', { ids: 'all' }], ['GET', '/api/notifications/stream'], ['GET', '/api/notification-settings'], ['POST', '/api/notification-settings', { money: false }], ['POST', '/api/admin/banner', { text: 'x', notify: true }]]) {
    assert.equal((await s.call(m, p, { body })).status, 401, m + ' ' + p);
  }
  userFromSession(s.ctx, 'email:set@mail.com');
  const r = await (await s.call('POST', '/api/notification-settings', { identity: 'email:set@mail.com', body: { money: true, claims: true, links: false, news: false, security: false } })).json();
  assert.equal(r.links, false); assert.equal(r.news, false); assert.equal(r.security, true);
  const g = await (await s.call('GET', '/api/notification-settings', { identity: 'email:set@mail.com' })).json();
  assert.equal(g.links, false); assert.equal(g.news, false); assert.equal(g.money, true);
  await s.close();
});

test('hook: an admin announcement reaches everyone who keeps news on, once, and only admins can send it', async () => {
  const s = await boot();
  const announce = require('../server/announce');
  const a = userFromSession(s.ctx, 'email:n1@mail.com');
  const b = userFromSession(s.ctx, 'email:n2@mail.com');
  userFromSession(s.ctx, ADMIN);
  await s.call('POST', '/api/notification-settings', { identity: 'email:n2@mail.com', body: { news: false } });
  assert.equal((await s.call('POST', '/api/admin/banner', { identity: 'email:n1@mail.com', body: { text: 'Hi', notify: true } })).status, 403);
  const r1 = await (await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Naira cash outs are faster now', notify: true } })).json();
  assert.ok(r1.banner && r1.announce.queued >= 2, 'the banner is set and the fan-out is queued');
  assert.equal(r1.banner.text, 'Naira cash outs are faster now');
  await settle();
  assert.deepEqual(types(s.ctx, a.id), ['announcement']);
  assert.deepEqual(types(s.ctx, b.id), [], 'news turned off');
  await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Naira cash outs are faster now', notify: true } });
  await settle();
  assert.deepEqual(types(s.ctx, a.id), ['announcement'], 'deduped');
  await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Banner only' } });
  await settle();
  assert.deepEqual(types(s.ctx, a.id), ['announcement'], 'a banner without notify sends nothing');
  // chunks: tiny chunks still reach everyone, and the audit row records the totals
  for (let i = 0; i < 7; i++) userFromSession(s.ctx, 'email:bulk' + i + '@mail.com');
  const st = announce.broadcast(s.ctx, { text: 'Second announcement', actor: 'admin:test', chunk: 2 });
  assert.equal(st.done, false);
  await settle();
  assert.equal(st.done, true);
  assert.equal(st.notified + st.skipped, st.users);
  assert.equal(st.users, Number(s.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n));
  assert.equal(st.skipped, 1, 'only the user who turned news off');
  const au = s.ctx.db.prepare("SELECT data FROM audit WHERE action = 'admin.announce' ORDER BY rowid DESC LIMIT 1").get();
  assert.ok(au && JSON.parse(au.data).done === true);
  await s.close();
});

test('hook: a paid invoice notifies its owner once, in links', async () => {
  const s = await boot();
  const invoices = require('../server/invoices');
  const u = userFromSession(s.ctx, 'email:inv@mail.com');
  const other = userFromSession(s.ctx, 'email:other@mail.com');
  const inv = invoices.createInvoice(s.ctx, { userId: u.id, title: 'Logo', customerName: 'Client C', currency: 'USD', lineItems: [{ description: 'Logo', quantity: 1, unitPrice: '50' }] });
  invoices.markPaid(s.ctx, { code: inv.code, paymentRef: '0xabc' });
  invoices.markPaid(s.ctx, { code: inv.code, paymentRef: '0xabc' });
  assert.deepEqual(types(s.ctx, u.id).filter((t) => t === 'invoice_paid'), ['invoice_paid']);
  assert.deepEqual(types(s.ctx, other.id), []);
  await s.close();
});

test('hook: a failed or refunded private withdrawal notifies once', async () => {
  const s = await boot();
  const withdraw = require('../server/withdraw');
  const u = userFromSession(s.ctx, 'email:wd@mail.com');
  const now = s.ctx.now();
  for (const [id, st] of [['w1', 'FAILED'], ['w2', 'REFUNDED']]) {
    s.ctx.db.prepare("INSERT INTO withdrawals (id, user_id, route, to_address, amount_micro, status, deposit_address, created_at, updated_at) VALUES (?, ?, 'private', ?, '2500000', 'submitted', ?, ?, ?)").run(id, u.id, '0x' + '1'.repeat(40), 'dep-' + id, now, now);
    s.ctx.near = { status: async () => ({ status: st }) };
    const v = await withdraw.get(s.ctx, { userId: u.id, id });
    assert.equal(v.status, st === 'FAILED' ? 'failed' : 'refunded');
    await withdraw.get(s.ctx, { userId: u.id, id });
  }
  const rows = s.ctx.db.prepare("SELECT title, private_title FROM notifications WHERE user_id = ? AND type = 'withdraw_failed' ORDER BY id").all(u.id);
  assert.equal(rows.length, 2);
  assert.match(rows[0].title, /did not complete/); assert.match(rows[1].title, /refunded/);
  assert.doesNotMatch(rows[0].private_title, /\$/);
  await s.close();
});

test('hook: the first withdrawal to an address is a security notice; a repeat address is not', async () => {
  const s = await boot();
  const withdraw = require('../server/withdraw');
  const u = userFromSession(s.ctx, 'email:addr@mail.com');
  const now = s.ctx.now();
  const ins = (id, to, status = 'submitted') => s.ctx.db.prepare("INSERT INTO withdrawals (id, user_id, route, to_address, amount_micro, status, created_at, updated_at) VALUES (?, ?, 'public', ?, '1000000', ?, ?, ?)").run(id, u.id, to, status, now, now);
  const A = '0x' + 'a'.repeat(40);
  ins('x0', A, 'prepared');
  ins('x1', A); withdraw.newAddressNotice(s.ctx, u.id, { id: 'x1', to_address: A });
  ins('x2', A.toUpperCase().replace('0X', '0x')); withdraw.newAddressNotice(s.ctx, u.id, { id: 'x2', to_address: A.toUpperCase().replace('0X', '0x') });
  const B = '0x' + 'b'.repeat(40);
  ins('x3', B); withdraw.newAddressNotice(s.ctx, u.id, { id: 'x3', to_address: B });
  assert.deepEqual(types(s.ctx, u.id), ['new_address', 'new_address']);
  await s.close();
});

test('hook: private push payloads carry no amounts by default for every new event', async () => {
  const s = await boot();
  const u = userFromSession(s.ctx, 'email:priv@mail.com');
  subscribe(s.ctx, u.id);
  s.ctx.notify(u.id, { type: 'invoice_paid', title: 'Invoice paid $50.00', privateTitle: 'Your invoice was paid', amountMicro: '50000000' });
  s.ctx.notify(u.id, { type: 'withdraw_failed', title: 'Your withdrawal of $2.50 did not complete', privateTitle: 'A withdrawal did not complete' });
  s.ctx.notify(u.id, { type: 'new_address', title: 'Money went to a new address', privateTitle: 'Money went to a new address', body: 'A withdrawal went to 0xaaaa…aaaa' });
  await tick();
  assert.equal(s.sent.length, 3);
  for (const m of s.sent) { assert.doesNotMatch(JSON.stringify(m.body), /\$|0xaaaa/); }
  await s.close();
});
