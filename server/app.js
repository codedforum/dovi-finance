'use strict';
const path = require('node:path');
const { HttpError, makeRouter, json, readJson, readRaw, clientIp, makeLimiter, originOk, secHeaders, serveStatic } = require('./http');
const { sessionIdentity, sessionInfo, issueSession, cookieFor, clearCookie, COOKIE } = require('./auth/session');
const { loginWithIdentity, userFromSession } = require('./auth/login');
const { startXLogin, finishXLogin, XLoginError, safePath } = require('./auth/xlogin');
const passkey = require('./auth/passkey');
const txpin = require('./txpin');
const { resolveRecipient, lookupXHandle, localXIdentity } = require('./auth/resolve');
const waitlist = require('./waitlist');
const paylinks = require('./paylinks');
const contacts = require('./contacts');
const receipts = require('./receipts');
const giveaway = require('./giveaway');
const { parseUsd, formatUsd, MoneyError } = require('./money');
const { IdError, parseAddress } = require('./ids');
const { ChainNotLive } = require('./chains');
const { audit, recentAudit } = require('./audit');
const { setAddress, getAddress, userIdentities } = require('./identity');
const claims = require('./claims');
const send = require('./send');
const requests = require('./requests');
const batch = require('./batch');
const withdraw = require('./withdraw');
const intents = require('./intents');
const naira = require('./naira');
const cards = require('./cards');
const dynamicAccounts = require('./dynamic-accounts');
const treasury = require('./treasury');
const invoices = require('./invoices');
const payouts = require('./payouts');
const ledger = require('./ledger');
const rates = require('./rates');
const rails = require('./rails');
const webhooks = require('./webhooks');
const devkeys = require('./devkeys');
const controls = require('./controls');
const tokens = require('./tokens');
const stocknav = require('./stocknav');
const market = require('./market');
const aerodrome = require('./aerodrome');
const bills = require('./bills');
const onramp = require('./onramp');
const uniswap = require('./uniswapv3');
const swapselect = require('./swap-select');
const recovery = require('./recovery');
const swap = require('./swap');
const xpay = require('./xpay');
const agentkeys = require('./agentkeys');
const legal = require('./legal');
const unsub = require('./unsubscribe');
const datareq = require('./datarequests');
const mcp = require('./mcp');
const notifications = require('./notifications');
const { listActivity } = require('./activity');
const agent = require('./agent/engine');
const { earnings } = require('./indexer');
const morpho = require('./morpho');
const borrowmath = require('./borrow');
const borrowtx = require('./borrow-tx');

const PAGES = { '/': '/index.html', '/app': '/app.html', '/app/': '/app.html', '/help': '/help.html', '/terms': '/terms.html', '/privacy': '/privacy.html', '/notifications': '/notifications.html', '/live': '/live.html', '/announcement': '/announcement.html', '/proof': '/proof.html', '/developers': '/developers.html', '/fun': '/fun.html' };

const CDP_SDK_PINNED = 'https://esm.sh/@coinbase/cdp-core@0.0.128';
/* the wallet SDK is an exact version, never a floating one. An override is accepted only if it is an exact version of the same package or a path on this site */
function sdkUrl(ctx) {
  const o = String((ctx.env && ctx.env.DOVI_CDP_SDK_URL) || '').trim();
  return /^https:\/\/esm\.sh\/@coinbase\/cdp-core@\d+\.\d+\.\d+$/.test(o) || /^\/vendor\/[A-Za-z0-9._\/-]+\.m?js$/.test(o) ? o : CDP_SDK_PINNED;
}

