
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { makeCtx } = require('./helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const { userFromSession } = require('../server/auth/login');
const { makePush } = require('../server/push');

const OPEN = [];
test.after(async () => { for (const c of OPEN) { try { await c(); } catch { /* closed */ } } });
const ADMIN = 'email:boss@mail.com';
const VAPID = { DOVI_VAPID_PUBLIC_KEY: 'BPub' + 'x'.repeat(80), DOVI_VAPID_PRIVATE_KEY: 'priv-not-real', DOVI_VAPID_SUBJECT: 'mailto:ops@dovi.finance' };
function boot({ admins = [ADMIN] } = {}) {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test' } });
  ctx.cfg.admins = admins;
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
    resolve({ ctx, sent, call, close, base });
  }));
}

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const types = (ctx, id) => ctx.db.prepare('SELECT type FROM notifications WHERE user_id = ? ORDER BY id').all(id).map((r) => r.type);

test('admin announce: the new GET route and the banner POST are 401 signed out and 403 for non-admins', async () => {
  const s = await boot();
  userFromSession(s.ctx, 'email:plain@mail.com');
  assert.equal((await s.call('GET', '/api/admin/announce')).status, 401);
  assert.equal((await s.call('GET', '/api/admin/announce', { identity: 'email:plain@mail.com' })).status, 403);
  assert.equal((await s.call('POST', '/api/admin/banner', { identity: 'email:plain@mail.com', body: { text: 'hi', notify: true } })).status, 403);
  assert.equal((await s.call('GET', '/api/admin/announce', { identity: ADMIN })).status, 200);
  await s.close();
});

test('admin announce: /api/me tells the app who is an admin, and only that person', async () => {
  const s = await boot();
  userFromSession(s.ctx, 'email:plain@mail.com'); userFromSession(s.ctx, ADMIN);
  const a = await (await s.call('GET', '/api/me', { identity: ADMIN })).json();
  const b = await (await s.call('GET', '/api/me', { identity: 'email:plain@mail.com' })).json();
  assert.equal(a.admin, true); assert.equal(b.admin, false);
  const byId = await boot({ admins: [] });
  const me = userFromSession(byId.ctx, ADMIN);
  byId.ctx.cfg.admins = ['user:' + me.id];
  assert.equal((await (await byId.call('GET', '/api/me', { identity: ADMIN })).json()).admin, true, 'user:<id> form works too');
  await s.close();
});

test('admin announce: a cross-site POST is refused (CSRF) and nothing is set', async () => {
  const s = await boot();
  const r = await fetch(s.base + '/api/admin/banner', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: 'dovi_sess=' + encodeURIComponent(s.ctx.sessions.mint(ADMIN)) }, body: JSON.stringify({ text: 'evil' }) });
  assert.equal(r.status, 403);
  const g = await (await s.call('GET', '/api/admin/announce', { identity: ADMIN })).json();
  assert.equal(g.banner, null);
  await s.close();
});

test('admin announce: counter limit is 200 characters on the server too', async () => {
  const s = await boot();
  await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'a'.repeat(260) } });
  const g = await (await s.call('GET', '/api/admin/announce', { identity: ADMIN })).json();
  assert.equal(g.banner.text.length, 200);
  await s.close();
});

test('admin announce: hours outside 1 to 336 are refused, valid hours set an expiry', async () => {
  const s = await boot();
  for (const h of [0, -3, 337, 1.5, 'abc']) assert.equal((await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'x', hours: h } })).status, 400, String(h));
  assert.equal((await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'x', hours: 336 } })).status, 200);
  assert.equal((await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'x', hours: null } })).status, 200);
  await s.close();
});

test('admin announce: notify off sets only the banner; notify on also notifies users', async () => {
  const s = await boot();
  const u = userFromSession(s.ctx, 'email:u1@mail.com');
  let r = await (await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Banner only', tone: 'warn' } })).json();
  await settle();
  assert.equal(r.banner.tone, 'warn'); assert.equal(r.announce, undefined);
  assert.deepEqual(types(s.ctx, u.id), []);
  r = await (await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'With notification', notify: true } })).json();
  assert.ok(r.announce.queued >= 2);
  await settle();
  assert.deepEqual(types(s.ctx, u.id), ['announcement']);
  const g = await (await s.call('GET', '/api/admin/announce', { identity: ADMIN })).json();
  assert.equal(g.users, r.announce.queued);
  const kinds = g.recent.map((x) => x.kind);
  assert.ok(kinds.includes('announce') && kinds.includes('banner.set'));
  const an = g.recent.find((x) => x.kind === 'announce');
  assert.ok(an.at > 0 && an.who && an.notified >= 1);
  await s.close();
});

test('admin announce: clear removes the live banner and is listed in recent', async () => {
  const s = await boot();
  await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Live one' } });
  const r = await (await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: '' } })).json();
  assert.equal(r.banner, null);
  const g = await (await s.call('GET', '/api/admin/announce', { identity: ADMIN })).json();
  assert.equal(g.banner, null);
  assert.equal(g.recent[0].kind, 'banner.clear');
  await s.close();
});

test('admin announce: a finished broadcast shows once, and one cut short by a restart shows as unfinished', async () => {
  const s = await boot();
  await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Finished one', notify: true } });
  await settle();
  const { audit } = require('../server/audit');
  audit(s.ctx.db, { actor: 'admin:1', action: 'admin.announce.start', data: { ref: 'news:cut', users: 7, text: 'Cut short' } });
  const g = await (await s.call('GET', '/api/admin/announce', { identity: ADMIN })).json();
  const ann = g.recent.filter((x) => x.kind === 'announce');
  assert.equal(ann.length, 2, 'the finished send is not listed twice');
  const cut = ann.find((x) => x.unfinished);
  assert.ok(cut && cut.queued === 7 && cut.text === 'Cut short');
  assert.ok(ann.some((x) => !x.unfinished && x.notified >= 1));
  assert.ok(g.recent.every((x) => x.kind !== 'announce.start'));
  await s.close();
});

test('admin announce: banner accepts safe https or /app link and rejects javascript: URLs', async () => {
  const s = await boot();
  const bad = await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'bad link', linkUrl: 'javascript:alert(1)' } });
  assert.equal(bad.status, 400);
  const ok = await s.call('POST', '/api/admin/banner', { identity: ADMIN, body: { text: 'Invite friends now', linkUrl: '/app#invite', linkLabel: 'Get link', notify: true } });
  assert.equal(ok.status, 200);
  const pub = await (await s.call('GET', '/api/banner')).json();
  assert.equal(pub.banner.linkUrl, '/app#invite');
  assert.equal(pub.banner.linkLabel, 'Get link');
  await s.close();
});

test('admin overview: returns live user metrics to admins only', async () => {
  const s = await boot();
  userFromSession(s.ctx, 'email:plain@mail.com');
  assert.equal((await s.call('GET', '/api/admin/overview')).status, 401);
  assert.equal((await s.call('GET', '/api/admin/overview', { identity: 'email:plain@mail.com' })).status, 403);
  const r = await s.call('GET', '/api/admin/overview', { identity: ADMIN });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(typeof j.totalUsers, 'number');
  assert.equal(typeof j.activeToday, 'number');
  assert.equal(Array.isArray(j.activeUsersToday), true);
  await s.close();
});
