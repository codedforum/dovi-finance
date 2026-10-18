'use strict';
const COOKIE = 'dovi_sess';

function defaultSessions() {
  const cdpAuth = require('../../lib/cdp-auth');
  return { mint: (identity) => cdpAuth.mintSession(identity), verify: (token) => cdpAuth.verifySession(token) };
}

function parseCookie(header, name = COOKIE) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(header || '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

function cookieFor(token, { secure = true, maxAge = 2592000 } = {}) {
  return COOKIE + '=' + encodeURIComponent(token) + '; HttpOnly; ' + (secure ? 'Secure; ' : '') + 'SameSite=Lax; Path=/; Max-Age=' + maxAge;
}

function clearCookie({ secure = true } = {}) {
  return COOKIE + '=; HttpOnly; ' + (secure ? 'Secure; ' : '') + 'SameSite=Lax; Path=/; Max-Age=0';
}

function sessionIdentity(ctx, req) {
  const token = parseCookie(req.headers && req.headers.cookie);
  if (!token) return null;
  return ctx.sessions.verify(token) || null;
}

module.exports = { COOKIE, defaultSessions, parseCookie, cookieFor, clearCookie, sessionIdentity };
