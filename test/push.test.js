'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { makeCtx } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const { userFromSession } = require('../server/auth/login');
const { makePush, validSubscription, payloadFor, safePath } = require('../server/push');

const OPEN = [];
test.after(async () => { for (const c of OPEN) { try { await c(); } catch { /* closed */ } } });

const P256 = 'B' + 'A'.repeat(86); // 87 base64url chars, the size of a real p256dh key
const AUTH = 'a'.repeat(22);
const sub = (host = 'fcm.googleapis.com', id = 'abc') => ({ endpoint: 'https://' + host + '/fcm/send/' + id, keys: { p256dh: P256, auth: AUTH } });
const VAPID = { DOVI_VAPID_PUBLIC_KEY: 'BPub' + 'x'.repeat(80), DOVI_VAPID_PRIVATE_KEY: 'priv-not-real', DOVI_VAPID_SUBJECT: 'mailto:ops@dovi.finance' };

function fakeWebPush() {
  const sent = []; let failWith = null;
  return { sent, fail: (code) => { failWith = code; }, sendNotification: async (s, body, opts) => { if (failWith) { const e = new Error('push'); e.statusCode = failWith; throw e; } sent.push({ endpoint: s.endpoint, body: JSON.parse(body), opts }); return { statusCode: 201 }; } };
}

function boot({ enabled = true } = {}) {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test' } });
  ctx.env = {};
  ctx.hub = makeHub({ heartbeatMs: 1e9 });
  const wp = fakeWebPush();
  ctx.push = makePush(enabled ? VAPID : {}, ctx.db, { webpush: wp, now: ctx.now, log: null });
  ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now, ctx.push);
  const secret = 'test-secret';
  ctx.sessions = { mint: (id) => { const p = Buffer.from(JSON.stringify({ id, iat: Date.now() })).toString('base64url'); return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex'); }, read: (t) => { const i = String(t).lastIndexOf('.'); const p = t.slice(0, i); if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null; try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return { identity: j.id, jti: null, iatMs: j.iat }; } catch { return null; } }, verify: (t) => { const r = ctx.sessions.read(t); return r ? r.identity : null; } };
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = 'http://127.0.0.1:' + server.address().port;
    const origin = ctx.cfg.publicUrl;
    const call = (method, path, { body, identity, origin: o = origin } = {}) => fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(o ? { origin: o } : {}), ...(identity ? { cookie: 'dovi_sess=' + encodeURIComponent(ctx.sessions.mint(identity)) } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const close = () => { ctx.hub.close(); server.closeAllConnections(); return new Promise((r) => server.close(r)); };
    OPEN.push(close);
    resolve({ ctx, wp, call, close });
  }));
}

test('push: subscribe, unsubscribe, settings and test all need a session', async () => {
  const s = await boot();
  for (const [m, p, body] of [['GET', '/api/push/settings'], ['POST', '/api/push/subscribe', { subscription: sub() }], ['POST', '/api/push/unsubscribe', { all: true }], ['POST', '/api/push/preferences', { showAmounts: true }], ['POST', '/api/push/test', {}]]) {
    assert.equal((await s.call(m, p, { body })).status, 401, m + ' ' + p);
  }
  assert.equal(s.ctx.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);
  await s.close();
});

test('push: a cross-site POST is refused even with a valid session (CSRF)', async () => {
  const s = await boot();
  const id = 'email:csrf@mail.com'; userFromSession(s.ctx, id);
  assert.equal((await s.call('POST', '/api/push/subscribe', { identity: id, body: { subscription: sub() }, origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.call('POST', '/api/push/subscribe', { identity: id, body: { subscription: sub() }, origin: null })).status, 403);
  assert.equal(s.ctx.db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n, 0);
  await s.close();
});

test('push: only real push services are accepted as endpoints', async () => {
  assert.ok(validSubscription(sub('fcm.googleapis.com')));
  assert.ok(validSubscription(sub('web.push.apple.com')));
  assert.ok(validSubscription(sub('updates.push.services.mozilla.com')));
  assert.ok(validSubscription(sub('db5p.notify.windows.com')));
  for (const bad of ['evil.example', 'fcm.googleapis.com.evil.example', '169.254.169.254', 'localhost', '127.0.0.1:3226', 'web.push.apple.com:8443']) assert.equal(validSubscription(sub(bad)), null, bad);
  assert.equal(validSubscription({ endpoint: 'http://fcm.googleapis.com/x', keys: { p256dh: P256, auth: AUTH } }), null);
  assert.equal(validSubscription({ endpoint: 'https://user:pw@fcm.googleapis.com/x', keys: { p256dh: P256, auth: AUTH } }), null);
  assert.equal(validSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'short', auth: AUTH } }), null);
  assert.equal(validSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: P256, auth: 'bad auth!' } }), null);
  const s = await boot();
  const id = 'email:ssrf@mail.com'; userFromSession(s.ctx, id);
  assert.equal((await s.call('POST', '/api/push/subscribe', { identity: id, body: { subscription: sub('169.254.169.254') } })).status, 400);
  await s.close();
});