function createApp(ctx) {
  const router = makeRouter();
  const hit = makeLimiter(ctx.now);
  const secure = ctx.cfg.publicUrl.startsWith('https://');
  const xsCookie = (nonce) => 'dovi_xs=' + nonce + '; Path=/; Max-Age=600; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
  const xsClear = () => 'dovi_xs=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
  const xsRead = (req) => { const m = /(?:^|;\s*)dovi_xs=([A-Za-z0-9_-]+)/.exec(req.headers.cookie || ''); return m ? m[1] : null; };

  const pub = (method, pattern, handler, opts) => router.add(method, pattern, handler, { ...opts, auth: false });
  const authed = (method, pattern, handler, opts) => router.add(method, pattern, handler, { ...opts, auth: true });
  /* Every admin route gets a bucket by default. An admin session can reach the expensive ones
     (a sweep, a ledger backfill, a user export), and none of the 23 had any limit at all. A route
     that wants its own bucket still wins, because its opts spread last. */
  const admin = (method, pattern, handler, opts) => router.add(method, pattern, handler, { rl: ['admin', 120], ...opts, auth: true, admin: true });

  pub('POST', '/api/csp-report', async ({ body }) => {
    const r = Array.isArray(body) ? (body[0] && body[0].body) : (body['csp-report'] || body);
    if (!r || typeof r !== 'object') return { ok: true };
    const clean = (v, n) => String(v == null ? '' : v).replace(/[^\x20-\x7e]/g, '').slice(0, n);
    const dir = clean(r['effective-directive'] || r.effectiveDirective || r['violated-directive'], 40);
    let blocked = clean(r['blocked-uri'] || r.blockedURL, 200);
    try { blocked = new URL(blocked).origin; } catch { /* keywords such as inline or eval stay as they are */ }
    if (!dir) return { ok: true };
    const k = 'csp:' + dir + '|' + blocked;
    const have = ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get(k);
    if (!have && ctx.db.prepare("SELECT COUNT(*) AS n FROM kv WHERE k LIKE 'csp:%'").get().n >= 300) return { ok: true };
    ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(kv.v AS INTEGER) + 1 AS TEXT), updated_at = excluded.updated_at').run(k, '1', ctx.now());
    return { ok: true };
  }, { rl: ['public', 60] });
  admin('GET', '/api/admin/csp', async () => ({ violations: ctx.db.prepare("SELECT k, v, updated_at FROM kv WHERE k LIKE 'csp:%' ORDER BY CAST(v AS INTEGER) DESC LIMIT 100").all().map((r) => { const [directive, blocked] = r.k.slice(4).split('|'); return { directive, blocked, count: Number(r.v), lastSeen: r.updated_at }; }) }));
  pub('GET', '/healthz', async () => ({ ok: true }));
  pub('GET', '/api/chains', async () => ({ chains: ctx.registry.publicView(), statusLine: ctx.registry.statusLine() }), { rl: ['public', 240] });
  pub('GET', '/api/status', async () => {
    const c = ctx.cfg.claim;
    return {
      environment: ctx.cfg.doviEnv, wallet: 'coinbase-cdp', walletless: true,
      live: ctx.registry.listChains().filter((x) => x.status === 'live').map((x) => x.id),
      soon: ctx.registry.listChains().filter((x) => x.status === 'soon').map((x) => x.id),
      statusLine: ctx.registry.statusLine(),
      claims: { enabled: !!c.contract && ctx.registry.isLive('base'), feeBps: Number(c.feeBps), feeMinMicro: c.feeMinMicro.toString(), maxFeeBps: Number(c.maxFeeBps), minAmountMicro: c.minAmountMicro.toString(), perClaimCapMicro: c.perClaimCapMicro.toString(), expirySeconds: c.expirySeconds, beta: c.beta === true },
      configDrift: Array.isArray(ctx.configDrift) ? ctx.configDrift : [],
      analytics: ctx.cfg.analytics && ctx.cfg.analytics.posthogKey ? { posthogKey: ctx.cfg.analytics.posthogKey, posthogHost: ctx.cfg.analytics.posthogHost } : null,
    };
  }, { rl: ['public', 240] });
  pub('GET', '/api/public/cdp-config', async () => ({
    enabled: Boolean(ctx.env.CDP_PROJECT_ID) || !!ctx.devMock, projectId: ctx.env.DOVI_CDP_PROJECT_ID || ctx.env.CDP_PROJECT_ID || null,
    sdkUrl: sdkUrl(ctx), chains: ctx.registry.listChains().filter((x) => x.status === 'live').map((x) => x.id),
    network: ctx.cfg.base.cdpNetwork, chainId: ctx.cfg.base.chainId, testnet: !!ctx.cfg.base.testnet,
    builderCode: (ctx.env && ctx.env.BASE_BUILDER_CODE) || 'bc_9f8u399o',
    googleClientId: ctx.env.GOOGLE_CLIENT_ID || null, emailAuth: true, lockEnabled: !!ctx.cfg.claim.lockEnabled, inviteOnly: !!ctx.cfg.inviteOnly, xAuth: !!(ctx.cfg.x.clientId && ctx.cfg.x.redirectUri), mock: !!ctx.devMock,
  }));

  const assertActive = (user) => { if (user && user.admin_frozen_at) throw new HttpError(423, 'account_on_hold', 'Your account is on hold, so sending is paused. Contact support from the Help page.'); if (user && user.frozen_at) throw new HttpError(423, 'account_frozen', 'Your account is frozen, so sending is paused. Unfreeze it in Account to continue.'); };
  const assertNotAdminHeld = (user) => { if (user && user.admin_frozen_at) throw new HttpError(423, 'account_on_hold', 'Your account is on hold, so this action is paused. Contact support from the Help page.'); };
  const relayInFlight = new Set();

  /* auth */
  pub('POST', '/api/auth/email/start', async ({ body }) => {
    let r;
    try { r = await ctx.emailOtp.start(body.email); } catch (e) { throw new HttpError(400, 'email_failed', String(e.message || 'Could not send the code.')); }
    return { ok: true, sent: r.sent };
  }, { rl: ['auth', 8] });
  pub('POST', '/api/auth/email/verify', async ({ body, user, req }) => {
    let v;
    try { v = ctx.emailOtp.verify(body.email, body.code); } catch (e) { throw new HttpError(400, 'bad_code', String(e.message || 'That code did not work.')); }
    if (body.link) {
      if (!user) throw new HttpError(401, 'sign_in_required', 'Sign in first.');
      let l;
      try { l = loginWithIdentity(ctx, { kind: 'email', providerId: v.email, label: v.email, linkToUserId: user.id }); } catch (e) {
        if (e && e.code === 'identity_taken') throw new HttpError(409, 'identity_taken', 'That email is already linked to another DOVI account.');
        throw e;
      }
      audit(ctx.db, { actor: 'user:' + user.id, action: 'auth.email.link' });
      return { ok: true, linked: true, email: v.email, label: l.label };
    }
    const l = loginWithIdentity(ctx, { kind: 'email', providerId: v.email, label: v.email, invite: body.invite });
    audit(ctx.db, { actor: 'user:' + l.user.id, action: 'auth.email' });
    return { ok: true, email: v.email, __cookie: issueSession(ctx, req, l.identity, { secure }) };
  }, { rl: ['auth', 12], soft: true });
  pub('POST', '/api/auth/google', async ({ body, req }) => {
    const clientId = ctx.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new HttpError(400, 'google_not_configured', 'Google sign in is not switched on yet.');
    let g;
    try { g = await ctx.googleAuth.verifyGoogleIdToken(body.credential, clientId); } catch (e) { throw new HttpError(401, 'google_failed', 'Google sign in did not work. Please try again.'); }
    const l = loginWithIdentity(ctx, { kind: 'google', providerId: g.sub, label: g.email || null, invite: body.invite });
    audit(ctx.db, { actor: 'user:' + l.user.id, action: 'auth.google' });
    return { ok: true, email: g.email, name: g.name, __cookie: issueSession(ctx, req, l.identity, { secure }) };
  }, { rl: ['auth', 12] });
  const xFailTo = (back, code) => {
    const safe = safePath(back || '/app');
    const h = safe.indexOf('#');
    const path = h < 0 ? safe : safe.slice(0, h);
    const hash = h < 0 ? '' : safe.slice(h);
    return path + (path.includes('?') ? '&' : '?') + 'login_error=' + encodeURIComponent(code || 'x_failed') + hash;
  };
  pub('GET', '/api/auth/x/start', async ({ user, query }) => {
    const back = query.get('return') || '/app';
    try {
      const inv = query.get('invite'); const { url, nonce } = startXLogin(ctx, { linkUserId: user ? user.id : null, returnTo: back, extra: inv && waitlist.normRef(inv) ? { kind: 'login', invite: waitlist.normRef(inv) } : null });
      return { __redirect: url, __cookie: xsCookie(nonce) };
    } catch (e) {
      if (e instanceof XLoginError) return { __redirect: xFailTo(back, e.code) };
      throw e;
    }
  }, { rl: ['auth', 12], soft: true });
  pub('GET', '/api/auth/x/callback', async ({ query, req }) => {
    let back = '/app';
    try {
      const r = await finishXLogin(ctx, { code: query.get('code'), state: query.get('state'), nonce: xsRead(req) });
      back = r.returnTo || '/app';
      if (r.extra && r.extra.kind === 'waitlist') { back = '/app'; throw new XLoginError('x_bad_state', 'That sign in link is not valid. Please try again.'); }
      const l = loginWithIdentity(ctx, { kind: 'x', providerId: r.xId, label: '@' + r.handle, linkToUserId: r.linkUserId, invite: r.extra && r.extra.invite });
      if (!r.linkUserId && l.user.display_name == null) ctx.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run('@' + r.handle, l.user.id);
      try { waitlist.join(ctx, { xId: r.xId, handle: r.handle, name: r.name, avatar: r.avatar }, r.extra && r.extra.invite, 'app'); } catch { /* avatar cache best effort */ }
      audit(ctx.db, { actor: 'user:' + l.user.id, action: 'auth.x' });
      if (r.linkUserId) {
        const h = back.indexOf('#'); const path = h < 0 ? back : back.slice(0, h); const hash = h < 0 ? '' : back.slice(h);
        return { __redirect: path + (path.includes('?') ? '&' : '?') + 'linked=x' + hash, __cookie: xsClear() };
      }
      return { __redirect: back, __cookie: [issueSession(ctx, req, l.identity, { secure }), xsClear()] };
    } catch (e) {
      if (e instanceof XLoginError || e.code === 'identity_taken' || e.code === 'invite_required') return { __redirect: xFailTo(e.returnTo || back, e.code) };
      throw e;
    }
  }, { rl: ['auth', 20] });

  /* passkeys */
  authed('POST', '/api/auth/passkey/begin', async ({ user }) => passkey.beginRegistration(ctx, user), { rl: ['auth', 30] });
  authed('POST', '/api/auth/passkey/finish', async ({ user, body }) => { const r = passkey.finishRegistration(ctx, user, body); audit(ctx.db, { actor: 'user:' + user.id, action: 'auth.passkey.add' }); return r; }, { rl: ['auth', 30] });
  authed('GET', '/api/auth/passkey/list', async ({ user }) => ({ passkeys: passkey.list(ctx, user) }));
  authed('POST', '/api/auth/passkey/remove', async ({ user, body }) => passkey.remove(ctx, user, body.credentialId), { rl: ['auth', 30] });
  pub('POST', '/api/auth/passkey/login/begin', async () => passkey.beginLogin(ctx), { rl: ['auth', 40] });
  pub('POST', '/api/auth/passkey/login/finish', async ({ body, req }) => {
    const r = passkey.finishLogin(ctx, body);
    audit(ctx.db, { actor: 'user:' + r.user.id, action: 'auth.passkey' });
    return { ok: true, __cookie: issueSession(ctx, req, r.identity, { secure }) };
  }, { rl: ['auth', 40] });

  /* waitlist (served on dovi.finance through a proxy) */
  const wlRedirect = () => (ctx.env && ctx.env.WAITLIST_X_REDIRECT_URI) || 'https://dovi.finance/api/waitlist/x/callback';
  pub('GET', '/api/waitlist/config', async () => ({
    x: !!(ctx.cfg.x.clientId && ctx.cfg.x.clientSecret), count: Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM waitlist').get().n),
  }), { rl: ['wl', 60] });
  pub('GET', '/api/waitlist/x/start', async ({ query }) => {
    let url; let nonce;
    try { ({ url, nonce } = startXLogin(ctx, { redirectUri: wlRedirect(), returnTo: '/waitlist', extra: { kind: 'waitlist', ref: waitlist.normRef(query.get('ref')) } })); } catch (e) { if (e instanceof XLoginError) return { __redirect: '/waitlist?error=' + encodeURIComponent(e.code) }; throw e; }
    return { __redirect: url, __cookie: xsCookie(nonce) };
  }, { rl: ['wl', 20] });
  pub('GET', '/api/waitlist/x/callback', async ({ query, req }) => {
    try {
      const r = await finishXLogin(ctx, { code: query.get('code'), state: query.get('state'), nonce: xsRead(req) });
      if (!r.extra || r.extra.kind !== 'waitlist') throw new XLoginError('x_bad_state', 'That sign in link is not valid.');
      const j = waitlist.join(ctx, r, r.extra.ref);
      if (j.created) audit(ctx.db, { actor: 'wl:' + j.row.id, action: 'waitlist.join', subject: j.row.referred_by ? 'ref:' + j.row.referred_by : null });
      return { __redirect: '/waitlist' + (j.created ? '?joined=1' : ''), __cookie: [waitlist.cookieFor(waitlist.mintSession(ctx.env, r.xId, ctx.now()), secure), xsClear()] };
    } catch (e) {
      if (e instanceof XLoginError) return { __redirect: '/waitlist?error=' + encodeURIComponent(e.code || 'x_failed') };
      throw e;
    }
  }, { rl: ['wl', 30] });
  pub('GET', '/api/waitlist/me', async ({ req }) => {
    const row = waitlist.me(ctx, req);
    if (!row) throw new HttpError(401, 'wl_sign_in_required', 'Sign in with X first.');
    ctx.db.prepare('UPDATE waitlist SET last_seen_at = ? WHERE id = ?').run(ctx.now(), row.id);
    return { profile: waitlist.profile(ctx, row) };
  }, { rl: ['wl', 60] });
  pub('POST', '/api/waitlist/email', async ({ req, body }) => {
    const row = waitlist.me(ctx, req);
    if (!row) throw new HttpError(401, 'wl_sign_in_required', 'Sign in with X first.');
    return { ok: true, profile: waitlist.profile(ctx, waitlist.setEmail(ctx, row, body && body.email)) };
  }, { rl: ['wl', 20] });
  pub('POST', '/api/waitlist/logout', async () => ({ ok: true, __cookie: waitlist.clearCookie(secure) }), { rl: ['wl', 30] });
  admin('GET', '/api/admin/waitlist', async () => ({
    count: Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM waitlist').get().n),
    withEmail: Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM waitlist WHERE email IS NOT NULL').get().n),
    referred: Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM waitlist WHERE referred_by IS NOT NULL').get().n),
    recent: ctx.db.prepare('SELECT id, x_handle, email, ref_code, referred_by, created_at FROM waitlist ORDER BY id DESC LIMIT 50').all(),
  }));

  pub('POST', '/api/auth/cdp-jwt', async ({ identity }) => {
    if (!identity) throw new HttpError(401, 'sign_in_required', 'Sign in first.');
    /* This JWT is the credential that opens the wallet, so a frozen account cannot mint one.
       Whoever holds a copied cookie therefore cannot obtain signing rights while it is frozen. */
    const owner = userFromSession(ctx, identity);
    if (owner && (owner.frozen_at || owner.admin_frozen_at)) throw new HttpError(423, owner.admin_frozen_at ? 'account_on_hold' : 'account_frozen', owner.admin_frozen_at ? 'Your account is on hold, so signing is paused. Contact support from the Help page.' : 'Your account is frozen, so signing is paused. Unfreeze it in Account to continue.');
    return { jwt: ctx.cdpAuth.mintFor(identity) };
  }, { rl: ['auth', 30] });
  pub('GET', '/api/auth/me', async ({ identity }) => ({ identity }), { rl: ['public', 240] });
  const handleLogout = async ({ req }) => {
    const info = sessionInfo(ctx, req);
    if (info && info.jti) ctx.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(ctx.now ? ctx.now() : Date.now(), info.jti);
    return { ok: true, __cookie: clearCookie({ secure }) };
  };
  pub('POST', '/api/auth/logout', handleLogout);
  pub('POST', '/api/auth/signout', handleLogout);
  pub('GET', '/.well-known/jwks.json', async () => ctx.cdpAuth.jwks(), { rl: ['public', 240] });

  /* me */
  authed('GET', '/api/me', async ({ user, identity }) => {
    const ids = userIdentities(ctx.db, user.id);
    const xId = ids.find((i) => i.kind === 'x');
    let avatarUrl = null;
    if (xId) {
      try {
        const w = ctx.db.prepare('SELECT avatar_url FROM waitlist WHERE x_id = ?').get(String(xId.provider_id));
        if (w && w.avatar_url) avatarUrl = w.avatar_url;
      } catch { /* ignore */ }
    }
    return {
      user: { id: user.id, frozen: !!user.frozen_at, held: !!user.admin_frozen_at, name: user.display_name, avatarUrl, identities: ids.map((i) => ({ kind: i.kind, label: i.label || i.provider_id })), address: getAddress(ctx.db, user.id, 'base') },
      unread: notifications.unreadCount(ctx.db, user.id),
      admin: require('./admincheck').isAdmin(ctx, user, identity),
    };
  });
  authed('GET', '/api/me/workspace', async ({ user }) => {
    const row = ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('ws:' + user.id);
    return { mode: row && row.v === 'business' ? 'business' : 'personal' };
  });
  authed('POST', '/api/me/workspace', async ({ user, body }) => {
    const mode = body.mode === 'business' ? 'business' : 'personal';
    ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').run('ws:' + user.id, mode, ctx.now());
    return { mode };
  }, { rl: ['money', 30] });
  authed('GET', '/api/me/summary', async ({ user }) => {
    const out = require('./me').summary(ctx, user);
    const x = userIdentities(ctx.db, user.id).find((i) => i.kind === 'x');
    out.profile = null;
    if (x) {
      try { out.profile = (await lookupXHandle(ctx, String(x.label || '').replace(/^@/, ''))).profile; } catch { out.profile = null; }
      const wl = ctx.db.prepare('SELECT avatar_url, name FROM waitlist WHERE x_id = ?').get(String(x.provider_id));
      if (out.profile && out.profile.avatarUrl && wl && out.profile.avatarUrl !== wl.avatar_url) {
        try { ctx.db.prepare('UPDATE waitlist SET avatar_url = ? WHERE x_id = ?').run(out.profile.avatarUrl, String(x.provider_id)); } catch { /* ignore */ }
      } else if ((!out.profile || !out.profile.avatarUrl) && wl && wl.avatar_url) {
        out.profile = Object.assign({ name: wl.name || user.display_name || x.label, handle: x.label }, out.profile || {}, { avatarUrl: wl.avatar_url });
      }
    }
    return out;
  }, { rl: ['money', 30] });
  authed('POST', '/api/me/address', async ({ user, body }) => {
    ctx.registry.assertLive('base');
    const a = parseAddress(body.address);
    setAddress(ctx.db, user.id, 'base', a, ctx.now());
    return { ok: true, address: a };
  }, { rl: ['auth', 20] });
  authed('GET', '/api/wallet/balance', async ({ query }) => {
    ctx.registry.assertLive('base');
    const a = parseAddress(query.get('address'));
    return { chain: 'base', symbol: 'USDC', micro: String(await (ctx.chain || ctx.reader).usdcBalance(a)) };
  }, { rl: ['bal', 240] });
  authed('POST', '/api/faucet/usdc', async ({ user, body }) => {
    if (!ctx.cfg.base.testnet) throw new HttpError(404, 'not_found', 'Not found.');
    const a = parseAddress(body.address);
    const c = await require('./drip').circleDrip(ctx, user.id, a).catch(() => null);
    if (c && c.usdc) return { ok: true, usdc: c.usdc, circle: true };
    const r = await (ctx.faucet || require('../lib/faucet')).requestTestUsdc(a);
    if (!r.granted) {
      const d = await require('./drip').starterDrip(ctx, user.id, a).catch(() => null);
      if (d && d.micro) return { ok: true, usdc: Number(d.micro) / 1e6, starter: true };
      throw new HttpError(429, 'faucet_limit', d && d.already ? 'You already got your starter test USDC. Get more from the Circle faucet at faucet.circle.com (20 at a time).' : 'The shared test faucet is at its limit right now. Get test USDC from the Circle faucet at faucet.circle.com (20 at a time).');
    }
    return { ok: true, usdc: r.granted };
  }, { rl: ['money', 3] });
  authed('POST', '/api/onramp/url', async ({ body }) => {
    ctx.registry.assertLive('base');
    if (ctx.cfg.base.testnet) return { url: 'https://faucet.circle.com/', faucet: true };
    return ctx.onramp.onrampUrl({ chain: 'base', address: parseAddress(body.address), provider: body.provider, amount: body.amount });
  }, { rl: ['money', 20] });
  pub('GET', '/api/onramp/providers', async () => { try { return { providers: ctx.onramp.providers() }; } catch { return { providers: [] }; } });


  authed('POST', '/api/topup/confirmed', async ({ user, body }) => {
    const address = parseAddress(body.address);
    const mine = getAddress(ctx.db, user.id, 'base');
    if (!mine || mine.toLowerCase() !== address.toLowerCase()) throw new HttpError(403, 'not_your_address', 'That address is not on your account.');
    let before; let after;
    try { before = BigInt(String(body.before || '0')); after = BigInt(String(body.after || '0')); }
    catch { throw new HttpError(400, 'bad_amount', 'Invalid balance snapshot.'); }
    if (after <= before) throw new HttpError(400, 'bad_topup', 'Nothing was added.');
    const current = BigInt(await (ctx.chain || ctx.reader).usdcBalance(address));
    const added = after - before < current - before ? after - before : current - before;
    if (added <= 0n) throw new HttpError(409, 'not_confirmed', 'We could not see that money arrive yet.');
    const ref = 'topup:' + address.toLowerCase() + ':' + after.toString();
    if (ctx.db.prepare("SELECT 1 FROM activity WHERE user_id = ? AND kind = 'topup' AND ref = ?").get(user.id, ref)) return { ok: true, duplicate: true };
    const prov = { faucet: 'Test faucet', coinbase: 'Coinbase', transak: 'Transak' }[String(body.provider)] || 'Add money';
    ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user.id, 'topup', ref, prov, added.toString(), 'done', ctx.now());
    try { ctx.notify(user.id, { type: 'payment_received', title: 'Money added', privateTitle: 'Money was added', body: prov + ' added it to your DOVI account.', amountMicro: added.toString(), ref, action: { label: 'View', href: '/app#activity' } }); } catch { /* the top-up is already recorded */ }
    return { ok: true, addedMicro: added.toString() };
  }, { rl: ['money', 30] });

  authed('GET', '/api/referral', async ({ user }) => {
    const row = waitlist.forAppUser(ctx, user.id);
    if (!row) return { linked: false };
    const p = waitlist.profile(ctx, row);
    const appInvited = Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM users WHERE invited_by = ?').get(row.id).n);
    return { linked: true, handle: p.handle, code: p.refCode, link: p.refLink, referrals: p.referrals + appInvited, appInvited, onWaitlist: row.source === 'waitlist', position: row.source === 'waitlist' ? p.position : null, email: row.email || null };
  }, { rl: ['money', 30] });

  /* sessions and notification settings */
  authed('GET', '/api/sessions', async ({ user, req }) => {
    const cur = sessionInfo(ctx, req);
    return { sessions: ctx.db.prepare('SELECT id, label, created_at, last_seen_at FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND created_at > ? ORDER BY last_seen_at DESC LIMIT 20').all(user.id, ctx.now() - 31 * 86400000).map((r) => ({ id: r.id, label: r.label || 'Device', createdAt: r.created_at, lastSeenAt: r.last_seen_at, current: !!(cur && cur.jti === r.id) })) };
  });
  authed('POST', '/api/sessions/:id/revoke', async ({ user, params, req }) => {
    const r = ctx.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(ctx.now(), String(params.id), user.id);
    if (!Number(r.changes)) throw new HttpError(404, 'not_found', 'That device was not found.');
    audit(ctx.db, { actor: 'user:' + user.id, action: 'session.revoke' });
    const cur = sessionInfo(ctx, req);
    return { ok: true, ...(cur && cur.jti === String(params.id) ? { __cookie: clearCookie({ secure }), signedOut: true } : {}) };
  }, { rl: ['auth', 30] });
  authed('POST', '/api/sessions/logout-all', async ({ user }) => {
    const now = ctx.now();
    ctx.db.prepare('UPDATE users SET sessions_valid_from = ? WHERE id = ?').run(now, user.id);
    ctx.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(now, user.id);
    audit(ctx.db, { actor: 'user:' + user.id, action: 'session.logout_all' });
    return { ok: true, __cookie: clearCookie({ secure }) };
  }, { rl: ['auth', 10] });
  const prefView = (userId) => { const p = ctx.db.prepare('SELECT * FROM notification_prefs WHERE user_id = ?').get(userId) || {}; return { money: p.money == null ? true : !!p.money, claims: p.claims == null ? true : !!p.claims, links: p.links == null ? true : !!p.links, news: p.news == null ? true : !!p.news, security: true, quietOn: !!p.quiet_on, quietStart: p.quiet_start == null ? 1320 : p.quiet_start, quietEnd: p.quiet_end == null ? 420 : p.quiet_end, tzOffset: p.tz_offset || 0 }; };
  authed('GET', '/api/notification-settings', async ({ user }) => prefView(user.id));
  authed('POST', '/api/notification-settings', async ({ user, body }) => {
    const cur = prefView(user.id);
    const bool = (v, d) => (v == null ? d : !!v);
    const mins = (v, d) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n < 1440 ? n : d; };
    const tz = Number(body.tzOffset); const tzOffset = Number.isInteger(tz) && tz >= -720 && tz <= 840 ? tz : cur.tzOffset;
    ctx.db.prepare('INSERT INTO notification_prefs (user_id, money, claims, links, news, quiet_on, quiet_start, quiet_end, tz_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET money = excluded.money, claims = excluded.claims, links = excluded.links, news = excluded.news, quiet_on = excluded.quiet_on, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, tz_offset = excluded.tz_offset')
      .run(user.id, bool(body.money, cur.money) ? 1 : 0, bool(body.claims, cur.claims) ? 1 : 0, bool(body.links, cur.links) ? 1 : 0, bool(body.news, cur.news) ? 1 : 0, bool(body.quietOn, cur.quietOn) ? 1 : 0, mins(body.quietStart, cur.quietStart), mins(body.quietEnd, cur.quietEnd), tzOffset);
    return prefView(user.id);
  }, { rl: ['money', 30] });

  /* web push: subscriptions belong to the signed-in user, private payloads by default */
  const pushApi = () => ctx.push || { enabled: false, publicKey: null };
  authed('GET', '/api/push/settings', async ({ user, query }) => {
    const p = pushApi();
    const ep = query.get('endpoint');
    return { enabled: !!p.enabled, publicKey: p.enabled ? p.publicKey : null, devices: p.enabled ? p.count(user.id) : 0, subscribed: !!(p.enabled && ep && p.has(user.id, ep)), showAmounts: p.enabled ? p.showAmounts(user.id) : false };
  });
  authed('POST', '/api/push/subscribe', async ({ user, body }) => {
    const p = pushApi();
    if (!p.enabled) throw new HttpError(503, 'push_unavailable', 'Notifications are not available right now.');
    const r = p.save(user.id, body.subscription, body.label);
    if (!r.ok) throw new HttpError(400, 'bad_subscription', 'That notification subscription is not valid.');
    audit(ctx.db, { actor: 'user:' + user.id, action: 'push.subscribe' });
    return { ok: true, devices: p.count(user.id) };
  }, { rl: ['push', 10] });
  authed('POST', '/api/push/unsubscribe', async ({ user, body }) => {
    const p = pushApi();
    if (!p.enabled) return { ok: true, removed: 0 };
    const removed = p.remove(user.id, body.all === true ? null : String(body.endpoint || ''));
    return { ok: true, removed, devices: p.count(user.id) };
  }, { rl: ['push', 20] });
  authed('POST', '/api/push/preferences', async ({ user, body }) => {
    const p = pushApi();
    if (!p.enabled) throw new HttpError(503, 'push_unavailable', 'Notifications are not available right now.');
    return { showAmounts: p.setShowAmounts(user.id, body.showAmounts === true) };
  }, { rl: ['push', 20] });
  authed('POST', '/api/push/test', async ({ user }) => {
    const p = pushApi();
    if (!p.enabled) throw new HttpError(503, 'push_unavailable', 'Notifications are not available right now.');
    const r = await p.sendRaw(user.id, { title: 'DOVI notifications are on', body: 'You will hear from us when money moves.', tag: 'dovi-test', url: '/app#you' });
    return { ok: true, sent: r.sent };
  }, { rl: ['push', 3] });

  /* account freeze. The point of the button is a session someone else is holding, so it has to
     remove capability and not just flag the row: every other device is signed out here, signing is
     refused while the flag is set (see /api/auth/cdp-jwt and the CDP proxy branch below), and
     unfreezing needs the transaction PIN or a passkey when the account has one. */
  authed('POST', '/api/account/freeze', async ({ req, user }) => {
    const now = ctx.now ? ctx.now() : Date.now();
    ctx.db.prepare('UPDATE users SET frozen_at = COALESCE(frozen_at, ?) WHERE id = ?').run(now, user.id);
    const info = sessionInfo(ctx, req);
    const keep = info && info.jti ? String(info.jti) : '';
    /* Revoke by session id, not by a timestamp: sessions_valid_from would also invalidate this
       session (its iat is second truncated), and the person frozen out needs it to unfreeze. */
    const off = ctx.db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?').run(now, user.id, keep);
    audit(ctx.db, { actor: 'user:' + user.id, action: 'account.freeze', data: { signedOut: Number(off.changes) || 0 } });
    try {
      const pin = ctx.db.prepare('SELECT 1 FROM tx_pins WHERE user_id = ?').get(user.id);
      const keys = ctx.db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(user.id);
      const proof = pin || (keys && Number(keys.n) > 0);
      ctx.notify(user.id, {
        type: 'system',
        title: 'Your account is frozen',
        privateTitle: 'Your account is frozen',
        body: proof ? 'Sending and signing are paused, and your other devices were signed out. Receive money as normal. To take a payment back, unfreeze first.' : 'Sending and signing are paused, and your other devices were signed out. Set a transaction PIN in Account so only you can unfreeze it.',
      });
    } catch { /* notify is best effort */ }
    return { ok: true, frozen: true };
  }, { rl: ['auth', 10] });
  authed('POST', '/api/account/unfreeze', async ({ user }) => {
    const r = ctx.db.prepare('UPDATE users SET frozen_at = NULL WHERE id = ? AND frozen_at IS NOT NULL').run(user.id);
    audit(ctx.db, { actor: 'user:' + user.id, action: 'account.unfreeze' });
    if (Number(r.changes)) { try { ctx.notify(user.id, { type: 'system', title: 'Your account is unfrozen', privateTitle: 'Your account is unfrozen', body: 'Sending and signing work again.', action: { label: 'Open', href: '/app#account' } }); } catch { /* the account is already unfrozen */ } }
    return { ok: true, frozen: false };
  }, { rl: ['auth', 10] });
  authed('GET', '/api/account/lock', async ({ user }) => txpin.status(ctx, user));
  authed('POST', '/api/account/pin', async ({ user, body }) => txpin.setPin(ctx, { userId: user.id, pin: body.pin, current: body.current }), { rl: ['auth', 10] });
  authed('POST', '/api/account/pin/check', async ({ user, body }) => txpin.checkPin(ctx, { userId: user.id, pin: body.pin }), { rl: ['auth', 15] });
  authed('POST', '/api/account/stepup/begin', async ({ user }) => passkey.beginStepUp(ctx, user), { rl: ['auth', 20] });
  authed('POST', '/api/account/stepup/finish', async ({ user, body }) => { passkey.finishStepUp(ctx, user, body); return { stepUp: txpin.issue(ctx, user.id) }; }, { rl: ['auth', 20] });

  /* proof receipt pages */
  authed('POST', '/api/receipts', async ({ user, body }) => receipts.create(ctx, { userId: user.id, claimId: body.claimId }), { rl: ['money', 20] });
  authed('POST', '/api/receipts/:code/revoke', async ({ user, params }) => receipts.revoke(ctx, { userId: user.id, code: params.code }), { rl: ['money', 20] });
  authed('GET', '/api/claims/:id/receipt', async ({ user, params }) => ({ receipt: receipts.forClaim(ctx, { userId: user.id, claimId: params.id }) }));
  pub('GET', '/api/receipt/:code', async ({ params }) => {
    const v = receipts.view(ctx, params.code);
    if (!v) throw new HttpError(404, 'receipt_off', 'This receipt link is not active.');
    return v;
  }, { rl: ['pay', 60] });

  /* giveaways */
  pub('GET', '/api/giveaway/:id', async ({ params }) => {
    const v = giveaway.publicView(ctx, params.id);
    if (!v) throw new HttpError(404, 'not_found', 'That giveaway was not found.');
    return v;
  }, { rl: ['pay', 60] });
  authed('GET', '/api/giveaways', async ({ user }) => {
    const x = require('./identity').userIdentities(ctx.db, user.id).find((i) => i.kind === 'x');
    return { enabled: !!ctx.cfg.giveaway, hasX: !!x, xHandle: x ? x.label : null, giveaways: giveaway.list(ctx, user.id), maxWinners: giveaway.MAX_WINNERS };
  });
  authed('POST', '/api/giveaways', async ({ user, body }) => {
    assertActive(user);
    if (!ctx.cfg.giveaway) throw new HttpError(503, 'giveaways_off', 'Giveaways are not switched on yet.');
    const tweetId = giveaway.tweetIdFromUrl(body.tweet);
    if (!tweetId) throw new HttpError(400, 'bad_tweet', 'Paste the link to your post, like https://x.com/you/status/123.');
    const winners = Number(body.winners); const hours = Number(body.hours);
    if (!Number.isInteger(winners) || winners < 1 || winners > giveaway.MAX_WINNERS) throw new HttpError(400, 'winners', 'Pick between 1 and ' + giveaway.MAX_WINNERS + ' winners.');
    if (!(hours >= 1 / 6 && hours <= 168)) throw new HttpError(400, 'duration', 'A giveaway runs from 10 minutes to 7 days.');
    const reqs = { like: !!body.like, rt: !!body.rt, comment: !!body.comment, quote: !!body.quote, follow: !!body.follow };
    if (!reqs.rt && !reqs.comment && !reqs.quote) throw new HttpError(400, 'requirements', 'Choose at least one thing that can be checked: retweet, reply or quote. Likes cannot be checked on X.');
    let prizeMicro = null; if (body.prize) prizeMicro = parseUsd(body.prize).toString();
    const x = require('./identity').userIdentities(ctx.db, user.id).find((i) => i.kind === 'x');
    if (!x) throw new HttpError(400, 'x_required', 'Link your X account first.');
    let t = null;
    try { t = ctx.engagement && ctx.engagement.tweet ? await ctx.engagement.tweet(tweetId) : null; } catch { t = null; }
    if (!t) throw new HttpError(503, 'cannot_check', 'I could not check that post right now. Try again in a minute.');
    if (String(t.authorId) !== String(x.provider_id)) throw new HttpError(403, 'not_your_post', 'That post is not from your linked X account.');
    if (t.isReply) throw new HttpError(400, 'not_original', 'Use the original post, not a reply.');
    const g = giveaway.create(ctx, { userId: user.id, tweetId, parsed: { winners, ms: Math.round(hours * 3600000), reqs, prizeMicro } });
    return { giveaway: g };
  }, { rl: ['money', 10] });
  authed('POST', '/api/giveaways/:id/cancel', async ({ user, params }) => ({ giveaway: giveaway.cancel(ctx, { userId: user.id, id: params.id }) }), { rl: ['money', 20] });
  authed('GET', '/api/giveaways/:id/pay', async ({ user, params }) => giveaway.payLines(ctx, { userId: user.id, id: params.id }));

  // A bare rate with no amount, and an amount-aware quote when one is given. Public and
  // rate limited: a partner can price a screen without a session.
  pub('GET', '/api/public/fx', async ({ query }) => {
    const amount = Number(query.get('amount'));
    if (!(amount > 0)) return require('./fx').ngnQuote(ctx);
    return require('./fx').quote(ctx, { side: String(query.get('side') || 'sell'), amount: Math.round(amount) });
  }, { rl: ['pay', 60] });
  pub('GET', '/api/public/stats', async () => require('./stats').cached(ctx), { rl: ['pay', 60] });
  let pubStocksCache = null;
  pub('GET', '/api/public/stocks', async () => {
    const now = ctx.now ? ctx.now() : Date.now();
    if (pubStocksCache && now - pubStocksCache.at < 30000) return pubStocksCache.v;
    const raw = tokens.options(ctx).tokens.filter((t) => !t.test);
    const syms = raw.map((t) => t.symbol);
    const [nav, sparks] = await Promise.all([
      stocknav.prices(ctx, syms).catch(() => ({})),
      stocknav.sparks(ctx, syms).catch(() => ({})),
    ]);
    const stocks = raw.map((t) => {
      const p = nav[t.symbol] || null;
      const pts = Array.isArray(sparks[t.symbol]) ? sparks[t.symbol] : [];
      const first = pts.length >= 2 ? pts[0] : null;
      const last = pts.length >= 2 ? pts[pts.length - 1] : null;
      const changePct = first && first > 0 && last != null ? Math.round(((last - first) / first) * 10000) / 100 : null;
      return { symbol: t.symbol, name: t.name, logo: t.logo || null, priceUsd: p && Number.isFinite(Number(p.priceUsd)) ? Number(p.priceUsd) : null, priceSource: p ? p.source : null, changePct, points: pts };
    }).sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));
    const out = { ok: true, market: market.state(now), stocks };
    pubStocksCache = { at: now, v: out };
    return out;
  }, { rl: ['pay', 60] });
  authed('GET', '/api/statements', async ({ user }) => ({ months: require('./statements').months(ctx, user.id) }));
  authed('GET', '/api/statements/:month/pdf', async ({ user, params, res }) => {
    const st = require('./statements').build(ctx, user.id, params.month);
    if (!st) throw new HttpError(404, 'bad_month', 'That month is not available.');
    audit(ctx.db, { actor: 'user:' + user.id, action: 'statement.pdf', subject: params.month });
    const pdf = require('./pdf').statementPdf(st);
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="dovi-statement-' + params.month + '.pdf"', 'content-length': pdf.length, 'cache-control': 'no-store', ...secHeaders() });
    res.end(pdf);
    return { __handled: true };
  }, { rl: ['money', 20] });
  authed('GET', '/api/statements/:month', async ({ user, params }) => {
    const st = require('./statements').build(ctx, user.id, params.month);
    if (!st) throw new HttpError(404, 'bad_month', 'That month is not available.');
    audit(ctx.db, { actor: 'user:' + user.id, action: 'statement.view', subject: params.month });
    return st;
  }, { rl: ['money', 30] });
  /* pay-me and payment links */
  pub('GET', '/api/pay/handle/:handle', async ({ req, params }) => {
    if (req.headers.origin && !originOk(req, ctx.cfg.publicUrl)) throw new HttpError(403, 'bad_origin', 'That request was blocked.');
    let x;
    try { const r = await resolveRecipient(ctx, '@' + String(params.handle).replace(/^@/, '').slice(0, 15)); x = { label: r.label, profile: r.profile || null }; } catch (e) { throw new HttpError(404, e.code || 'not_found', e.message || 'We could not find that account.'); }
    return { handle: x.label, profile: x.profile || null };
  }, { rl: ['x_lookup', 15] });
  pub('GET', '/api/paylinks/:code', async ({ params }) => {
    const v = paylinks.publicView(ctx, params.code);
    if (!v || !v.active) throw new HttpError(404, 'link_off', 'This payment link is not active.');
    let profile = null;
    try { profile = (await lookupXHandle(ctx, v.handle.replace(/^@/, ''))).profile || null; } catch { profile = null; }
    return { code: v.code, title: v.title, amountMicro: v.amountMicro, handle: v.handle, profile };
  }, { rl: ['pay', 40] });
  authed('GET', '/api/paylinks', async ({ user }) => ({ handle: paylinks.xHandleOf(ctx, user.id), payMeUrl: paylinks.xHandleOf(ctx, user.id) ? ctx.cfg.payBaseUrl + '/pay/' + paylinks.xHandleOf(ctx, user.id).replace(/^@/, '') : null, links: paylinks.list(ctx, user.id) }));
  authed('POST', '/api/paylinks', async ({ user, body }) => {
    const made = paylinks.create(ctx, { userId: user.id, title: body.title, amountMicro: body.amount ? parseUsd(body.amount) : null });
    return { link: paylinks.list(ctx, user.id).find((x) => x.code === made.code) };
  }, { rl: ['money', 20] });
  authed('POST', '/api/paylinks/:code/active', async ({ user, params, body }) => ({ link: paylinks.setActive(ctx, { userId: user.id, code: params.code, active: !!body.active }) }), { rl: ['money', 30] });

  /* Contacts: a shortcut for typing, resolved by the same code as a typed handle. */
  authed('GET', '/api/contacts', async ({ user }) => contacts.list(ctx, user.id), { rl: ['bal', 120] });
  authed('POST', '/api/contacts', async ({ user, body }) => {
    const r = await resolveRecipient(ctx, body.to);
    return contacts.add(ctx, { userId: user.id, kind: r.kind, providerId: r.providerId, label: body.label || r.label });
  }, { rl: ['money', 30] });
  authed('DELETE', '/api/contacts/:id', async ({ user, params }) => contacts.remove(ctx, { userId: user.id, id: params.id }), { rl: ['money', 30] });

  authed('GET', '/api/recipients/recent', async ({ user }) => ({
    recent: ctx.db.prepare("SELECT counterparty AS label, MAX(created_at) AS at FROM activity WHERE user_id = ? AND counterparty IS NOT NULL AND counterparty != '' AND kind IN ('send', 'claim_funded') GROUP BY counterparty ORDER BY at DESC LIMIT 6").all(user.id).map((r) => ({ label: r.label })),
  }));

  /* claims and sends */
  authed('POST', '/api/claims/resolve', async ({ body }) => {
    const r = await resolveRecipient(ctx, body.to);
    return { kind: r.kind, label: r.label, hasAccount: !!r.existingUserId };
  }, { rl: ['money', 40] });
  authed('POST', '/api/recipient/preview', async ({ body }) => {
    const r = await resolveRecipient(ctx, body.to);
    return { kind: r.kind, label: r.label, hasAccount: !!r.existingUserId, profile: r.profile || null };
  }, { rl: ['money', 40] });
  authed('POST', '/api/claims/:id/auto-cancel', async ({ user, params }) => require('./autorelease').cancelAuto(ctx, { claimId: params.id, userId: user.id }), { rl: ['money', 30] });
  authed('POST', '/api/claims/:id/release', async ({ user, params }) => { assertActive(user); return claims.release(ctx, { claimId: params.id, userId: user.id }); }, { rl: ['money', 60] });
  authed('POST', '/api/batches/:id/release', async ({ user, params }) => { assertActive(user); return batch.releaseBatch(ctx, { batchId: params.id, userId: user.id }); }, { rl: ['money', 30] });
  authed('POST', '/api/claims/draft', async ({ user, body }) => {
    assertActive(user);
    const amount = parseUsd(body.amount);
    const pl = body.paylink ? paylinks.forPayment(ctx, { code: String(body.paylink), payerId: user.id, amountMicro: amount }) : null;
    const r = await resolveRecipient(ctx, pl ? pl.to : body.to);
    const d = claims.createDraft(ctx, { userId: user.id, senderAddress: body.address, kind: r.kind, providerId: r.providerId, label: r.label, amountMicro: amount, idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey).slice(0, 80) : null, note: body.note || (pl ? pl.link.title : undefined), lockSeconds: body.lockHours ? Math.round(Number(body.lockHours) * 3600) : null, needsRelease: !!body.payOnDelivery, autoRelease: body.autoRelease && body.autoRelease.mode === 'time' ? { mode: 'time', at: Number(body.autoRelease.at) } : null });
    if (pl && d && d.claimId) paylinks.record(ctx, { paylinkId: pl.link.id, kind: 'claim', ref: d.claimId, amountMicro: amount, payerUserId: user.id });
    return d;
  }, { rl: ['money', 30] });
  authed('GET', '/api/claims/incoming', async ({ user }) => ({ incoming: claims.incomingFor(ctx, user.id) }), { rl: ['bal', 240] });
  authed('POST', '/api/claims/:id/funded', async ({ user, params, body }) => claims.confirmFunded(ctx, { claimId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 60] });
  pub('GET', '/api/claims/:id', async ({ params }) => {
    const v = claims.publicView(ctx, params.id);
    if (v.kind === 'x') {
      const h = String(v.to || '').replace(/^@/, '');
      try { v.toProfile = (await lookupXHandle(ctx, h)).profile; }
      catch {
        const local = localXIdentity(ctx.db, h);
        v.toProfile = (local && local.profile) || (/^[A-Za-z0-9_]{1,15}$/.test(h) ? { name: '', avatarUrl: 'https://unavatar.io/x/' + encodeURIComponent(h) + '?fallback=false', followers: null, verified: false, bio: '' } : null);
      }
    }
    return v;
  }, { rl: ['public', 120] });
  authed('GET', '/api/claims/:id/detail', async ({ user, params }) => claims.detailFor(ctx, params.id, user.id), { rl: ['money', 60] });
  authed('POST', '/api/claims/:id/prepare-claim', async ({ user, params, body }) => { assertNotAdminHeld(user); return claims.prepareClaim(ctx, { claimId: params.id, userId: user.id, recipientAddress: body.address }); }, { rl: ['money', 20] });
  authed('POST', '/api/claims/:id/relay-claim', async ({ user, params, body }) => {
    assertNotAdminHeld(user);
    const mine = getAddress(ctx.db, user.id, 'base');
    if (!mine) throw new HttpError(409, 'no_wallet', 'Your wallet is still being created. Try again in a moment.');
    if (body && body.address && parseAddress(body.address).toLowerCase() !== mine.toLowerCase()) {
      throw new HttpError(403, 'not_your_address', 'That address is not on your account.');
    }
    if (!ctx.executor || typeof ctx.executor.claimFor !== 'function') {
      throw new HttpError(503, 'relay_unavailable', 'Gasless claim relay is temporarily unavailable. Please try again in a moment.');
    }
    const prep = await claims.prepareClaim(ctx, { claimId: params.id, userId: user.id, recipientAddress: mine });
    const lockKey = 'usdc:' + prep.claimId;
    if (relayInFlight.has(lockKey)) throw new HttpError(409, 'relay_in_progress', 'This claim is already being submitted. Wait a few seconds.');
    relayInFlight.add(lockKey);
    try {
      const sent = await ctx.executor.claimFor({ id: prep.claimId, recipient: mine, deadline: prep.deadline, attestation: prep.attestation });
      audit(ctx.db, { actor: 'user:' + user.id, action: 'claim.relayed', subject: prep.claimId, data: { claimId: prep.claimId, txHash: sent.txHash, recipient: mine } });
      return await claims.confirmClaimed(ctx, { claimId: prep.claimId, userId: user.id, txHash: sent.txHash });
    } finally {
      relayInFlight.delete(lockKey);
    }
  }, { rl: ['money', 10] });
  authed('POST', '/api/claims/:id/claimed', async ({ user, params, body }) => claims.confirmClaimed(ctx, { claimId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 60] });
  authed('POST', '/api/claims/:id/prepare-reclaim', async ({ user, params }) => { assertNotAdminHeld(user); return claims.prepareReclaimChecked(ctx, { claimId: params.id, userId: user.id }); }, { rl: ['money', 20] });
  authed('POST', '/api/claims/:id/reclaimed', async ({ user, params, body }) => claims.confirmReclaimed(ctx, { claimId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 60] });
  /* swap in the test pool */
  authed('GET', '/api/swap/options', async () => swap.options(ctx), { rl: ['bal', 120] });
  authed('POST', '/api/swap/quote', async ({ body }) => { const q = await swap.quote(ctx, { from: body.from, to: body.to, amount: body.amount, slippageBps: body.slippageBps }); return q.view; }, { rl: ['bal', 120] });
  authed('POST', '/api/swap/prepare', async ({ user, body }) => { assertActive(user); return swap.prepare(ctx, { userId: user.id, from: body.from, to: body.to, amount: body.amount, address: body.address, slippageBps: body.slippageBps }); }, { rl: ['money', 30] });
  authed('POST', '/api/swap/confirmed', async ({ user, body }) => swap.confirm(ctx, { userId: user.id, from: body.from, to: body.to, amount: body.amount, address: body.address }), { rl: ['money', 60] });
  /* account recovery */
  authed('POST', '/api/recovery/request', async ({ user, body }) => recovery.request(ctx, { requesterUserId: user.id, lost: body.lost, note: body.note }), { rl: ['auth', 5] });
  authed('GET', '/api/recovery/mine', async ({ user }) => ({ enabled: !!ctx.cfg.recovery.enabled, mine: recovery.mine(ctx, user.id), incoming: recovery.incomingFor(ctx, user.id) }), { rl: ['bal', 60] });
  authed('POST', '/api/recovery/:id/complete', async ({ user, params }) => recovery.complete(ctx, { id: params.id, requesterUserId: user.id }), { rl: ['auth', 10] });
  authed('POST', '/api/recovery/:id/cancel', async ({ user, params }) => recovery.cancelByOwner(ctx, { userId: user.id, id: params.id }), { rl: ['auth', 10] });
  pub('POST', '/api/recovery/cancel', async ({ body }) => recovery.cancelByToken(ctx, { token: String(body.token || '').slice(0, 80) }), { rl: ['auth', 10] });
  admin('GET', '/api/admin/recovery', async () => ({ requests: recovery.adminList(ctx) }));
  admin('POST', '/api/admin/recovery/:id/approve', async ({ user, params, body }) => recovery.approve(ctx, { id: params.id, actor: 'admin:' + user.id, revokeLost: body.revokeLost !== false }));
  admin('POST', '/api/admin/recovery/:id/reject', async ({ user, params, body }) => recovery.reject(ctx, { id: params.id, actor: 'admin:' + user.id, reason: body.reason }));
  /* extra tokens */
  authed('GET', '/api/tokens', async ({ user }) => {
    const o = tokens.options(ctx);
    const addr = getAddress(ctx.db, user.id, 'base');
    // A USD price per asset, from the Chainlink NAV feed on Base. Unknown is null, never zero.
    let prices = {};
    try { prices = await stocknav.prices(ctx, o.tokens.map((t) => t.symbol)); } catch (e) { prices = {}; }
    const priced = o.tokens.map((t) => Object.assign({}, t, {
      priceUsd: prices[t.symbol] ? prices[t.symbol].priceUsd : null,
      priceAt: prices[t.symbol] ? prices[t.symbol].updatedAt : null,
      priceStale: prices[t.symbol] ? prices[t.symbol].stale : null,
      priceSource: prices[t.symbol] ? prices[t.symbol].source : null,
    }));
    return { ...o, market: market.state(ctx.now ? ctx.now() : Date.now()), tokens: priced, balances: o.enabled && addr ? await tokens.balances(ctx, addr) : {} };
  }, { rl: ['bal', 120] });
  // Buy a tokenized stock with USDC, quoted and built on chain from Aerodrome reserves.
  // No aggregator API: the venue, the pools, the fee and the NAV price are all read live.
  // Two venues, both quoted on chain, neither behind an API key. The better usable fill wins.
  /* One quote path for both directions. Buying is sized in dollars; selling is sized in the token's
     own base units, because a holder thinks in shares and not in what they are worth today. */
  async function stockQuote({ symbol, usd = null, units = null, direction = 'buy' }) {
    const t = tokens.options(ctx).tokens.find((x) => String(x.symbol).toUpperCase() === String(symbol).toUpperCase());
    if (!t) return { error: 'unknown_token' };
    if (direction === 'buy' && (!(usd > 0) || usd > 10000)) return { error: 'bad_amount' };
    let amountInMicro;
    if (direction === 'sell') {
      amountInMicro = String(units == null ? '' : units).trim();
      if (!/^\d+$/.test(amountInMicro) || BigInt(amountInMicro) <= 0n) return { error: 'bad_amount' };
    } else amountInMicro = String(Math.round(usd * 1e6));
    const nav = await stocknav.prices(ctx, [t.symbol]);
    const navPrice = (nav[t.symbol] || {}).priceUsd || null;
    const [a, u, cl] = await Promise.all([
      aerodrome.quote(ctx.cfg, { token: t.address, amountInMicro, decimals: t.decimals, navPrice, direction }).catch(() => null),
      uniswap.quote(ctx.cfg, { token: t.address, amountInMicro, decimals: t.decimals, navPrice, direction }).catch(() => null),
      // Concentrated liquidity is where these tokens actually trade, so it is asked first class.
      require('./slipstream').quote(ctx.cfg, { token: t.address, usdc: ctx.cfg.base.usdc, amountInMicro, decimals: t.decimals, navPrice, direction }).catch(() => null),
    ]);
    const best = swapselect.choose([a, u, cl].filter(Boolean));
    if (!best) return { error: 'no_route' };
    // The session travels with the quote, so the screen can say "overnight" or "closed" rather
    // than presenting an untested price as if the book were live.
    return { token: t, amountInMicro, best, market: market.state(ctx.now ? ctx.now() : Date.now()) };
  }

  authed('GET', '/api/stocks/swap/quote', async ({ query }) => {
    const r = await stockQuote({ symbol: query.get('symbol'), usd: Number(query.get('usd')) });
    if (r.error) return { ok: false, error: r.error };
    // The floor is stated with the quote, not left for the build to invent, so the sheet can name
    // the worst fill the person is about to accept. Aerodrome quotes carry their own; Uniswap's is
    // the same one percent that its build would apply.
    const minOut = r.best.minOut || String((BigInt(r.best.amountOut) * 99n) / 100n);
    return Object.assign({ ok: true, symbol: r.token.symbol, name: r.token.name, decimals: r.token.decimals, venue: r.best.venue, usable: r.best.usable === true, minOut, market: r.market }, r.best);
  }, { rl: ['bal', 60] });

  authed('POST', '/api/stocks/swap/build', async ({ user, body }) => {
    assertActive(user);
    const r = await stockQuote({ symbol: body.symbol, usd: Number(body.usd) });
    if (r.error) return { ok: false, error: r.error };
    if (r.best.usable !== true) return { ok: false, error: r.best.reason || 'thin_liquidity', venue: r.best.venue, impactPct: r.best.impactPct };
    try { market.assertTradable(ctx, r.token.symbol); } catch (e) { return { ok: false, error: e.code, message: e.message, market: r.market }; }
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) return { ok: false, error: 'no_wallet' };
    const args = { token: r.token.address, amountInMicro: r.amountInMicro, minOutMicro: body.minOut ? String(body.minOut) : null, recipient: addr };
    // Build with the venue that won the quote, so what was shown is what gets signed.
    let built;
    try {
      const common = Object.assign({ quote: r.best, usdc: ctx.cfg.base.usdc, decimals: r.token.decimals }, args);
      built = r.best.venue === 'uniswap' ? await uniswap.build(ctx.cfg, common)
        : r.best.venue === 'aero-cl' ? await require('./slipstream').build(ctx.cfg, common)
        : await aerodrome.build(ctx.cfg, common);
    } catch (e) {
      // A refusal is a real answer, not a crash: the pool moved, the amount is off, or the route
      // is gone. Say which, so the sheet can offer a next step instead of "Something went wrong".
      const code = String((e && e.message) || 'build_failed');
      const why = code === 'swap_thin_liquidity' ? 'The pool is too thin for this size right now. Try a smaller amount.'
        : code === 'swap_no_price' ? 'The market price is not available right now, so this trade cannot be priced.'
        : code === 'no_route' ? 'There is no route for this trade right now.'
        : code === 'swap_bad_min_out' ? 'The amount is too small to protect with a minimum. Try a slightly larger amount.'
        : 'The trade could not be prepared. Try again in a moment.';
      return { ok: false, error: code, message: why, venue: r.best.venue };
    }
    return Object.assign({ ok: true, symbol: r.token.symbol, name: r.token.name, usd: Number(body.usd), venue: r.best.venue }, built);
  }, { rl: ['money', 30] });

  /* Flash, the aggregated market venue, for the size our own pools cannot fill well. The key stays
     here; the browser gets a price, the transactions to send, and the payload to sign. */
  const flash = require('./flash');
  authed('GET', '/api/stocks/flash/quote', async ({ user, query }) => {
    if (!flash.enabled(ctx.env)) return { ok: false, error: 'off' };
    const t = tokens.options(ctx).tokens.find((x) => String(x.symbol).toUpperCase() === String(query.get('symbol')).toUpperCase());
    if (!t) return { ok: false, error: 'unknown_token' };
    const direction = query.get('units') != null ? 'sell' : 'buy';
    const amountInMicro = direction === 'sell' ? String(query.get('units') || '').trim() : String(Math.round(Number(query.get('usd')) * 1e6));
    if (!/^\d+$/.test(amountInMicro) || BigInt(amountInMicro) <= 0n) return { ok: false, error: 'bad_amount' };
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) return { ok: false, error: 'no_wallet' };
    try {
      const q = await flash.quote(ctx.env, { token: t.address, usdc: ctx.cfg.base.usdc, amountInMicro, direction, decimals: t.decimals, funder: addr });
      return Object.assign({ ok: true, symbol: t.symbol, name: t.name, decimals: t.decimals, address: addr }, q);
    } catch (e) { return { ok: false, error: e.code || 'flash_failed', message: e.message }; }
  }, { rl: ['bal', 40] });

  // The approval the order needs, read from the chain so the sheet can wait for it to land
  // instead of signing an order the settlement would then fail to pull funds for.
  authed('GET', '/api/stocks/flash/allowance', async ({ user, query }) => {
    const t = tokens.options(ctx).tokens.find((x) => String(x.symbol).toUpperCase() === String(query.get('symbol')).toUpperCase());
    if (!t) return { ok: false, error: 'unknown_token' };
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) return { ok: false, error: 'no_wallet' };
    const spender = parseAddress(query.get('spender'));
    const token = query.get('direction') === 'sell' ? t.address : ctx.cfg.base.usdc;
    try { return { ok: true, allowance: String(await ctx.chain.tokenAllowance(token, addr, spender)) }; } catch { return { ok: false, error: 'unreadable' }; }
  }, { rl: ['bal', 60] });

  authed('POST', '/api/stocks/flash/order', async ({ user, body }) => {
    assertActive(user);
    if (!flash.enabled(ctx.env)) return { ok: false, error: 'off' };
    const t = tokens.options(ctx).tokens.find((x) => String(x.symbol).toUpperCase() === String(body.symbol).toUpperCase());
    if (!t) return { ok: false, error: 'unknown_token' };
    const direction = body.direction === 'sell' ? 'sell' : 'buy';
    const amountInMicro = String(body.amountInMicro || '').trim();
    if (!/^\d+$/.test(amountInMicro) || BigInt(amountInMicro) <= 0n) return { ok: false, error: 'bad_amount' };
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) return { ok: false, error: 'no_wallet' };
    try {
      const r = await flash.order(ctx.env, {
        targetAsset: t.address, contraAsset: ctx.cfg.base.usdc, side: direction,
        // The size is rebuilt here from the base units, never taken from the client.
        qty: flash.qtyText(amountInMicro, direction, t.decimals),
        funderAddress: addr, quoteId: body.quoteId || null,
        evmOrderTypedData: body.orderTypedData || null, userSignature: body.userSignature,
        evmPermitTypedData: body.permitTypedData || null, evmPermitSignature: body.permitSignature || null,
        maxSlippage: body.maxSlippage || null,
      });
      // The fill is booked from the chain like every other trade, so this only nudges it.
      setTimeout(() => { try { require('./positions').sync(ctx, { userId: user.id, symbol: t.symbol }).catch(() => {}); } catch { /* the order is what matters */ } }, 4000);
      return Object.assign({ ok: true, symbol: t.symbol }, r);
    } catch (e) { return { ok: false, error: e.code || 'flash_failed', message: e.message }; }
  }, { rl: ['money', 20] });

  /* Selling a held stock back to USDC. Sized in token units, and checked against the chain balance
     rather than the database, so a position the reader has not caught up with cannot be oversold. */
  authed('GET', '/api/stocks/sell/quote', async ({ user, query }) => {
    const r = await stockQuote({ symbol: query.get('symbol'), units: query.get('units'), direction: 'sell' });
    if (r.error) return { ok: false, error: r.error };
    const addr = getAddress(ctx.db, user.id, 'base');
    let held = '0';
    try { held = String(await ctx.chain.tokenBalance(r.token.address, addr)); } catch (e) { held = '0'; }
    if (BigInt(r.amountInMicro) > BigInt(held)) return { ok: false, error: 'over_held', held };
    const minOut = r.best.minOut || String((BigInt(r.best.amountOut) * 99n) / 100n);
    return Object.assign({ ok: true, symbol: r.token.symbol, name: r.token.name, decimals: r.token.decimals, units: r.amountInMicro, held, venue: r.best.venue, usable: r.best.usable === true, minOut, market: r.market }, r.best);
  }, { rl: ['bal', 60] });

  authed('POST', '/api/stocks/sell/build', async ({ user, body }) => {
    assertActive(user);
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) return { ok: false, error: 'no_wallet' };
    const r = await stockQuote({ symbol: body.symbol, units: body.units, direction: 'sell' });
    if (r.error) return { ok: false, error: r.error };
    let held;
    try { held = await ctx.chain.tokenBalance(r.token.address, addr); } catch (e) { held = 0n; }
    if (BigInt(r.amountInMicro) > BigInt(held)) return { ok: false, error: 'over_held', held: String(held) };
    if (r.best.usable !== true) return { ok: false, error: r.best.reason || 'thin_liquidity', venue: r.best.venue, impactPct: r.best.impactPct };
    try { market.assertTradable(ctx, r.token.symbol); } catch (e) { return { ok: false, error: e.code, message: e.message, market: r.market }; }
    const args = { token: r.token.address, amountInMicro: r.amountInMicro, minOutMicro: body.minOut ? String(body.minOut) : null, recipient: addr, direction: 'sell' };
    const common = Object.assign({ quote: r.best, usdc: ctx.cfg.base.usdc, decimals: r.token.decimals }, args);
    let built;
    try {
      built = r.best.venue === 'uniswap' ? await uniswap.build(ctx.cfg, common)
        : r.best.venue === 'aero-cl' ? await require('./slipstream').build(ctx.cfg, common)
        : await aerodrome.build(ctx.cfg, common);
    } catch (e) {
      const code = String((e && e.message) || 'build_failed');
      const why = code === 'swap_thin_liquidity' ? 'The pool is too thin for this size right now. Try a smaller amount.'
        : code === 'swap_no_price' ? 'The market price is not available right now, so this trade cannot be priced.'
        : code === 'no_route' ? 'There is no route for this trade right now.'
        : code === 'swap_bad_min_out' ? 'The amount is too small to protect with a minimum. Try a slightly larger amount.'
        : 'The trade could not be prepared. Try again in a moment.';
      return { ok: false, error: code, message: why, venue: r.best.venue };
    }
    return Object.assign({ ok: true, symbol: r.token.symbol, name: r.token.name, units: r.amountInMicro, venue: r.best.venue }, built);
  }, { rl: ['money', 30] });

  /* holdings, read back from the chain so a closed tab cannot lose a buy */
  authed('GET', '/api/stocks/positions', async ({ user }) => ({ ok: true, ...(await require('./positions').list(ctx, user.id)) }), { rl: ['bal', 120] });
  // Every stock trade in one list, so history does not mean opening each stock in turn.
  authed('GET', '/api/stocks/orders', async ({ user, query }) => Object.assign({ ok: true }, require('./positions').orders(ctx, { userId: user.id, limit: query.get('limit'), before: query.get('before') })), { rl: ['bal', 60] });

  authed('POST', '/api/stocks/positions/sync', async ({ user, body }) => {
    assertActive(user);
    // Both directions are read back the same way, so the caller says which one happened. Without
    // this a sale was never booked: the position never fell and no sell notice was ever written.
    const positions = require('./positions');
    const walk = body.direction === 'sell' ? positions.syncSell : positions.sync;
    return Object.assign({ ok: true }, await walk(ctx, { userId: user.id, symbol: body.symbol }));
  }, { rl: ['bal', 60] });

  /* A day of oracle closes per stock, for the sparkline on the list. One request for the whole
     screen, and every value is the same feed the trade screens quote from. */
  authed('GET', '/api/stocks/sparks', async () => {
    const list = tokens.options(ctx).tokens.filter((t) => !t.test).map((t) => t.symbol);
    let sparks = {};
    try { sparks = await stocknav.sparks(ctx, list); } catch { sparks = {}; }
    const out = {};
    for (const s of list) {
      const p = sparks[s] || [];
      if (p.length < 2) continue;
      const first = p[0]; const last = p[p.length - 1];
      out[s] = { points: p, changePct: first > 0 ? Math.round(((last - first) / first) * 10000) / 100 : null };
    }
    return { ok: true, sparks: out };
  }, { rl: ['bal', 60] });

  authed('GET', '/api/stocks/research', async ({ user }) => ({ ok: true, ...require('./positions').research(ctx, user.id) }), { rl: ['bal', 60] });

  /* One stock, in full: the definitive NAV price and its chart, the on-chain price for a size you
     would actually trade, your own position, and your fills. `swap` and `sell` are two segments and
     so are matched before this one. */
  authed('GET', '/api/stocks/:symbol', async ({ user, params, query }) => {
    const t = tokens.options(ctx).tokens.find((x) => String(x.symbol).toUpperCase() === String(params.symbol).toUpperCase());
    if (!t) return { ok: false, error: 'unknown_token' };
    const range = String(query.get('range') || '1D').toUpperCase();
    const probeUsd = Math.min(25, Math.max(1, Number(query.get('usd')) || 10));
    const addr = getAddress(ctx.db, user.id, 'base');
    const [nav, q, q10, q50, q250, ser, held, liveQty] = await Promise.all([
      stocknav.prices(ctx, [t.symbol]).catch(() => ({})),
      stockQuote({ symbol: t.symbol, usd: probeUsd }).catch(() => ({ error: 'no_route' })),
      probeUsd === 10 ? Promise.resolve(null) : stockQuote({ symbol: t.symbol, usd: 10 }).catch(() => ({ error: 'no_route' })),
      stockQuote({ symbol: t.symbol, usd: 50 }).catch(() => ({ error: 'no_route' })),
      stockQuote({ symbol: t.symbol, usd: 250 }).catch(() => ({ error: 'no_route' })),
      stocknav.series(ctx, t.symbol, range).catch(() => ({ range, points: [], changePct: null })),
      require('./positions').list(ctx, user.id).catch(() => ({ positions: [] })),
      (addr && ctx.chain && typeof ctx.chain.tokenBalance === 'function')
        ? ctx.chain.tokenBalance(t.address, addr).catch(() => null)
        : Promise.resolve(null),
    ]);
    const def = nav[t.symbol] || null;
    const shapeQuote = (sz, qr) => {
      if (!qr || qr.error || !qr.best || !(Number(qr.best.amountOutText) > 0)) {
        return { sizeUsd: sz, venue: null, priceUsd: null, deltaBps: null, impactPct: null, usable: false, hopsCount: null };
      }
      const priceUsd = Math.round((sz / Number(qr.best.amountOutText)) * 1e8) / 1e8;
      const deltaBps = def && def.priceUsd > 0 ? Math.round(((priceUsd - def.priceUsd) / def.priceUsd) * 10000) : null;
      return {
        sizeUsd: sz,
        venue: qr.best.venue,
        priceUsd,
        deltaBps,
        impactPct: qr.best.impactPct == null ? null : qr.best.impactPct,
        usable: qr.best.usable === true,
        hopsCount: qr.best.hopsCount || 1,
      };
    };
    const executionLadder = [
      shapeQuote(10, probeUsd === 10 ? q : q10),
      shapeQuote(50, q50),
      shapeQuote(250, q250),
    ];
    let onchain = null;
    if (!q.error && q.best && Number(q.best.amountOutText) > 0) {
      const price = probeUsd / Number(q.best.amountOutText);
      onchain = { venue: q.best.venue, priceUsd: Math.round(price * 1e8) / 1e8, impactPct: q.best.impactPct == null ? null : q.best.impactPct, usable: q.best.usable === true, hopsCount: q.best.hopsCount, probeUsd };
    }
    const deltaBps = onchain && def && def.priceUsd > 0 ? Math.round(((onchain.priceUsd - def.priceUsd) / def.priceUsd) * 10000) : null;
    let position = (held && Array.isArray(held.positions))
      ? held.positions.find((p) => String(p.symbol).toUpperCase() === t.symbol.toUpperCase()) || null
      : null;
    // Live on-chain balance is the source of truth so Holdings and Stock Detail always agree.
    if (liveQty != null) {
      if (liveQty > 0n) {
        const priceUsd = def ? def.priceUsd : null;
        const valueMicro = priceUsd != null ? ((liveQty * BigInt(Math.round(priceUsd * 1e6))) / (10n ** BigInt(t.decimals))).toString() : (position ? position.valueMicro : null);
        const trackedQty = position && position.qty ? BigInt(position.qty) : 0n;
        const trackedCost = position && position.costMicro != null ? BigInt(position.costMicro) : null;
        // Scale cost basis to liveQty using average buy price so untracked transfers never inflate P&L.
        const scaledCost = trackedCost != null && trackedCost > 0n && trackedQty > 0n
          ? ((trackedCost * liveQty) / trackedQty).toString()
          : (position ? position.costMicro : null);
        const pnlMicro = valueMicro != null && scaledCost != null && BigInt(scaledCost) > 0n
          ? (BigInt(valueMicro) - BigInt(scaledCost)).toString()
          : null;
        position = Object.assign({ symbol: t.symbol, decimals: t.decimals, costMicro: null, realizedMicro: null }, position || {}, {
          qty: liveQty.toString(),
          priceUsd,
          valueMicro,
          costMicro: scaledCost,
          pnlMicro,
        });
      } else if (liveQty === 0n) {
        position = null;
      }
    }
    const activity = ctx.db.prepare('SELECT direction, qty, decimals, price_usd, usd_micro, buy_tx, created_at FROM stock_fills WHERE user_id = ? AND symbol = ? ORDER BY created_at DESC LIMIT 20').all(user.id, t.symbol);
    return {
      ok: true, symbol: t.symbol, name: t.name, decimals: t.decimals, logo: t.logo || null,
      priceUsd: def ? def.priceUsd : null, priceAt: def ? def.updatedAt : null, priceStale: def ? def.stale : null, priceSource: def ? (def.source || 'chainlink') : null,
      series: ser, onchain, deltaBps, executionLadder, position, activity,
      market: market.state(ctx.now ? ctx.now() : Date.now()),
    };
  }, { rl: ['bal', 90] });

  /* naira on-ramp: a one-time bank account, Switch delivers USDC to the person's own address */
  authed('GET', '/api/onramp/terms', async () => {
    if (!onramp.configured(ctx)) return { ok: true, enabled: false };
    const t = await onramp.terms(ctx);
    return { ok: true, enabled: true, rate: t.rate, minimumKobo: t.minimumKobo, asset: t.asset, stale: !!t.stale };
  }, { rl: ['bal', 60] });
  authed('GET', '/api/onramp/mine', async ({ user }) => ({ orders: onramp.listFor(ctx, user.id) }), { rl: ['bal', 60] });
  authed('POST', '/api/onramp/create', async ({ user, body }) => {
    assertActive(user);
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) return { ok: false, error: 'no_wallet' };
    const amountNgn = Number(body.amountNgn);
    if (!(amountNgn > 0)) return { ok: false, error: 'bad_amount' };
    const out = await onramp.initiate(ctx, { userId: user.id, amountNgn, walletAddress: addr });
    return Object.assign({ ok: true }, out);
  }, { rl: ['money', 20] });
  authed('GET', '/api/onramp/:id', async ({ user, params }) => Object.assign({ ok: true }, await onramp.refresh(ctx, { userId: user.id, reference: String(params.id) })), { rl: ['bal', 120] });

  /* bills: airtime, data, TV and electricity, paid in USDC and delivered by the aggregator */
  authed('GET', '/api/bills/catalog', async () => bills.catalog(ctx), { rl: ['bal', 30] });
  authed('GET', '/api/bills/variations/:service', async ({ params }) => ({ variations: await bills.variations(ctx, String(params.service)) }), { rl: ['bal', 60] });
  authed('GET', '/api/bills/mine', async ({ user }) => ({ orders: bills.listFor(ctx, user.id) }), { rl: ['bal', 60] });
  authed('POST', '/api/bills/quote', async ({ body }) => ({ ok: true, quote: await bills.quote(ctx, { serviceId: String(body.serviceId || ''), amountNgn: body.amountNgn }) }), { rl: ['money', 30] });
  authed('POST', '/api/bills/prepare', async ({ user, body }) => {
    assertActive(user);
    const out = await bills.prepare(ctx, { userId: user.id, billersCode: body.billersCode, serviceId: body.serviceId, variationCode: body.variationCode, amountNgn: body.amountNgn, phone: body.phone });
    return Object.assign({ ok: true }, out);
  }, { rl: ['money', 20] });
  authed('POST', '/api/bills/confirm', async ({ user, body }) => bills.confirm(ctx, { userId: user.id, ref: String(body.ref || ''), txHash: String(body.txHash || '') }), { rl: ['money', 30] });
  /* The provider's callback. Unauthenticated by nature, so it answers with the one literal body
     VTPass retries on and does the work afterwards: a reversal can give back USDC, and waiting for
     that before answering is how a slow chain turns one callback into a retry storm. */
  pub('POST', '/api/bills/webhook', async ({ body }) => {
    const job = bills.webhook(ctx, body || {}).catch((e) => console.error('[dovi] bill webhook', e.message));
    setImmediate(() => job);
    return { response: 'success' };
  }, { rl: ['pub', 240] });

  authed('GET', '/api/tokens/mine', async ({ user }) => tokens.listFor(ctx, user.id), { rl: ['bal', 120] });
  pub('GET', '/api/tokens/claim/:id', async ({ params }) => {
    const v = tokens.publicView(ctx, params.id);
    try { const p = await stocknav.prices(ctx, [v.symbol]); if (p[v.symbol]) { v.priceUsd = p[v.symbol].priceUsd; v.priceStale = p[v.symbol].stale; } } catch (e) {}
    return v;
  }, { rl: ['public', 120] });
  authed('POST', '/api/tokens/draft', async ({ user, body }) => {
    assertActive(user);
    const gift = body.gift === true;
    /* Price a gift before it is drafted: the cap is in dollars, and only this layer can await the
       oracle. With gifting off there is no price call at all. */
    let giftPriceUsd = null;
    if (gift) {
      if (!(ctx.cfg.gift && ctx.cfg.gift.enabled)) throw new tokens.TokenError('gift_off', 'Gifting a stock is not open yet.', 404);
      const sym = String(body.symbol || '').toUpperCase();
      const t = (ctx.cfg.tokens || []).find((x) => String(x.symbol).toUpperCase() === sym);
      if (!t) throw new tokens.TokenError('token_off', 'That token is not available yet.', 404);
      const prices = await require('./stocknav').prices(ctx, [t.symbol]).catch(() => ({}));
      giftPriceUsd = prices[t.symbol] ? prices[t.symbol].priceUsd : null;
    }
    const r = await resolveRecipient(ctx, body.to);
    await tokens.checkBalance(ctx, { symbol: body.symbol, amount: body.amount, address: body.address });
    return tokens.createDraft(ctx, { userId: user.id, senderAddress: body.address, symbol: body.symbol, amount: body.amount, kind: r.kind, providerId: r.providerId, label: r.label, idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey).slice(0, 80) : null, note: body.note, gift, giftPriceUsd });
  }, { rl: ['money', 30] });
  authed('POST', '/api/tokens/:id/funded', async ({ user, params, body }) => tokens.confirmFunded(ctx, { claimId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 60] });
  authed('POST', '/api/tokens/:id/prepare-claim', async ({ user, params, body }) => { assertNotAdminHeld(user); return tokens.prepareClaim(ctx, { claimId: params.id, userId: user.id, recipientAddress: body.address }); }, { rl: ['money', 20] });
  authed('POST', '/api/tokens/:id/relay-claim', async ({ user, params, body }) => {
    assertNotAdminHeld(user);
    const mine = getAddress(ctx.db, user.id, 'base');
    if (!mine) throw new HttpError(409, 'no_wallet', 'Your wallet is still being created. Try again in a moment.');
    if (body && body.address && parseAddress(body.address).toLowerCase() !== mine.toLowerCase()) {
      throw new HttpError(403, 'not_your_address', 'That address is not on your account.');
    }
    if (!ctx.executor || typeof ctx.executor.claimTokenFor !== 'function') {
      throw new HttpError(503, 'relay_unavailable', 'Gasless claim relay is temporarily unavailable. Please try again in a moment.');
    }
    const prep = await tokens.prepareClaim(ctx, { claimId: params.id, userId: user.id, recipientAddress: mine });
    const lockKey = 'token:' + prep.claimId;
    if (relayInFlight.has(lockKey)) throw new HttpError(409, 'relay_in_progress', 'This claim is already being submitted. Wait a few seconds.');
    relayInFlight.add(lockKey);
    try {
      const sent = await ctx.executor.claimTokenFor({ id: prep.claimId, recipient: mine, deadline: prep.deadline, attestation: prep.attestation });
      audit(ctx.db, { actor: 'user:' + user.id, action: 'token.relayed', subject: prep.claimId, data: { claimId: prep.claimId, txHash: sent.txHash, recipient: mine } });
      return await tokens.confirmClaimed(ctx, { claimId: prep.claimId, userId: user.id, txHash: sent.txHash });
    } finally {
      relayInFlight.delete(lockKey);
    }
  }, { rl: ['money', 10] });
  authed('POST', '/api/tokens/:id/claimed', async ({ user, params, body }) => tokens.confirmClaimed(ctx, { claimId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 60] });
  authed('POST', '/api/tokens/:id/prepare-reclaim', async ({ user, params }) => { assertNotAdminHeld(user); return tokens.prepareReclaim(ctx, { claimId: params.id, userId: user.id }); }, { rl: ['money', 20] });
  authed('POST', '/api/tokens/:id/reclaimed', async ({ user, params, body }) => tokens.confirmReclaimed(ctx, { claimId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 60] });
  authed('GET', '/api/claims', async ({ user }) => ({ claims: claims.listForSender(ctx, user.id) }));
  authed('POST', '/api/send/prepare', async ({ user, body }) => {
    assertActive(user);
    const amount = parseUsd(body.amount);
    const pl = body.paylink ? paylinks.forPayment(ctx, { code: String(body.paylink), payerId: user.id, amountMicro: amount }) : null;
    return send.prepareDirect(ctx, { userId: user.id, senderAddress: body.address, text: pl ? pl.to : body.to, amountMicro: amount });
  }, { rl: ['money', 30] });
  authed('POST', '/api/send/confirmed', async ({ user, body }) => {
    const amount = parseUsd(body.amount);
    const out = await send.confirmDirect(ctx, { userId: user.id, txHash: body.txHash || null, from: body.address || null, to: parseAddress(body.to), amountMicro: amount, label: body.label, note: body.note || null });
    const pl = body.paylink ? paylinks.get(ctx, String(body.paylink)) : null;
    if (pl && pl.userId !== user.id && out && (out.txHash || body.txHash || out.id)) paylinks.record(ctx, { paylinkId: pl.id, kind: 'direct', ref: out.txHash || body.txHash || out.id, amountMicro: amount, payerUserId: user.id });
    return out;
  }, { rl: ['money', 60] });
  authed('POST', '/api/batches/draft', async ({ user, body }) => assertActive(user) || batch.draftBatch(ctx, { userId: user.id, senderAddress: body.address, title: body.title, items: body.items, lockSeconds: body.lockHours ? Math.round(Number(body.lockHours) * 3600) : null, payOnDelivery: !!body.payOnDelivery, autoRelease: body.autoRelease && ['time', 'post'].includes(body.autoRelease.mode) ? { mode: body.autoRelease.mode, at: Number(body.autoRelease.at), hours: Number(body.autoRelease.hours) } : null }), { rl: ['money', 10] });
  authed('POST', '/api/batches/:id/funded', async ({ user, params, body }) => batch.confirmBatchFunded(ctx, { batchId: params.id, userId: user.id, txHash: body.txHash }), { rl: ['money', 90] });
  authed('GET', '/api/batches', async ({ user }) => ({ batches: batch.list(ctx, user.id), max: batch.MAX_ITEMS }));
  authed('GET', '/api/batches/:id', async ({ user, params }) => batch.detail(ctx, { batchId: params.id, userId: user.id }), { rl: ['money', 60] });
  authed('GET', '/api/withdraw/options', async () => withdraw.options(ctx));
  authed('POST', '/api/withdraw/prepare', async ({ user, body }) => assertActive(user) || withdraw.prepare(ctx, { userId: user.id, route: body.route, to: body.to, amountMicro: parseUsd(body.amount) }), { rl: ['money', 20] });
  authed('POST', '/api/withdraw/:id/confirm', async ({ user, params, body }) => withdraw.confirm(ctx, { userId: user.id, id: params.id, txHash: body.txHash }), { rl: ['money', 90] });
  authed('GET', '/api/withdraw/:id', async ({ user, params }) => withdraw.get(ctx, { userId: user.id, id: params.id }), { rl: ['money', 90] });
  authed('GET', '/api/withdraw', async ({ user }) => ({ withdrawals: withdraw.list(ctx, user.id) }));
  authed('GET', '/api/intents/options', async () => intents.options(ctx), { rl: ['bal', 120] });
  authed('GET', '/api/intents/quotes', async ({ user }) => ({ quotes: intents.list(ctx, user.id) }), { rl: ['bal', 120] });
  authed('POST', '/api/intents/deposit', async ({ user, body }) => assertActive(user) || intents.quoteDeposit(ctx, { userId: user.id, chain: body.chain, amountMicro: parseUsd(body.amount) }), { rl: ['money', 20] });
  authed('POST', '/api/intents/deposit/:id/submit', async ({ user, params, body }) => intents.submit(ctx, { userId: user.id, id: params.id, txHash: body.txHash }), { rl: ['money', 60] });
  authed('POST', '/api/intents/withdraw', async ({ user, body }) => assertActive(user) || intents.quoteWithdraw(ctx, { userId: user.id, chain: body.chain, to: body.to, amountMicro: parseUsd(body.amount) }), { rl: ['money', 20] });
  authed('GET', '/api/intents/:id', async ({ user, params }) => intents.get(ctx, { userId: user.id, id: params.id }), { rl: ['bal', 120] });

  authed('GET', '/api/naira/options', async () => naira.options(ctx), { rl: ['bal', 120] });
  authed('POST', '/api/naira/buy', async ({ user, body }) => assertActive(user) || naira.buyStart(ctx, { userId: user.id, amountNgn: body.amountNgn, quoteId: body.quoteId || null }), { rl: ['money', 20] });
  authed('POST', '/api/naira/buy/:id/test-paid', async ({ user, params }) => naira.buyTestPaid(ctx, { userId: user.id, id: params.id }), { rl: ['money', 20] });
  authed('POST', '/api/naira/sell/prepare', async ({ req, user, body }) => assertActive(user) || naira.sellPrepare(ctx, { userId: user.id, amountMicro: parseUsd(body.amount), bank: body.bank || {}, quoteId: body.quoteId || null, idempotencyKey: body.idempotencyKey || req.headers['idempotency-key'] || null }), { rl: ['money', 20] });
  authed('POST', '/api/naira/sell/:id/confirm', async ({ user, params, body }) => naira.sellConfirm(ctx, { userId: user.id, id: params.id, txHash: body.txHash }), { rl: ['money', 90] });
  authed('POST', '/api/naira/resolve', async ({ body }) => naira.resolveAccount(ctx, { bankCode: body.bankCode, accountNumber: body.accountNumber }), { rl: ['money', 40] });
  authed('GET', '/api/naira/orders/:id', async ({ user, params }) => naira.get(ctx, { userId: user.id, id: params.id }), { rl: ['money', 120] });
  authed('GET', '/api/naira/orders', async ({ user }) => ({ orders: naira.list(ctx, user.id) }));
  authed('GET', '/api/v1/cards', async ({ user }) => cards.overview(ctx, user.id), { rl: ['money', 120], keyAuth: true });
  authed('POST', '/api/v1/cards', async ({ user, body }) => assertActive(user) || cards.create(ctx, user.id, body || {}), { rl: ['money', 10], keyAuth: true });
  authed('POST', '/api/v1/cards/:id/reveal', async ({ user, params }) => cards.reveal(ctx, user.id, params.id), { rl: ['money', 40], keyAuth: true });
  authed('POST', '/api/v1/cards/:id/freeze', async ({ user, params }) => cards.freeze(ctx, user.id, params.id), { rl: ['money', 40], keyAuth: true });
  authed('POST', '/api/v1/cards/:id/unfreeze', async ({ user, params }) => cards.unfreeze(ctx, user.id, params.id), { rl: ['money', 40], keyAuth: true });
  authed('GET', '/api/v1/cards/:id/transactions', async ({ user, params }) => cards.transactions(ctx, user.id, params.id), { rl: ['money', 60], keyAuth: true });
  authed('DELETE', '/api/v1/cards/:id', async ({ user, params }) => cards.remove(ctx, user.id, params.id), { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/accounts/dynamic-session', async ({ user, body }) => assertActive(user) || dynamicAccounts.createDynamicSession(ctx, { userId: user.id, amount: body.amount || body.amountNgn, currency: body.currency, expiresInMinutes: body.expiresInMinutes, metadata: body.metadata }), { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/accounts/dynamic-session/:id', async ({ user, params }) => dynamicAccounts.getDynamicSession(ctx, { userId: user.id, sessionId: params.id }), { rl: ['money', 120], keyAuth: true });
  authed('POST', '/api/v1/accounts/dynamic-session/:id/simulate-deposit', async ({ user, params }) => dynamicAccounts.simulateDeposit(ctx, { userId: user.id, sessionId: params.id }), { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/treasury/auto-sweep', async ({ user }) => treasury.getAutoSweep(ctx, user.id), { keyAuth: true });
  authed('POST', '/api/v1/treasury/auto-sweep', async ({ user, body }) => assertActive(user) || treasury.configureAutoSweep(ctx, { userId: user.id, sourceCurrency: body.sourceCurrency, thresholdAmount: body.thresholdAmount, enabled: body.enabled !== undefined ? body.enabled : 1, auto: body.auto, shield: body.shield, shieldPct: body.shieldPct }), { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/treasury/auto-sweep/trigger', async ({ user, body }) => assertActive(user) || treasury.executeSweep(ctx, { userId: user.id, amountKobo: body.amountKobo }), { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/invoices', async ({ user }) => ({ invoices: invoices.listInvoices(ctx, user.id) }), { keyAuth: true });
  authed('POST', '/api/v1/invoices', async ({ user, body }) => {
    assertActive(user);
    if (String(body.currency || '').toUpperCase() === 'NGN') await require('./fx').ngnQuote(ctx);
    return { invoice: invoices.createInvoice(ctx, { userId: user.id, title: body.title, customerName: body.customerName, customerEmail: body.customerEmail, currency: body.currency, lineItems: body.lineItems, dueDays: body.dueDays, paymentMethod: body.paymentMethod }) };
  }, { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/invoices/:id', async ({ user, params }) => {
    const inv = invoices.getInvoice(ctx, params.id, user.id);
    if (!inv) throw new HttpError(404, 'not_found', 'Invoice not found.');
    return { invoice: inv };
  }, { keyAuth: true });
  authed('POST', '/api/v1/invoices/:id/cancel', async ({ user, params }) => ({ invoice: invoices.cancelInvoice(ctx, { userId: user.id, id: params.id }) }), { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/invoices/:id/pdf', async ({ user, params, res }) => {
    const inv = invoices.getInvoice(ctx, params.id, user.id);
    if (!inv) throw new HttpError(404, 'not_found', 'Invoice not found.');
    const pdf = require('./pdf').invoicePdf({ ...inv, business: ctx.cfg ? ctx.cfg.business : {} });
    audit(ctx.db, { actor: 'user:' + user.id, action: 'invoice.pdf', subject: String(params.id) });
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="' + String(inv.invoiceNumber || 'invoice').replace(/[^A-Za-z0-9-]/g, '') + '.pdf"', 'content-length': pdf.length, 'cache-control': 'no-store', ...secHeaders() });
    res.end(pdf);
    return { __handled: true };
  }, { rl: ['money', 20], keyAuth: true });
  pub('GET', '/api/v1/invoices/public/:code', async ({ params }) => {
    const inv = invoices.publicView(ctx, params.code);
    if (!inv) throw new HttpError(404, 'not_found', 'Invoice not found.');
    return { invoice: inv };
  }, { rl: ['pay', 60] });
  pub('POST', '/api/v1/invoices/public/:code/pay-session', async ({ params }) => invoices.createPaySession(ctx, params.code), { rl: ['money', 20] });
  authed('POST', '/api/v1/payouts/resolve-account', async ({ body }) => {
    const code = String(body.bankCode || body.bank_code || '');
    const acct = String(body.accountNumber || body.account_number || '');
    const r = await naira.resolveAccount(ctx, { bankCode: code, accountNumber: acct });
    return {
      status: 'success',
      data: {
        bankCode: code,
        accountNumber: acct,
        accountName: r.accountName,
        found: r.found,
        simulated: r.simulated
      }
    };
  }, { rl: ['money', 60], keyAuth: true });
  authed('POST', '/api/v1/payouts/batch', async ({ req, user, body }) => {
    assertActive(user);
    const idempKey = req.headers['idempotency-key'] || body.idempotencyKey || null;
    return batch.draftBatch(ctx, {
      userId: user.id,
      senderAddress: body.address,
      title: body.title,
      items: body.items,
      lockSeconds: body.lockHours ? Math.round(Number(body.lockHours) * 3600) : null,
      payOnDelivery: !!body.payOnDelivery,
      autoRelease: body.autoRelease,
      idempotencyKey: idempKey
    });
  }, { rl: ['money', 10], keyAuth: true });
  authed('GET', '/api/v1/webhooks', async ({ user }) => ({ endpoints: webhooks.listEndpoints(ctx, user.id) }), { keyAuth: true });
  authed('POST', '/api/v1/webhooks', async ({ user, body }) => assertActive(user) || { endpoint: webhooks.registerEndpoint(ctx, { userId: user.id, url: body.url, events: body.events }) }, { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/webhooks/:id/delete', async ({ user, params }) => webhooks.deleteEndpoint(ctx, { userId: user.id, id: Number(params.id) }), { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/webhooks/:id/test', async ({ user, params }) => ({ delivery: await webhooks.testPing(ctx, { userId: user.id, endpointId: Number(params.id) }) }), { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/webhooks/:id/secret', async ({ user, params }) => webhooks.rotateSecret(ctx, { userId: user.id, id: Number(params.id) }), { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/webhooks/:id/active', async ({ user, params, body }) => ({ endpoint: webhooks.setEndpointActive(ctx, { userId: user.id, id: Number(params.id), active: body.active !== false }) }), { rl: ['money', 30], keyAuth: true });
  authed('GET', '/api/v1/webhooks/deliveries', async ({ user, query }) => ({ deliveries: webhooks.deliveries(ctx, user.id, { limit: query.get('limit'), endpointId: query.get('endpoint') ? Number(query.get('endpoint')) : null }) }), { keyAuth: true });
  authed('GET', '/api/v1/webhooks/deliveries/:id', async ({ user, params }) => ({ delivery: webhooks.deliveryDetail(ctx, user.id, String(params.id)) }), { keyAuth: true });
  authed('POST', '/api/v1/webhooks/deliveries/:id/replay', async ({ user, params }) => ({ delivery: await webhooks.replay(ctx, { userId: user.id, deliveryId: String(params.id) }) }), { rl: ['money', 20], keyAuth: true });

  /* the payout rail: banks it can pay, its limits, its events */
  pub('GET', '/api/v1/banks', async ({ query }) => {
    const out = await rails.banks(ctx, { refresh: query.get('refresh') === '1' });
    return { banks: out.banks.map((b) => ({ code: b.code, name: b.name })), source: out.source, rail: out.rail, fetchedAt: out.fetchedAt, error: out.error || null };
  }, { rl: ['pay', 60] });
  authed('GET', '/api/v1/rails/limits', async () => ({ limits: await rails.limits(ctx) }), { keyAuth: true });
  admin('GET', '/api/admin/rails', async () => ({ health: await rails.health(ctx), events: rails.events(ctx, { limit: 30 }) }));
  pub('POST', '/api/nuvion/webhook', async ({ rawBody, req }) => rails.inbound(ctx, { raw: rawBody || '', headers: req.headers }), { rl: ['public', 600], rawBody: true });

  /* live and locked rates */
  pub('GET', '/api/v1/rates', async () => ({ rate: await rates.live(ctx) }), { rl: ['pay', 120] });
  authed('POST', '/api/v1/rates/quote', async ({ user, body }) => ({
    quote: await rates.create(ctx, {
      userId: user.id,
      side: body.side === 'buy' ? 'buy' : 'sell',
      amountKobo: body.amountNgn ? require('./naira').parseNgn(body.amountNgn) : null,
      amountMicro: body.amount ? parseUsd(body.amount) : null,
      ttlMinutes: body.ttlMinutes,
    }),
  }), { rl: ['money', 30], keyAuth: true });
  authed('GET', '/api/v1/rates/quotes', async ({ user }) => ({ quotes: rates.list(ctx, user.id) }), { keyAuth: true });

  /* developer keys, request log and the books */
  authed('GET', '/api/v1/keys', async ({ user }) => ({ keys: devkeys.list(ctx, user.id), scopes: devkeys.SCOPES, max: devkeys.MAX_KEYS }));
  authed('POST', '/api/v1/keys', async ({ user, body }) => ({ key: devkeys.create(ctx, { userId: user.id, name: body.name, scopes: body.scopes, days: body.days, mode: body.mode }) }), { rl: ['money', 10] });
  authed('POST', '/api/v1/keys/:id/revoke', async ({ user, params }) => devkeys.revoke(ctx, { userId: user.id, id: Number(params.id) }), { rl: ['money', 20] });
  authed('GET', '/api/v1/logs', async ({ user, query }) => ({ requests: devkeys.requestLog(ctx, user.id, { limit: query.get('limit') }) }));

  authed('GET', '/api/v1/ledger/accounts', async ({ user }) => ({ accounts: ledger.balances(ctx, user.id), trial: ledger.trialBalance(ctx, user.id) }), { keyAuth: true });
  authed('GET', '/api/v1/ledger/balance-sheet', async ({ user }) => ({ sheet: ledger.balanceSheet(ctx, user.id) }), { keyAuth: true });
  authed('GET', '/api/v1/ledger/profit-and-loss', async ({ user, query }) => ({ statement: ledger.profitAndLoss(ctx, user.id, { from: query.get('from'), to: query.get('to') }) }), { keyAuth: true });
  authed('GET', '/api/v1/ledger/pots', async ({ user }) => ledger.listPots(ctx, user.id), { keyAuth: true });
  authed('GET', '/api/v1/borrow/markets', async () => morpho.marketsFor(ctx), { rl: ['bal', 60], keyAuth: true });
  authed('GET', '/api/v1/borrow/portfolio', async ({ user }) => morpho.portfolioFor(ctx, getAddress(ctx.db, user.id, 'base')), { rl: ['bal', 60], keyAuth: true });
  /* One position and one what-if, read from the Morpho Blue contract at the market's own
     oracle. Read only: nothing here prepares or signs a borrow. */
  authed('GET', '/api/v1/borrow/position', async ({ user, query }) => {
    const token = (ctx.cfg.tokens || []).find((t) => String(t.address).toLowerCase() === String(query.get('token') || '').toLowerCase());
    if (!token) throw new HttpError(400, 'unknown_token', 'That stock is not enabled on DOVI.');
    return morpho.positionFor(ctx, {
      address: getAddress(ctx.db, user.id, 'base'),
      token,
      lltvPct: Number(query.get('lltv')),
      borrowMicro: query.get('borrow'),
      supplyUnits: query.get('supply'),
      fresh: query.get('fresh') === '1',
    });
  }, { rl: ['bal', 120], keyAuth: true });
  /* The calls for one borrow action: approve and supply, borrow, repay in shares, or
     withdraw. Built from a fresh read, capped here, and never signed by the server. */
  authed('POST', '/api/v1/borrow/prepare', async ({ user, body }) => {
    assertActive(user);
    if (!ctx.cfg.borrow.enabled) throw new HttpError(503, 'borrow_off', 'Borrowing is paused right now. Nothing was signed.');
    const token = (ctx.cfg.tokens || []).find((t) => String(t.address).toLowerCase() === String(body.token || '').toLowerCase());
    if (!token) throw new HttpError(400, 'unknown_token', 'That stock is not enabled on DOVI.');
    const r = await borrowtx.prepare(ctx, { address: getAddress(ctx.db, user.id, 'base'), token, lltvPct: Number(body.lltv), action: body.action, amountMicro: body.amountMicro, amountUnits: body.amountUnits });
    audit(ctx.db, { actor: 'user:' + user.id, action: 'borrow.prepare', subject: r.market.id, data: { action: r.action, symbol: r.token.symbol, amount: r.summary.amount || r.summary.approve || null } });
    return r;
  }, { rl: ['money', 20], keyAuth: true });
  /* The receipt for a signed borrow, verified from the chain. No PIN: no money moves. */
  authed('POST', '/api/v1/borrow/confirm', async ({ user, body }) => borrowtx.confirm(ctx, { userId: user.id, address: getAddress(ctx.db, user.id, 'base'), marketId: body.marketId, action: body.action, txHash: body.txHash }), { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/ledger/pots/activity', async ({ user, query }) => ledger.potActivityAll(ctx, { userId: user.id, limit: query.get('limit') }), { rl: ['bal', 60], keyAuth: true });
  authed('GET', '/api/v1/ledger/pots/:id', async ({ user, params }) => ledger.getPot(ctx, user.id, params.id), { rl: ['bal', 120], keyAuth: true });
  const parsePotAmt = (cur, val) => (String(cur || 'USD').toUpperCase() === 'NGN' ? naira.parseNgn(val) : parseUsd(val));
  authed('POST', '/api/v1/ledger/pots', async ({ user, body }) => {
    const potCur = String(body.currency || 'USD').toUpperCase() === 'NGN' ? 'NGN' : 'USD';
    return { pot: ledger.createPot(ctx, { userId: user.id, name: body.name, purpose: body.purpose, targetAmount: body.targetAmount ? Number(parsePotAmt(potCur, body.targetAmount)) : null, currency: potCur }) };
  }, { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/move', async ({ user, params, body }) => {
    assertActive(user);
    const currency = String(body.currency || 'USD').toUpperCase() === 'NGN' ? 'NGN' : 'USD';
    let amount;
    try { amount = body.amountMicro ? BigInt(String(body.amountMicro)) : parsePotAmt(currency, body.amount); }
    catch (e) { if (e instanceof MoneyError || e instanceof naira.NairaError) throw e; throw new HttpError(400, 'bad_amount', 'Enter a valid amount.'); }
    const out = body.direction === 'out';
    return {
      transaction: ledger.move(ctx, {
        userId: user.id,
        fromCode: out ? 'pot:' + params.id : currency === 'NGN' ? 'cash_ngn' : 'wallet_usdc',
        toCode: out ? currency === 'NGN' ? 'cash_ngn' : 'wallet_usdc' : 'pot:' + params.id,
        amount, currency, ref: body.ref ? String(body.ref).slice(0, 80) : null,
        description: body.note ? String(body.note).slice(0, 120) : null,
      }),
      pot: ledger.potView(ctx, user.id, params.id),
    };
  }, { rl: ['money', 40], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/rename', async ({ user, params, body }) => {
    const existing = ledger.potView(ctx, user.id, params.id);
    const targetAmount = body.targetAmount === undefined ? undefined : (body.targetAmount == null || String(body.targetAmount).trim() === '' ? null : parsePotAmt(existing.currency, body.targetAmount));
    return { pot: ledger.renamePot(ctx, { userId: user.id, potId: params.id, name: body.name, purpose: body.purpose, targetAmount }) };
  }, { rl: ['money', 30], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/close', async ({ user, params }) => ledger.closePot(ctx, { userId: user.id, potId: params.id }), { rl: ['money', 30], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/delete', async ({ user, params, body }) => ledger.deletePot(ctx, { userId: user.id, potId: params.id, confirm: body.confirm }), { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/fund', async ({ user, params, body }) => { assertActive(user); return ledger.fundPot(ctx, { userId: user.id, potId: params.id, amountMicro: parseUsd(body.amount), senderAddress: body.address }); }, { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/fund/cancel', async ({ user, params }) => ledger.cancelPotFund(ctx, { userId: user.id, potId: params.id }), { rl: ['money', 30], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/confirm', async ({ user, params, body }) => ledger.confirmPotFund(ctx, { userId: user.id, potId: params.id, txHash: body.txHash }), { rl: ['money', 30], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/withdraw', async ({ user, params }) => { assertActive(user); return ledger.withdrawPot(ctx, { userId: user.id, potId: params.id }); }, { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/withdraw/confirm', async ({ user, params, body }) => ledger.confirmPotWithdraw(ctx, { userId: user.id, potId: params.id, txHash: body.txHash }), { rl: ['money', 30], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/refund', async ({ user, params }) => { assertActive(user); return ledger.refundPot(ctx, { userId: user.id, potId: params.id }); }, { rl: ['money', 20], keyAuth: true });
  authed('POST', '/api/v1/ledger/pots/:id/refund/confirm', async ({ user, params, body }) => ledger.confirmPotRefund(ctx, { userId: user.id, potId: params.id, txHash: body.txHash }), { rl: ['money', 30], keyAuth: true });
  authed('GET', '/api/v1/ledger/pots/:id/activity', async ({ user, params, query }) => ledger.potActivity(ctx, { userId: user.id, potId: params.id, limit: query.get('limit'), offset: query.get('offset') }), { rl: ['bal', 240], keyAuth: true });

  /* bank payouts, payroll and supplier runs */
  authed('GET', '/api/v1/payouts/runs', async ({ user }) => ({ runs: payouts.list(ctx, user.id), max: payouts.MAX_ITEMS }), { keyAuth: true });
  authed('POST', '/api/v1/payouts/runs', async ({ req, user, body }) => {
    assertActive(user);
    const idemp = req.headers['idempotency-key'] || body.idempotencyKey || null;
    return payouts.createRun(ctx, { userId: user.id, title: body.title, items: body.items, idempotencyKey: idemp, lockHours: body.lockHours });
  }, { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/v1/payouts/runs/:id', async ({ user, params }) => payouts.runStatus(ctx, { userId: user.id, runId: params.id }), { keyAuth: true });
  authed('POST', '/api/v1/payouts/runs/:id/confirm', async ({ user, params, body }) => payouts.confirmRun(ctx, { userId: user.id, runId: params.id, txHash: body.txHash }), { rl: ['money', 40], keyAuth: true });
  authed('POST', '/api/v1/payouts/runs/:id/cancel', async ({ user, params }) => payouts.cancelRun(ctx, { userId: user.id, runId: params.id }), { rl: ['money', 20], keyAuth: true });
  authed('GET', '/api/autopay', async ({ user }) => xpay.getSettings(ctx, user.id));
  /* The message the wallet signs to prove it controls the address on this account. The server
     builds it so the client and the check can never disagree on its shape. */
  authed('GET', '/api/autopay/binding', async ({ user }) => {
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) throw new HttpError(409, 'no_wallet', 'There is no wallet on this account yet.');
    return { address: addr, typedData: require('./walletproof').bindingTypedData({ userId: user.id, chainId: ctx.cfg.base.chainId || 8453, purpose: 'autopay' }) };
  });
  authed('POST', '/api/autopay/prepare', async ({ user, body }) => { assertActive(user); return xpay.prepareEnable(ctx, { userId: user.id, perPaymentMicro: parseUsd(body.perPayment), perDayMicro: parseUsd(body.perDay) }); }, { rl: ['money', 40] });
  authed('POST', '/api/autopay/confirm', async ({ user, body }) => {
    /* Pay from X lets DOVI pull USDC from the wallet on this account, so that wallet has to prove
       it is really the signer's before the limits are recorded. Staged behind DOVI_WALLET_PROOF
       until every client sends the signature. */
    if (ctx.env.DOVI_WALLET_PROOF === '1' && !ctx.devMock) {
      const addr = getAddress(ctx.db, user.id, 'base');
      if (!addr) throw new HttpError(409, 'no_wallet', 'There is no wallet on this account yet.');
      const ok = await require('./walletproof').verifyBinding(ctx, { address: addr, userId: user.id, purpose: 'autopay', signature: body.signature, mode: body.mode });
      if (!ok) throw new HttpError(403, 'wallet_proof_required', 'Sign the request from your wallet to turn on pay from X.');
    }
    return xpay.confirmEnable(ctx, { userId: user.id, perPaymentMicro: parseUsd(body.perPayment), perDayMicro: parseUsd(body.perDay) });
  }, { rl: ['money', 90] });
  authed('POST', '/api/autopay/prepare-off', async ({ user }) => xpay.prepareDisable(ctx, { userId: user.id }), { rl: ['money', 40] });
  const sendHtml = (res, status, html) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...secHeaders() }); res.end(html); return { __handled: true }; };
  router.add('GET', '/unsubscribe', async ({ res, query }) => { const t = query.get('t'); const email = unsub.verify(ctx, t); return sendHtml(res, email ? 200 : 400, email ? legal.unsubConfirm(ctx, t, email) : legal.unsubBad(ctx)); }, { auth: false, rl: ['public', 60] });
  router.add('POST', '/unsubscribe', async ({ res, query }) => { const email = unsub.verify(ctx, query.get('t')); if (!email) return sendHtml(res, 400, legal.unsubBad(ctx)); unsub.optOut(ctx, email, 'link'); audit(ctx.db, { actor: 'system', action: 'email.unsubscribed', subject: unsub.mask(email) }); return sendHtml(res, 200, legal.unsubDone(ctx, email)); }, { auth: false, rl: ['public', 30] });
  authed('GET', '/api/account/data-requests', async ({ user }) => ({ requests: datareq.list(ctx, user.id) }));
  authed('POST', '/api/account/data-request', async ({ user, body }) => ({ request: datareq.create(ctx, { userId: user.id, kind: body.kind || 'delete', detail: body.detail }) }), { rl: ['money', 10] });
  authed('POST', '/api/account/data-request/:id/cancel', async ({ user, params }) => ({ request: datareq.cancel(ctx, { userId: user.id, id: Number(params.id) }) }), { rl: ['money', 20] });
  authed('GET', '/api/account/export', async ({ user, res }) => {
    const data = datareq.exportData(ctx, user.id);
    audit(ctx.db, { actor: 'user:' + user.id, action: 'datarequest.export' });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="dovi-my-data-' + new Date(ctx.now()).toISOString().slice(0, 10) + '.json"', 'cache-control': 'no-store', ...secHeaders() });
    res.end(JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
    return { __handled: true };
  }, { rl: ['money', 10] });
  admin('GET', '/api/admin/data-requests', async () => ({ requests: datareq.adminList(ctx) }));
  admin('POST', '/api/admin/data-requests/:id', async ({ params, body, identity }) => ({ request: datareq.adminSet(ctx, { id: Number(params.id), status: body.status, note: body.note, actor: 'admin:' + identity }) }));
  authed('GET', '/api/agent-keys', async ({ user }) => ({ keys: agentkeys.list(ctx, user.id), mcpUrl: ctx.cfg.publicUrl + '/mcp', available: !!ctx.executor }));
  authed('POST', '/api/agent-keys', async ({ user, body }) => { assertActive(user); return agentkeys.create(ctx, { userId: user.id, name: body.name, perPaymentMicro: parseUsd(body.perPayment), perDayMicro: parseUsd(body.perDay), days: body.days }); }, { rl: ['money', 20] });
  authed('POST', '/api/agent-keys/:id/revoke', async ({ user, params }) => agentkeys.revoke(ctx, { userId: user.id, id: params.id }), { rl: ['money', 40] });
  router.add('POST', '/mcp', async ({ req, res, body }) => { await mcp.handleHttp(ctx, req, res, body, { json, secHeaders }); return { __handled: true }; }, { auth: false, rl: ['mcp', 120] });
  router.add('GET', '/mcp', async () => { throw new HttpError(405, 'method_not_allowed', 'Use POST with a JSON-RPC body.'); }, { auth: false });
  authed('POST', '/api/autopay/confirm-off', async ({ user }) => xpay.confirmDisable(ctx, { userId: user.id }), { rl: ['money', 90] });
  authed('POST', '/api/requests', async ({ user, body }) => requests.createRequest(ctx, { userId: user.id, text: body.to, amountMicro: parseUsd(body.amount), note: body.note }), { rl: ['money', 20] });
  authed('GET', '/api/requests', async ({ user }) => requests.listRequests(ctx, user.id));
  authed('POST', '/api/requests/:id/decline', async ({ user, params }) => requests.decline(ctx, { userId: user.id, id: params.id }), { rl: ['auth', 30] });

  /* activity, notifications, agent, reports */
  const actFilter = (query) => ({ q: query.get('q') || '', group: query.get('group') || '', since: query.get('since'), until: query.get('until') });
  /* The EIP-712 message a smart wallet must actually sign: the original hash wrapped with the
     chain id and the account, so a signature cannot be replayed. Built here because this side has
     the hasher; nothing is signed server side. */
  authed('POST', '/api/wallet/typed-data', async ({ user, body }) => {
    assertActive(user);
    const addr = getAddress(ctx.db, user.id, 'base');
    if (!addr) throw new HttpError(409, 'no_wallet', 'There is no wallet on this account yet.');
    let td = body && body.typedData;
    if (typeof td === 'string') {
      try { td = JSON.parse(td); }
      catch { throw new HttpError(400, 'bad_typed_data', 'That signing request was not readable.'); }
    }
    if (!td || typeof td !== 'object' || !td.domain || !td.types || !td.primaryType || !td.message) throw new HttpError(400, 'bad_typed_data', 'That signing request was not readable.');
    return { replaySafe: require('./walletproof').replaySafeFor(td, addr, ctx.cfg.base.chainId || 8453) };
  }, { rl: ['auth', 60] });

  authed('GET', '/api/activity', async ({ user, query }) => {
    // Money that arrived from outside the app is only known on chain, and this is where someone
    // looks for it, so it is booked before the list is read. A scan in flight or throttled is fine:
    // the row shows on the next open, and the notice arrives either way.
    await require('./inbound').scan(ctx, user.id).catch(() => {});
    return { activity: listActivity(ctx.db, user.id, { limit: query.get('limit'), before: query.get('before'), ...actFilter(query) }) };
  });
  authed('GET', '/api/activity/export', async ({ user, query, res }) => {
    const csv = require('./activity').exportCsv(ctx.db, user.id, actFilter(query));
    audit(ctx.db, { actor: 'user:' + user.id, action: 'activity.export' });
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="dovi-activity-' + new Date(ctx.now()).toISOString().slice(0, 10) + '.csv"', 'cache-control': 'no-store', ...secHeaders() });
    res.end('\ufeff' + csv);
    return { __handled: true };
  }, { rl: ['money', 20] });
  authed('GET', '/api/notifications', async ({ user, query }) => ({ notifications: notifications.listNotifications(ctx.db, user.id, { limit: query.get('limit'), before: query.get('before'), group: query.get('group') }), unread: notifications.unreadCount(ctx.db, user.id) }));
  authed('POST', '/api/notifications/read', async ({ user, body }) => ({ marked: notifications.markRead(ctx.db, user.id, body.ids === 'all' ? 'all' : body.ids, ctx.now()), unread: notifications.unreadCount(ctx.db, user.id) }), { rl: ['bal', 120] });
  authed('GET', '/api/notifications/stream', async ({ user, req, res }) => { ctx.hub.subscribe(ctx.db, user.id, res, req.headers['last-event-id']); return { __handled: true }; });
  const askDay = () => new Date(ctx.now()).toISOString().slice(0, 10);
  const askUsage = (userId) => {
    const limit = ctx.cfg.askDailyFree;
    const row = ctx.db.prepare('SELECT n FROM ask_usage WHERE user_id = ? AND day = ?').get(userId, askDay());
    const used = row ? Number(row.n) : 0;
    const t = new Date(ctx.now()); const resetsAt = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1);
    return { limit, used, remaining: Math.max(0, limit - used), resetsAt };
  };
  authed('GET', '/api/agent/usage', async ({ user }) => askUsage(user.id));
  authed('POST', '/api/agent', async ({ user, body }) => {
    const u = askUsage(user.id);
    if (u.remaining <= 0) return { ok: false, code: 'ask_limit', message: 'You have used your ' + u.limit + ' free messages for today. They reset at midnight UTC.', usage: u };
    ctx.db.prepare('INSERT INTO ask_usage (user_id, day, n) VALUES (?, ?, 1) ON CONFLICT(user_id, day) DO UPDATE SET n = n + 1').run(user.id, askDay());
    const r = await agent.handle(ctx, user.id, body.text);
    ctx.db.prepare('INSERT INTO ask_intents (day, intent, n) VALUES (?, ?, 1) ON CONFLICT(day, intent) DO UPDATE SET n = n + 1').run(askDay(), String(r.intent || r.code || 'other').slice(0, 40));
    return { ...r, usage: askUsage(user.id) };
  }, { rl: ['money', 30] });
  authed('POST', '/api/agent/:id/approve', async ({ user, params }) => assertActive(user) || agent.approve(ctx, user.id, params.id), { rl: ['money', 30] });
  pub('POST', '/api/report', async ({ user, body }) => {
    const subject = String(body.subject || '').trim().slice(0, 120); const detail = String(body.detail || '').trim().slice(0, 2000);
    if (subject.length < 3 || detail.length < 10) throw new HttpError(400, 'report_too_short', 'Please add a short subject and a few details.');
    ctx.db.prepare('INSERT INTO reports (user_id, subject, detail, created_at) VALUES (?, ?, ?, ?)').run(user ? user.id : null, subject, detail, ctx.now());
    return { ok: true };
  }, { rl: ['report', 5], soft: true });

  /* admin */
  admin('GET', '/api/admin/earnings', async () => earnings(ctx));
  admin('POST', '/api/admin/ledger-backfill', async ({ user, body }) => {
    const out = require('./backfill').run(ctx, { dryRun: body && body.dryRun !== false });
    audit(ctx.db, { actor: 'admin:' + user.id, action: 'ledger.backfill', data: { dryRun: out.dryRun, totalPosted: out.totalPosted } });
    return out;
  });
  admin('GET', '/api/admin/claims', async () => ({
    byStatus: ctx.db.prepare('SELECT status, COUNT(*) AS n FROM claims GROUP BY status').all(),
    recent: ctx.db.prepare('SELECT id, status, amount_micro, fee_micro, recipient_label, expiry, created_at FROM claims ORDER BY created_at DESC LIMIT 25').all(),
    audit: recentAudit(ctx.db, 20),
  }));
  admin('POST', '/api/admin/chain', async ({ user, body }) => {
    try { ctx.registry.setStatus(String(body.id), String(body.status), 'admin:' + user.id); } catch (e) { throw new HttpError(400, 'refused', String(e.message)); }
    ctx.db.prepare('INSERT INTO chain_status (id, status, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at').run(body.id, body.status, ctx.now());
    audit(ctx.db, { actor: 'admin:' + user.id, action: 'chain.status', subject: body.id, data: { status: body.status } });
    return { ok: true, chains: ctx.registry.publicView() };
  });
  admin('GET', '/api/admin/x-outbox', async () => ({ queued: ctx.db.prepare("SELECT id, reply_to, text, status, created_at FROM x_outbox ORDER BY id DESC LIMIT 50").all(), mentions: ctx.db.prepare('SELECT tweet_id, author_handle, status, detail, claim_id, created_at FROM x_mentions ORDER BY created_at DESC LIMIT 50').all() }));
  admin('POST', '/api/admin/x-outbox/:id/sent', async ({ params }) => { ctx.db.prepare("UPDATE x_outbox SET status = 'sent', sent_at = ? WHERE id = ?").run(ctx.now ? ctx.now() : Date.now(), Number(params.id)); return { ok: true }; });
  admin('GET', '/api/admin/users', async ({ query }) => ({ users: controls.listUsers(ctx, { q: query ? query.get('q') || '' : '', limit: query ? query.get('limit') : null }) }));
  admin('POST', '/api/admin/users/:id/hold', async ({ user, params, body }) => controls.setHold(ctx, { userId: params.id, on: !!body.on, reason: body.reason, actor: 'admin:' + user.id }));
  admin('POST', '/api/admin/users/:id/limits', async ({ user, params, body }) => controls.setLimits(ctx, { userId: params.id, perClaimMicro: body.perClaimMicro, perDayMicro: body.perDayMicro, actor: 'admin:' + user.id }));
  /* support view of one account, built from fixed column lists so no secret or hash can leak into it */
  admin('GET', '/api/admin/users/:id', async ({ params }) => {
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'bad_user', 'That is not a user ID.');
    const u = ctx.db.prepare('SELECT id, display_name, created_at, frozen_at, admin_frozen_at, admin_frozen_reason, invited_by FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, 'no_user', 'No such account.');
    const n = (sql, ...a) => Number(ctx.db.prepare(sql).get(...a).n || 0);
    const lim = ctx.db.prepare('SELECT per_claim_micro, per_day_micro FROM user_limits WHERE user_id = ?').get(id);
    const auto = ctx.db.prepare('SELECT enabled, per_payment_micro, per_day_micro FROM autopay WHERE user_id = ?').get(id);
    return {
      user: { id: u.id, name: u.display_name, createdAt: u.created_at, selfFrozen: !!u.frozen_at, held: !!u.admin_frozen_at, holdReason: u.admin_frozen_reason, invitedBy: u.invited_by },
      identities: userIdentities(ctx.db, id).map((i) => ({ kind: i.kind, label: i.label, providerId: i.provider_id, verifiedAt: i.verified_at || null })),
      wallets: ctx.db.prepare('SELECT chain, address FROM addresses WHERE user_id = ?').all(id).map((a) => ({ chain: a.chain, address: a.address })),
      limits: { perClaimMicro: lim && lim.per_claim_micro != null ? String(lim.per_claim_micro) : null, perDayMicro: lim && lim.per_day_micro != null ? String(lim.per_day_micro) : null },
      counts: {
        paymentsSent: n('SELECT COUNT(*) AS n FROM claims WHERE sender_user_id = ?', id),
        paymentsReceived: n('SELECT COUNT(*) AS n FROM claims WHERE claimed_by_user_id = ?', id),
        activity: n('SELECT COUNT(*) AS n FROM activity WHERE user_id = ?', id),
        sessions: n('SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL', id),
      },
      autopay: auto ? { enabled: !!auto.enabled, perPaymentMicro: auto.per_payment_micro != null ? String(auto.per_payment_micro) : null, perDayMicro: auto.per_day_micro != null ? String(auto.per_day_micro) : null } : null,
      agentKeys: ctx.db.prepare('SELECT name, prefix, created_at, revoked_at, last_used_at FROM agent_keys WHERE user_id = ? ORDER BY id DESC LIMIT 10').all(id).map((k) => ({ name: k.name, prefix: k.prefix, createdAt: k.created_at, revokedAt: k.revoked_at || null, lastUsedAt: k.last_used_at || null })),
      sessions: ctx.db.prepare('SELECT label, created_at, last_seen_at, revoked_at FROM user_sessions WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT 8').all(id).map((s) => ({ label: s.label, createdAt: s.created_at, lastSeenAt: s.last_seen_at, revokedAt: s.revoked_at || null })),
    };
  });
  admin('POST', '/api/admin/banner', async ({ user, body }) => {
    if (body.hours != null && body.hours !== '') {
      const h = Number(body.hours);
      if (!Number.isInteger(h) || h < 1 || h > 336) throw new HttpError(400, 'bad_hours', 'Hours must be between 1 and 336.');
    }

    const r = controls.setBanner(ctx, { text: body.text, tone: body.tone, hours: body.hours, linkUrl: body.linkUrl, linkLabel: body.linkLabel, actor: 'admin:' + user.id });
    // an admin can also send the announcement to everyone's notifications (opt in per call, people can turn news off).
    // The fan-out runs in small chunks after this response, so the admin gets an immediate answer.
    if (r.banner && body.notify === true && ctx.notify) {
      const stats = require('./announce').broadcast(ctx, { text: r.banner.text, linkUrl: r.banner.linkUrl || null, linkLabel: r.banner.linkLabel || null, actor: 'admin:' + user.id });
      return { ...r, announce: { ref: stats.ref, queued: stats.users } };
    }
    return r;
  });

  // admin announcement screen: what is live now, how many people a notify would reach, and recent sends from the audit log
  admin('GET', '/api/admin/announce', async () => {
    const banner = controls.getBanner(ctx);
    const users = Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
    const recent = ctx.db.prepare("SELECT ts, actor, action, data FROM audit WHERE action IN ('admin.banner.set', 'admin.banner.clear', 'admin.announce', 'admin.announce.start') ORDER BY id DESC LIMIT 40").all().map((r) => {
      let d = null; try { d = r.data ? JSON.parse(r.data) : null; } catch { d = null; }
      let who = String(r.actor).replace(/^admin:/, '');
      const uid = Number(who);
      if (Number.isInteger(uid) && uid > 0) { const u = ctx.db.prepare('SELECT display_name FROM users WHERE id = ?').get(uid); if (u && u.display_name) who = u.display_name; }
      return { at: r.ts, who, kind: r.action.replace('admin.', ''), text: d && d.text ? String(d.text).slice(0, 200) : null, tone: d && d.tone ? d.tone : null, linkUrl: d && d.linkUrl ? String(d.linkUrl) : null, linkLabel: d && d.linkLabel ? String(d.linkLabel) : null, queued: d && d.users != null ? d.users : null, notified: d && d.notified != null ? d.notified : null, ref: d && d.ref ? String(d.ref) : null };
    });
    /* a start row is only shown when its broadcast never wrote a finished row */
    const finished = new Set(recent.filter((r) => r.kind === 'announce' && r.ref).map((r) => r.ref));
    const recentOut = recent.filter((r) => r.kind !== 'announce.start' || !finished.has(r.ref)).slice(0, 20)
      .map((r) => (r.kind === 'announce.start' ? { ...r, kind: 'announce', unfinished: true } : r));
    return { banner, users, recent: recentOut };
  });

  let execCache = null;
  admin('GET', '/api/admin/overview', async () => {
    const now = ctx.now ? ctx.now() : Date.now();
    const d0 = new Date(now);
    const startOfTodayUtc = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate());
    const last24h = now - 86400000;
    const n = (sql, ...args) => Number(ctx.db.prepare(sql).get(...args).n || 0);
    const totalUsers = n('SELECT COUNT(*) AS n FROM users');
    const newToday = n('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', startOfTodayUtc);
    const new24h = n('SELECT COUNT(*) AS n FROM users WHERE created_at >= ?', last24h);
    const activeToday = n('SELECT COUNT(DISTINCT user_id) AS n FROM user_sessions WHERE last_seen_at >= ?', startOfTodayUtc);
    const active24h = n('SELECT COUNT(DISTINCT user_id) AS n FROM user_sessions WHERE last_seen_at >= ?', last24h);
    const txToday = n('SELECT COUNT(*) AS n FROM activity WHERE created_at >= ?', startOfTodayUtc);
    const activeTxToday = n('SELECT COUNT(DISTINCT user_id) AS n FROM activity WHERE created_at >= ?', startOfTodayUtc);
    const pushSubs = n('SELECT COUNT(DISTINCT user_id) AS n FROM push_subscriptions');
    const referredUsers = n('SELECT COUNT(*) AS n FROM users WHERE invited_by IS NOT NULL');
    const heldUsers = n('SELECT COUNT(*) AS n FROM users WHERE admin_frozen_at IS NOT NULL');
    const openClaims = n("SELECT COUNT(*) AS n FROM claims WHERE status IN ('funded', 'pending')");
    const waitlistCount = n('SELECT COUNT(*) AS n FROM waitlist');
    const activeUsersToday = ctx.db.prepare("SELECT u.id, u.display_name AS name, MAX(s.last_seen_at) AS lastSeen, u.admin_frozen_at AS heldAt, (SELECT label FROM identities i WHERE i.user_id = u.id AND i.kind = 'x' LIMIT 1) AS xLabel, (SELECT label FROM identities i WHERE i.user_id = u.id AND i.kind IN ('email', 'google') LIMIT 1) AS mailLabel FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.last_seen_at >= ? GROUP BY u.id ORDER BY lastSeen DESC LIMIT 50").all(startOfTodayUtc)
      .map((r) => ({ id: r.id, name: r.name || ('user #' + r.id), target: r.xLabel || r.mailLabel || null, lastSeen: r.lastSeen, held: !!r.heldAt }));
    const activeUsers24h = ctx.db.prepare("SELECT u.id, u.display_name AS name, MAX(s.last_seen_at) AS lastSeen, u.admin_frozen_at AS heldAt, (SELECT label FROM identities i WHERE i.user_id = u.id AND i.kind = 'x' LIMIT 1) AS xLabel, (SELECT label FROM identities i WHERE i.user_id = u.id AND i.kind IN ('email', 'google') LIMIT 1) AS mailLabel FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.last_seen_at >= ? GROUP BY u.id ORDER BY lastSeen DESC LIMIT 50").all(last24h)
      .map((r) => ({ id: r.id, name: r.name || ('user #' + r.id), target: r.xLabel || r.mailLabel || null, lastSeen: r.lastSeen, held: !!r.heldAt }));
    const recentSignups = ctx.db.prepare("SELECT u.id, u.display_name AS name, u.created_at AS createdAt, u.invited_by AS invitedBy, u.admin_frozen_at AS heldAt, (SELECT label FROM identities i WHERE i.user_id = u.id AND i.kind = 'x' LIMIT 1) AS xLabel, (SELECT label FROM identities i WHERE i.user_id = u.id AND i.kind IN ('email', 'google') LIMIT 1) AS mailLabel FROM users u ORDER BY u.id DESC LIMIT 50").all()
      .map((r) => ({ id: r.id, name: r.name || ('user #' + r.id), target: r.xLabel || r.mailLabel || null, createdAt: r.createdAt, isNewToday: r.createdAt >= startOfTodayUtc, invited: r.invitedBy != null, held: !!r.heldAt }));
    const topReferrers = ctx.db.prepare('SELECT w.x_handle AS handle, w.ref_code AS code, (SELECT COUNT(*) FROM waitlist w2 WHERE w2.referred_by = w.id) + (SELECT COUNT(*) FROM users u WHERE u.invited_by = w.id) AS total FROM waitlist w ORDER BY total DESC, w.id ASC LIMIT 8').all()
      .filter((r) => Number(r.total) > 0)
      .map((r) => ({ handle: r.handle || r.code, code: r.code, referrals: Number(r.total) }));
    let ngnRate = null;
    try { const q = await require('./fx').ngnQuote(ctx); if (q && q.rate) ngnRate = Math.round(Number(q.rate)); } catch { /* fx optional */ }
    let executor = null;
    if (ctx.executor && typeof ctx.executor.address === 'function') {
      const freshCache = ctx.cfg.doviEnv !== 'test' && execCache && (now - execCache.at < 60_000);
      if (freshCache) executor = execCache.data;
      else {
        try {
          const timeout5s = () => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000));
          const address = await Promise.race([ctx.executor.address(), timeout5s()]);
          const wei = typeof ctx.executor.ethBalanceWei === 'function'
            ? await Promise.race([ctx.executor.ethBalanceWei(), timeout5s()]).catch(() => null)
            : null;
          const usdcMicro = ctx.chain && typeof ctx.chain.usdcBalance === 'function'
            ? await Promise.race([ctx.chain.usdcBalance(address), timeout5s()]).catch(() => null)
            : null;
          const ethWeiBig = wei != null ? BigInt(wei) : null;
          executor = {
            address,
            ethWei: ethWeiBig != null ? ethWeiBig.toString() : null,
            eth: ethWeiBig != null ? (Number(ethWeiBig) / 1e18).toFixed(5) : null,
            usdcMicro: usdcMicro != null ? BigInt(usdcMicro).toString() : null,
            estClaimsLeft: ethWeiBig != null ? Math.floor(Number(ethWeiBig) / 5e12) : null,
            lowGas: ethWeiBig != null ? ethWeiBig < 200000000000000n : false,
          };
          if (ctx.cfg.doviEnv !== 'test') execCache = { at: now, data: executor };
        } catch { /* executor telemetry optional */ }
      }
    }
    return { totalUsers, newToday, new24h, activeToday, active24h, txToday, activeTxToday, pushSubs, referredUsers, heldUsers, openClaims, waitlistCount, ngnRate, executor, activeUsersToday, activeUsers24h, recentSignups, topReferrers };
  });

  admin('POST', '/api/admin/rate-push', async ({ user }) => {
    const res = await require('./rate-notify').tick(ctx, { force: true });
    audit(ctx.db, { actor: 'admin:' + user.id, action: 'admin.rate_push', data: res });
    return res;
  });
  pub('GET', '/api/banner', async () => ({ banner: controls.getBanner(ctx) }), { rl: ['public', 240], soft: true });
  admin('POST', '/api/admin/sweep', async () => claims.sweep(ctx));

  const waitlistOrigins = new Set(String((ctx.env && ctx.env.DOVI_WAITLIST_ORIGINS) || 'https://dovi.finance,https://www.dovi.finance').split(',').map((x) => x.trim()).filter(Boolean));
  const waitlistOriginOk = (req) => waitlistOrigins.has(String(req.headers.origin || ''));


  const attr = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function servePayPage(req, res, pathname) {
    let html;
    try { html = require('node:fs').readFileSync(require('node:path').join(ctx.cfg.publicDir, 'pay.html'), 'utf8'); } catch { return false; }
    let title = 'Pay on DOVI'; let desc = 'Pay in dollars with just an X handle or an email. They claim with one login. No wallet needed.';
    try {
      const code = /^\/p\/(.+)$/.exec(pathname);
      if (code) {
        const v = paylinks.publicView(ctx, code[1]);
        if (v && v.active) { title = v.title + ' | Pay ' + v.handle + ' on DOVI'; desc = (v.amountMicro ? formatUsd(BigInt(v.amountMicro)) + ' to ' : 'Pay ') + v.handle + ' in dollars. Sign in, check the details and approve. No wallet needed.'; }
      } else {
        const h = '@' + pathname.split('/')[2].replace(/^@/, '');
        title = 'Pay ' + h + ' on DOVI'; desc = 'Pay ' + h + ' in dollars with just their X handle. They claim with one login. No wallet needed.';
      }
    } catch { /* keep defaults */ }
    const img = ctx.cfg.ogImage || (ctx.cfg.publicUrl + '/brand/dovi-og-background-20260828.png');
    const self = ctx.cfg.payBaseUrl + pathname;
    const meta = '<title>' + attr(title) + '</title><meta name="description" content="' + attr(desc) + '"><meta name="dovi-app" content="' + attr(ctx.cfg.publicUrl) + '"><meta property="og:url" content="' + attr(self) + '"><meta property="og:type" content="website"><meta property="og:site_name" content="DOVI"><meta property="og:title" content="' + attr(title) + '"><meta property="og:description" content="' + attr(desc) + '"><meta property="og:image" content="' + attr(img) + '"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + attr(title) + '"><meta name="twitter:description" content="' + attr(desc) + '"><meta name="twitter:image" content="' + attr(img) + '">';
    html = html.replace(/<title>[\s\S]*?<\/title>/, () => meta);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...secHeaders() });
    if (req.method === 'HEAD') { res.end(); return true; }
    res.end(html); return true;
  }


  function renderProofShell(html, { netLabel, testnet, bodyHtml }) {
    let out = html.replace(/<span class="chip [^"]*" id="net">([\s\S]*?)<\/span>/, (_, inner) => {
      const svg = (/<svg[\s\S]*?<\/svg>/.exec(inner) || [''])[0];
      return '<span class="chip ' + (testnet ? 'test' : 'live') + '" id="net">' + svg + attr(netLabel) + '</span>';
    });
    out = out.replace(/<main class="shell payshell" id="view" tabindex="-1">[\s\S]*?<\/main>/, () => '<main class="shell payshell" id="view" tabindex="-1">' + bodyHtml + '</main>');
    return out;
  }

  async function serveProofOverviewPage(req, res) {
    let html;
    try { html = require('node:fs').readFileSync(require('node:path').join(ctx.cfg.publicDir, 'proof.html'), 'utf8'); } catch { return false; }
    const st = require('./stats').cached(ctx);
    const netLabel = st.testnet ? 'Test network' : 'Base';
    const netChip = '<span class="chip ' + (st.testnet ? 'test' : 'live') + '">' + attr(st.network) + '</span>';
    const blk = st.indexedToBlock != null ? '#' + Number(st.indexedToBlock).toLocaleString('en-US') : 'Live';
    const contractRow = st.contract
      ? '<div class="r"><span>Escrow contract</span>' + (st.explorerAddress ? '<a href="' + attr(st.explorerAddress + st.contract) + '" target="_blank" rel="noopener"><b>' + attr(st.contract.slice(0, 8) + '...' + st.contract.slice(-6)) + '</b></a>' : '<b>' + attr(st.contract.slice(0, 8) + '...' + st.contract.slice(-6)) + '</b>') + '</div>'
      : '';
    const bodyHtml = '<h1 class="sr">Payment proof and verification: DOVI</h1>'
      + '<div class="card paycard"><div class="proof-top">' + netChip + '<span class="proof-st done">Live</span></div>'
      + '<small class="proof-k">Escrow verification</small><h2 class="live-h">Verify payments on ' + attr(st.network) + '</h2>'
      + '<div style="margin:14px 0 18px;border-radius:18px;overflow:hidden;border:1px solid var(--line);background:var(--white)"><picture><source srcset="/brand/proof-onchain.avif" type="image/avif"><img src="/brand/proof-onchain.webp" alt="On chain escrow verification illustration in dark green 3d glass" width="1600" height="905" loading="lazy" decoding="async" style="display:block;width:100%;max-width:100%;height:auto;border-radius:18px"></picture></div>'
      + '<div class="card"><dl class="rows">'
      + contractRow
      + '<div class="r"><dt>Indexed block</dt><dd><b>' + attr(blk) + '</b></dd></div>'
      + '<div class="r"><dt>Settlement asset</dt><dd><b>USDC on ' + attr(st.network) + '</b></dd></div>'
      + '</dl></div>'
      + '<p class="note" style="text-align:center">Every DOVI payment has a public cryptographic receipt on ' + attr(st.network) + '. Anyone can check the escrow and settlement on the block explorer.</p>'
      + '<a class="btn block mint" href="https://dovi.finance/">Pay anyone by handle with DOVI</a></div>';
    html = renderProofShell(html, { netLabel, testnet: !!st.testnet, bodyHtml });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...secHeaders() });
    if (req.method === 'HEAD') { res.end(); return true; }
    res.end(html); return true;
  }

  async function serveProofPage(req, res, pathname) {
    let html;
    try { html = require('node:fs').readFileSync(require('node:path').join(ctx.cfg.publicDir, 'proof.html'), 'utf8'); } catch { return false; }
    let title = 'DOVI receipt'; let desc = 'A payment receipt shared from DOVI. Anyone can check it on the block explorer.';
    let v = null;
    try {
      v = receipts.view(ctx, pathname.split('/')[2], { count: false });
      if (v) { title = 'Receipt: ' + formatUsd(BigInt(v.amountMicro)) + (v.role === 'sender' ? ' sent to ' + v.to : ' from ' + v.from) + ' | DOVI'; desc = 'A DOVI payment receipt on ' + v.network + '. The transactions can be checked on the block explorer.'; }
    } catch { /* keep defaults */ }
    const img = ctx.cfg.ogImage || (ctx.cfg.publicUrl + '/brand/og.jpg');
    const meta = '<title>' + attr(title) + '</title><meta name="description" content="' + attr(desc) + '"><meta name="robots" content="noindex"><meta name="dovi-app" content="' + attr(ctx.cfg.publicUrl) + '"><meta property="og:url" content="' + attr(ctx.cfg.payBaseUrl + pathname) + '"><meta property="og:type" content="website"><meta property="og:site_name" content="DOVI"><meta property="og:title" content="' + attr(title) + '"><meta property="og:description" content="' + attr(desc) + '"><meta property="og:image" content="' + attr(img) + '"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + attr(title) + '"><meta name="twitter:description" content="' + attr(desc) + '"><meta name="twitter:image" content="' + attr(img) + '">';
    html = html.replace(/<title>[\s\S]*?<meta name="twitter:image:alt"[^>]*>/, () => meta);
    if (!html.includes(meta)) html = html.replace(/<title>[\s\S]*?<\/title>/, () => meta);
    const STATUS_MAP = { funded: ['Waiting to be claimed', 'wait'], claimed: ['Claimed', 'done'], returned: ['Taken back by the sender', 'back'] };
    const netLabel = v ? (v.testnet ? 'Test network' : v.network) : (ctx.cfg.base.testnet ? 'Test network' : 'Base');
    const testnet = v ? !!v.testnet : !!ctx.cfg.base.testnet;
    let bodyHtml;
    if (!v) {
      bodyHtml = '<h1 class="sr">' + attr(title) + '</h1><div class="card paycard"><div class="pay-gone"><span aria-hidden="true">?</span><h2>This receipt is not available</h2><p>The link may have been turned off by the person who shared it.</p><a class="btn block" href="/">Go to DOVI</a></div></div>';
    } else {
      const st = STATUS_MAP[v.status] || [v.status, 'wait'];
      const roleTitle = v.role === 'sender' ? 'Payment sent' : 'Payment received';
      const when = v.claimedAt || v.returnedAt || v.sentAt;
      const whenTxt = when ? new Date(when).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '';
      const txRow = (label, hash) => {
        if (!hash) return '';
        const short = hash.slice(0, 8) + '...' + hash.slice(-6);
        return '<div class="r"><dt>' + attr(label) + '</dt><dd>' + (v.explorerTx ? '<a href="' + attr(v.explorerTx + hash) + '" target="_blank" rel="noopener"><b>' + attr(short) + '</b></a>' : '<b>' + attr(short) + '</b>') + '</dd></div>';
      };
      const txs = v.txs && (v.txs.send || v.txs.claim || v.txs.reclaim)
        ? '<h3 class="mini">On the chain</h3><div class="card"><dl class="rows">' + txRow('Payment sent', v.txs.send) + txRow('Claimed', v.txs.claim) + txRow('Taken back', v.txs.reclaim) + '</dl></div>'
        : '';
      bodyHtml = '<h1 class="sr">' + attr(title) + '</h1><div class="card paycard proof"><div class="proof-top"><span class="chip ' + (v.testnet ? 'test' : 'live') + '">' + attr(v.network) + (v.testnet ? ', test network' : '') + '</span><span class="proof-st ' + attr(st[1]) + '">' + attr(st[0]) + '</span></div>'
        + '<small class="proof-k">' + attr(roleTitle) + '</small><div class="proof-amt">' + attr(formatUsd(BigInt(v.amountMicro))) + '</div><div class="proof-ft">USDC</div>'
        + '<div class="card"><dl class="rows"><div class="r"><dt>From</dt><dd><b>' + attr(v.from || 'Sender') + '</b></dd></div><div class="r"><dt>To</dt><dd><b>' + attr(v.to) + '</b></dd></div>'
        + (whenTxt ? '<div class="r"><dt>Date</dt><dd><b>' + attr(whenTxt) + '</b></dd></div>' : '')
        + (v.feeMicro && v.feeMicro !== '0' ? '<div class="r"><dt>DOVI fee</dt><dd><b>' + attr(formatUsd(BigInt(v.feeMicro))) + '</b></dd></div>' : '')
        + (v.note ? '<div class="r"><dt>Note</dt><dd><b>' + attr(v.note) + '</b></dd></div>' : '')
        + '</dl></div>'
        + txs
        + '<p class="note" style="text-align:center">This receipt was shared by one of the people in the payment. Anyone can check the transactions on the block explorer.</p>'
        + '<a class="btn block mint" href="https://dovi.finance/">Pay anyone by handle with DOVI</a></div>';
    }
    html = renderProofShell(html, { netLabel, testnet, bodyHtml });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...secHeaders() });
    if (req.method === 'HEAD') { res.end(); return true; }
    res.end(html); return true;
  }


  async function serveGiveawayPage(req, res, pathname) {
    let html;
    try { html = require('node:fs').readFileSync(require('node:path').join(ctx.cfg.publicDir, 'giveaway.html'), 'utf8'); } catch { return false; }
    let title = 'DOVI giveaway'; let desc = 'A giveaway draw run by DOVI. The winners are picked at random and the draw can be checked.';
    try { const v = giveaway.publicView(ctx, pathname.split('/')[2]); if (v) { title = (v.status === 'drawn' ? 'Giveaway winners' : 'Giveaway') + (v.creator ? ' from ' + v.creator : '') + ' | DOVI'; desc = v.winners + (v.winners === 1 ? ' winner' : ' winners') + ' picked at random from people who retweeted and replied. The draw record is public.'; } } catch { /* keep defaults */ }
    const img = ctx.cfg.ogImage || (ctx.cfg.publicUrl + '/brand/dovi-og-background-20260828.png');
    const meta = '<title>' + attr(title) + '</title><meta name="description" content="' + attr(desc) + '"><meta name="robots" content="noindex"><meta name="dovi-app" content="' + attr(ctx.cfg.publicUrl) + '"><meta property="og:url" content="' + attr(ctx.cfg.payBaseUrl + pathname) + '"><meta property="og:type" content="website"><meta property="og:site_name" content="DOVI"><meta property="og:title" content="' + attr(title) + '"><meta property="og:description" content="' + attr(desc) + '"><meta property="og:image" content="' + attr(img) + '"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + attr(title) + '"><meta name="twitter:description" content="' + attr(desc) + '"><meta name="twitter:image" content="' + attr(img) + '">';
    html = html.replace(/<title>[\s\S]*?<\/title>/, () => meta);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...secHeaders() });
    if (req.method === 'HEAD') { res.end(); return true; }
    res.end(html); return true;
  }

  async function serveInvoicePage(req, res, pathname) {
    let html;
    try { html = require('node:fs').readFileSync(require('node:path').join(ctx.cfg.publicDir, 'invoice.html'), 'utf8'); } catch { return false; }
    let title = 'DOVI Invoice'; let desc = 'An invoice on DOVI. Pay with USDC or dynamic Nigerian bank transfer.';
    try {
      const code = pathname.split('/')[2];
      const v = invoices.publicView(ctx, code);
      if (v) {
        title = 'Invoice: ' + v.amountFormattedUsd + ' | ' + v.title + ' | DOVI';
        desc = 'Invoice ' + v.invoiceNumber + ' for ' + v.customerName + ' from @' + v.handle.replace(/^@/, '') + '. Amount: ' + v.amountFormattedUsd + '.';
      }
    } catch { /* keep defaults */ }
    const img = ctx.cfg.ogImage || (ctx.cfg.publicUrl + '/brand/dovi-og-background-20260828.png');
    const meta = '<title>' + attr(title) + '</title><meta name="description" content="' + attr(desc) + '"><meta name="robots" content="noindex"><meta name="dovi-app" content="' + attr(ctx.cfg.publicUrl) + '"><meta property="og:url" content="' + attr(ctx.cfg.payBaseUrl + pathname) + '"><meta property="og:type" content="website"><meta property="og:site_name" content="DOVI"><meta property="og:title" content="' + attr(title) + '"><meta property="og:description" content="' + attr(desc) + '"><meta property="og:image" content="' + attr(img) + '"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="' + attr(title) + '"><meta name="twitter:description" content="' + attr(desc) + '"><meta name="twitter:image" content="' + attr(img) + '">';
    html = html.replace(/<title>[\s\S]*?<\/title>/, () => meta);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...secHeaders() });
    if (req.method === 'HEAD') { res.end(); return true; }
    res.end(html); return true;
  }

  async function handler(req, res) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); return res.end('{"error":"bad_request","message":"Bad request."}'); }
    const pathname = url.pathname;
    if (ctx.cfg.base.testnet && !ctx.cfg.indexable) res.setHeader('x-robots-tag', 'noindex, nofollow');
    const t0 = Date.now(); const rid = require('node:crypto').randomBytes(6).toString('hex');
    res.setHeader('x-request-id', rid);
    if (ctx.reqlog) res.on('finish', () => ctx.reqlog({ ts: new Date(t0).toISOString(), rid, m: req.method, p: require('./reqlog').redact(pathname), s: res.statusCode, ms: Date.now() - t0, u: req.__uid || null }));
    /* Modules declare the HTTP status they want with .status or .http. Anything that deliberately
       names a 4xx is telling the user something true, so pass its message through instead of
       replacing it with the generic line and logging it as unhandled. A 5xx deliberately does NOT
       qualify: a failing module should still show up in the log. */
    const declaredStatus = (e) => Number(e && (e.status || e.http)) || 0;
    const declaredClientError = (e) => { const s = declaredStatus(e); return s >= 400 && s < 500; };
    const fail = (e) => {
      const known = e instanceof HttpError || e instanceof controls.ControlError || e instanceof tokens.TokenError || e instanceof recovery.RecoveryError || e instanceof swap.SwapError || e instanceof claims.ClaimError || e instanceof send.SendError || e instanceof requests.RequestError || e instanceof batch.BatchError || e instanceof withdraw.WithdrawError || e instanceof intents.IntentsError || e instanceof naira.NairaError || e instanceof cards.CardsError || e instanceof dynamicAccounts.DynamicAccountError || e instanceof treasury.TreasuryError || e instanceof invoices.InvoiceError || e instanceof payouts.PayoutError || e instanceof rails.RailError || e instanceof rates.RateError || e instanceof ledger.LedgerError || e instanceof devkeys.ApiKeyError || e instanceof webhooks.WebhookError || e instanceof xpay.XPayError || e instanceof agentkeys.AgentKeyError || e instanceof datareq.DataRequestError || e instanceof waitlist.WaitlistError || e instanceof paylinks.PaylinkError || e instanceof receipts.ReceiptError || e instanceof giveaway.GiveawayError || e instanceof MoneyError || e instanceof IdError || e instanceof ChainNotLive || e instanceof borrowmath.BorrowError || (e && e.code === 'identity_taken') || declaredClientError(e);
      const status = e instanceof ChainNotLive ? 503 : (declaredStatus(e) || (known ? 400 : 500));
      if (!known) console.error('[dovi] unhandled', e && e.stack || e);
      if (req.__apiKey) devkeys.record(ctx, { keyId: req.__apiKey.keyId, userId: req.__apiKey.userId, method: req.method, path: pathname, status, ms: Date.now() - t0 });
      const code = e instanceof ChainNotLive ? 'chain_not_live' : (e.code || 'server_error');
      const message = e instanceof ChainNotLive ? 'DOVI is paused on this network right now. Please try again soon.' : (known ? e.message : 'Something went wrong. Please try again.');
      if (!res.headersSent) json(res, status, e && e.details ? { error: code, message, details: e.details } : { error: code, message }, secHeaders());
    };
    try {
      if (pathname.startsWith('/cdpapi') || pathname.startsWith('/cdpwallet')) {
        if (!hit('cdp:' + clientIp(req), 180, 60000)) throw new HttpError(429, 'rate_limited', 'Too many requests. Please slow down.');
        if (req.headers.origin && !originOk(req, ctx.cfg.publicUrl)) throw new HttpError(403, 'bad_origin', 'That request was blocked.');
        if (req.method !== 'GET' && req.method !== 'HEAD' && ctx.cfg.doviEnv !== 'test' && !req.headers.origin) {
          const ref = req.headers.referer;
          const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
          let refOk = false;
          if (ref && ctx.cfg.publicUrl) {
            try { refOk = new URL(ref).origin === new URL(ctx.cfg.publicUrl).origin; } catch {}
          }
          if (!refOk && sfs !== 'same-origin') throw new HttpError(403, 'bad_origin', 'That request was blocked.');
        }
        /* The wallet SDK talks to Coinbase through here, so this is the actual signing path. A
           frozen account is refused even when it already holds a CDP session from before the freeze. */
        const cdpWho = sessionIdentity(ctx, req);
        if (cdpWho) {
          const cdpOwner = userFromSession(ctx, cdpWho);
          if (cdpOwner && (cdpOwner.frozen_at || cdpOwner.admin_frozen_at)) {
            return json(res, 423, { error: cdpOwner.admin_frozen_at ? 'account_on_hold' : 'account_frozen', message: 'This account is frozen, so signing is paused. Unfreeze it in Account to continue.' }, secHeaders());
          }
        }
        return ctx.cdpProxy(req, res, url);
      }
      const m = router.match(req.method === 'HEAD' ? 'GET' : req.method, pathname);
      if (m) {
        const { route, params } = m;
        const bearer = (() => { const h = String(req.headers.authorization || ''); const b = /^Bearer\s+(\S+)$/i.exec(h); return b ? b[1] : null; })();
        const identity = sessionIdentity(ctx, req);
        let user = identity ? userFromSession(ctx, identity) : null;
        /* API keys are honoured only on routes that opt in with keyAuth. /api/v1/keys stays session-cookie only. */
        if (!user && bearer && route.opts.keyAuth) {
          const key = devkeys.resolve(ctx, bearer);
          if (key && key.mode === 'test' && ctx.cfg.doviEnv === 'production' && !ctx.cfg.base.testnet) {
            throw new HttpError(403, 'test_key_on_mainnet', 'Test mode API keys cannot be used on Base mainnet.');
          }
          if (key) { user = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(key.userId) || null; if (user) req.__apiKey = key; }
        }
        if (req.__apiKey && !hit('key:' + req.__apiKey.keyId, 120, 60000)) throw new HttpError(429, 'rate_limited', 'Too many requests. Please slow down.');
        if (req.method !== 'GET' && req.method !== 'HEAD' && !originOk(req, ctx.cfg.publicUrl) && !req.__apiKey && !(pathname.startsWith('/api/waitlist/') && waitlistOriginOk(req)) && !(req.url.startsWith('/api/waitlist/x/callback')) && !(req.url.startsWith('/api/auth/x/callback')) && !(req.url.startsWith('/api/csp-report')) && pathname !== '/mcp' && pathname !== '/unsubscribe' && pathname !== '/api/nuvion/webhook' && pathname !== '/api/bills/webhook') throw new HttpError(403, 'bad_origin', 'That request was blocked.');
        if (route.opts.rl) { const [bucket, max] = route.opts.rl; if (!hit(bucket + ':' + route.re.source + ':' + clientIp(req), max, 60000)) throw new HttpError(429, 'rate_limited', 'Too many requests. Please slow down.'); }
        req.__uid = user ? user.id : null;
        if (req.__apiKey && !devkeys.scoped(req.__apiKey, pathname)) throw new HttpError(403, 'insufficient_scope', 'That key is not allowed to use this endpoint.');
        if (req.__apiKey && !devkeys.allows(req.__apiKey.scopes, req.method)) throw new HttpError(403, 'insufficient_scope', 'That key cannot make this kind of request.');
        /* A key is capability for an account, so a frozen account cannot use one either. The
           handlers' own assertActive calls do not cover every keyAuth route, so the check is here
           as well as in the session branch below. */
        if (req.__apiKey && user) assertActive(user);
        if (route.opts.auth && !user) throw new HttpError(401, 'sign_in_required', 'Please sign in.');
        if (route.opts.admin && !require('./admincheck').isAdmin(ctx, user, identity)) throw new HttpError(403, 'forbidden', 'Not allowed.');
        let rawBody = null;
        let body = {};
        if (req.method === 'POST' && pathname !== '/unsubscribe') {
          if (route.opts.rawBody) {
            rawBody = await readRaw(req);
            try { body = JSON.parse(rawBody || '{}'); } catch { body = {}; }
          } else body = await readJson(req);
        }
        if (user && !req.__apiKey && txpin.isSpend(req.method, pathname)) {
          /* The frozen check sits here as well as in the handlers, so a spend route that forgets
             assertActive still cannot be reached while the account is frozen. Unfreeze is the one
             exception, because it is the action that clears the flag. */
          if (pathname !== '/api/account/unfreeze') assertActive(user);
          txpin.assertSpend(ctx, user, body);
        }
        const startedApi = Date.now();
        const out = await route.handler({ req, res, params, query: url.searchParams, body, rawBody, identity, user });
        if (req.__apiKey) devkeys.record(ctx, { keyId: req.__apiKey.keyId, userId: req.__apiKey.userId, method: req.method, path: pathname, status: 200, ms: Date.now() - startedApi });
        if (out && out.__handled) return;
        if (out && out.__redirect) { const h = { location: out.__redirect, 'cache-control': 'no-store' }; if (out.__cookie) h['set-cookie'] = out.__cookie; res.writeHead(302, h); return res.end(); }
        const h = { ...secHeaders() };
        if (out && out.__cookie) { h['set-cookie'] = out.__cookie; delete out.__cookie; }
        return json(res, 200, out, h);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname.replace(/\/$/, '') === '/judges') { sendHtml(res, 200, legal.judges(ctx)); return; }
      const LEGAL = { '/privacy': 'privacy', '/privacy.html': 'privacy', '/terms': 'terms', '/terms.html': 'terms', '/refunds': 'refunds', '/cookies': 'cookies', '/data-request': 'data-request' };
      if ((req.method === 'GET' || req.method === 'HEAD') && LEGAL[pathname.replace(/\/$/, '')]) { const html = legal.render(ctx, LEGAL[pathname.replace(/\/$/, '')]); if (html) { sendHtml(res, 200, html); return; } }
      const gvPage = /^\/g\/\d{1,10}$/.test(pathname);
      if (gvPage && (req.method === 'GET' || req.method === 'HEAD')) { if (await serveGiveawayPage(req, res, pathname)) return; }
      if ((pathname === '/proof' || pathname === '/proof/') && (req.method === 'GET' || req.method === 'HEAD')) { if (await serveProofOverviewPage(req, res)) return; }
      const proofPage = /^\/r\/[2-9a-hj-km-np-zA-HJ-NP-Z]{12}$/.test(pathname);
      if (proofPage && (req.method === 'GET' || req.method === 'HEAD')) { if (await serveProofPage(req, res, pathname)) return; }
      const payPage = /^\/(?:pay\/@?[A-Za-z0-9_]{1,15}|p\/[2-9a-hj-km-np-zA-HJ-NP-Z]{8})$/.test(pathname);
      if (payPage && (req.method === 'GET' || req.method === 'HEAD')) { if (await servePayPage(req, res, pathname)) return; }
      const invoicePage = /^\/(?:invoice\/[2-9a-hj-km-np-zA-HJ-NP-Z]{10}|i\/[2-9a-hj-km-np-zA-HJ-NP-Z]{10})$/.test(pathname);
      if (invoicePage && (req.method === 'GET' || req.method === 'HEAD')) { if (await serveInvoicePage(req, res, pathname)) return; }
      if (pathname === '/robots.txt') {
        if (ctx.cfg.base.testnet && !ctx.cfg.indexable) { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' }); return res.end('User-agent: *\nDisallow: /\n'); }
        if (serveStatic(ctx.cfg.publicDir, '/robots.txt', req, res)) return;
      }
      if (pathname === '/sitemap.xml') {
        if (serveStatic(ctx.cfg.publicDir, '/sitemap.xml', req, res)) return;
      }
      const claimPage = /^\/(?:claim\/0x[0-9a-f]{64}|c\/[2-9a-hj-km-np-zA-HJ-NP-Z]{8})$/.exec(pathname);
      if (claimPage && (req.method === 'GET' || req.method === 'HEAD')) { if (serveStatic(ctx.cfg.publicDir, '/claim.html', req, res)) return; }
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/waitlist') { res.writeHead(302, { location: '/app', 'cache-control': 'no-store' }); res.end(); return; }
      if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(ctx.cfg.publicDir, pathname, req, res, PAGES)) return;
      if (pathname.startsWith('/api/')) return json(res, 404, { error: 'not_found', message: 'Not found.' });
      if ((req.method === 'GET' || req.method === 'HEAD') && /text\/html/i.test(String(req.headers.accept || ''))) {
        if (req.method === 'HEAD') {
          res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...secHeaders() });
          res.end();
          return;
        }
        sendHtml(res, 404, notFoundHtml());
        return;
      }
      return json(res, 404, { error: 'not_found', message: 'Not found.' }, secHeaders());
    } catch (e) { fail(e); }
  }
  return { handler, router };
}

function notFoundHtml() {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Page not found | DOVI</title><link rel="manifest" href="/manifest.json"><meta name="theme-color" content="#f3efe6"><link rel="icon" href="/mark.svg" type="image/svg+xml"><link rel="apple-touch-icon" sizes="180x180" href="/brand/pwa/apple-touch-icon-180.png"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3efe6;color:#07130f;font:16px/1.45 system-ui,sans-serif}main{max-width:28rem;padding:32px 20px;text-align:center}.mark{margin:0 0 18px;font-weight:900;letter-spacing:.14em}h1{margin:0 0 8px;font-size:32px;line-height:1.1}p{margin:0 0 20px}nav{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}a{display:inline-block;padding:12px 16px;border-radius:12px;font-weight:800;text-decoration:none}a.mint{background:#24e47d;color:#07130f}a.ghost{color:#07130f;border:1px solid #07130f}</style></head><body><main><p class="mark">DOVI</p><h1>Page not found</h1><p>That link does not go anywhere.</p><nav><a class="mint" href="/app">Open DOVI</a><a class="ghost" href="/">Home</a></nav></main><script type="module" src="/js/pwa.js?v=dev"></script></body></html>';
}

module.exports = { createApp };