test('push: notifications reach only the owner; a device that switches accounts stops getting the old account', async () => {
  const s = await boot();
  const a = 'email:alice@mail.com'; const b = 'email:bob@mail.com';
  const ua = userFromSession(s.ctx, a); const ub = userFromSession(s.ctx, b);
  assert.equal((await s.call('POST', '/api/push/subscribe', { identity: a, body: { subscription: sub('fcm.googleapis.com', 'alice-phone') } })).status, 200);
  assert.equal((await s.call('POST', '/api/push/subscribe', { identity: b, body: { subscription: sub('fcm.googleapis.com', 'bob-phone') } })).status, 200);
  s.ctx.notify(ua.id, { type: 'payment_received', title: 'You received $25.00', privateTitle: 'You received money in DOVI', body: 'From @bob', action: { label: 'View', href: '/app#activity' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.wp.sent.length, 1);
  assert.match(s.wp.sent[0].endpoint, /alice-phone/);
  // bob cannot remove alice's device
  assert.equal((await (await s.call('POST', '/api/push/unsubscribe', { identity: b, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/alice-phone' } })).json()).removed, 0);
  // alice's phone signs in as bob: the endpoint moves to bob, alice's money news no longer goes there
  await s.call('POST', '/api/push/subscribe', { identity: b, body: { subscription: sub('fcm.googleapis.com', 'alice-phone') } });
  s.wp.sent.length = 0;
  s.ctx.notify(ua.id, { type: 'payment_received', title: 'You received $5.00', privateTitle: 'You received money in DOVI', body: 'x' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.wp.sent.length, 0);
  s.ctx.notify(ub.id, { type: 'payment_received', title: 'You received $1.00', privateTitle: 'You received money in DOVI', body: 'x' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.wp.sent.length, 2);
  await s.close();
});

test('push: payment amounts show by default while the sender stays private', async () => {
  const s = await boot();
  const id = 'email:priv@mail.com'; const u = userFromSession(s.ctx, id);
  await s.call('POST', '/api/push/subscribe', { identity: id, body: { subscription: sub() } });
  s.ctx.notify(u.id, { type: 'payment_received', title: 'You received $25.00', privateTitle: 'You received money in DOVI', body: 'From @bob for lunch', action: { label: 'View', href: '/app#activity' } });
  await new Promise((r) => setTimeout(r, 20));
  const p = s.wp.sent[0].body;
  assert.equal(p.title, 'You received $25.00');
  assert.ok(!JSON.stringify(p).includes('bob'));
  assert.equal(p.body, 'Tap to open DOVI.');
  assert.equal(p.url, '/app#activity');
  assert.equal((await (await s.call('POST', '/api/push/preferences', { identity: id, body: { showAmounts: true } })).json()).showAmounts, true);
  s.ctx.notify(u.id, { type: 'payment_received', title: 'You received $25.00 from @bob', privateTitle: 'You received money in DOVI', body: 'From @bob' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.wp.sent[1].body.title, 'You received $25.00 from @bob');
  // the money/claims switches still apply to push
  await s.call('POST', '/api/notification-settings', { identity: id, body: { money: false } });
  s.ctx.notify(u.id, { type: 'payment_received', title: 'x', privateTitle: 'y' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.wp.sent.length, 2);
  await s.close();
});

test('push: expired subscriptions (404 and 410) are removed', async () => {
  const s = await boot();
  const id = 'email:gone@mail.com'; const u = userFromSession(s.ctx, id);
  await s.call('POST', '/api/push/subscribe', { identity: id, body: { subscription: sub() } });
  s.wp.fail(410);
  await s.ctx.push.notify(u.id, { id: 1, type: 'system', title: 't', privateTitle: 't', body: '' });
  assert.equal(s.ctx.push.count(u.id), 0);
  await s.close();
});

test('push: off without VAPID keys, nothing stored and settings say so', async () => {
  const s = await boot({ enabled: false });
  const id = 'email:off@mail.com'; userFromSession(s.ctx, id);
  const st = await (await s.call('GET', '/api/push/settings', { identity: id })).json();
  assert.equal(st.enabled, false); assert.equal(st.publicKey, null);
  assert.equal((await s.call('POST', '/api/push/subscribe', { identity: id, body: { subscription: sub() } })).status, 503);
  await s.close();
});

test('push: click targets stay on DOVI', () => {
  assert.equal(safePath('https://evil.example'), '/app#activity');
  assert.equal(safePath('//evil.example'), '/app#activity');
  assert.equal(safePath('/\\evil.example'), '/app#activity');
  assert.equal(safePath('/app#withdraw'), '/app#withdraw');
  assert.equal(payloadFor({ id: 1, type: 'system', title: 'a', privateTitle: 'b', body: 'c', action: { href: 'javascript:alert(1)' } }, false).url, '/app#activity');
});


test('push: amount headline handles gifted, pending, token and money-added payment titles', () => {
  const view = (title, privateTitle, amountMicro) => ({ id: 1, type: 'payment_received', title, privateTitle: privateTitle || 'You received a payment', body: 'details', amountMicro, action: { label: 'View', href: '/app' } });
  assert.equal(payloadFor(view('Amara sent you $5.00', 'You have a payment waiting'), false).title, 'Payment waiting: $5.00');
  assert.equal(payloadFor(view('Amara gifted you 0.01 AAPLc', 'You have a gift waiting'), false).title, 'Gift waiting: 0.01 AAPLc');
  assert.equal(payloadFor(view('You received 0.01 AAPLc'), false).title, 'You received 0.01 AAPLc');
  assert.equal(payloadFor(view('You received $5.00 from @bob'), false).title, 'You received $5.00');
  assert.equal(payloadFor(view('Money added', 'Money was added', '5000000'), false).title, 'You received $5.00');
  assert.equal(payloadFor(view('You received $5.00 from @bob'), true).title, 'You received $5.00 from @bob');
});
