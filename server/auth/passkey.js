'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('../http');

const RP_NAME = 'DOVI';
const TTL = 5 * 60 * 1000;
/* Only used when the database double does not actually store rows. */
const pending = new Map();

function nowOf(ctx) {
  const n = ctx && typeof ctx.now === 'function' ? Number(ctx.now()) : Date.now();
  return Number.isFinite(n) ? n : Date.now();
}

function expired() {
  return new HttpError(400, 'passkey_expired', 'That passkey request expired. Please try again.');
}

function challengeFromRow(row) {
  const uid = row.user_id == null ? null : Number(row.user_id);
  return {
    type: row.type,
    userId: Number.isFinite(uid) ? uid : null,
    challenge: row.challenge,
    exp: Number(row.expires_at),
  };
}

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function unb64u(s) { return Buffer.from(String(s || ''), 'base64url'); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest(); }

/* WebAuthn clone detection: a counter must rise, except when both sides are still 0. */
function acceptCounter(stored, next) {
  const prev = Number(stored) || 0;
  const cur = Number(next) || 0;
  if (!Number.isFinite(prev) || !Number.isFinite(cur) || prev < 0 || cur < 0) return false;
  if (prev > 0 && cur <= prev) return false;
  return true;
}

function rp(ctx) {
  const u = new URL(ctx.cfg.publicUrl || 'https://dovi.finance');
  return { id: u.hostname, origin: u.origin };
}

function remember(ctx, type, userId, challenge) {
  const now = nowOf(ctx);
  const id = crypto.randomBytes(16).toString('hex');
  const exp = now + TTL;
  const uid = userId == null || userId === '' ? null : Number(userId);
  if (uid != null && !Number.isFinite(uid)) throw new HttpError(400, 'passkey_invalid', 'That passkey request was not readable.');
  try {
    ctx.db.prepare('DELETE FROM passkey_challenges WHERE expires_at <= ?').run(now);
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || ''))) throw e;
  }
  let stored = false;
  try {
    ctx.db.prepare('INSERT INTO passkey_challenges (id, type, user_id, challenge, expires_at) VALUES (?, ?, ?, ?, ?)').run(id, type, uid, challenge, exp);
    const got = ctx.db.prepare('SELECT id FROM passkey_challenges WHERE id = ?').get(id);
    stored = !!(got && got.id === id);
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || ''))) throw e;
  }
  if (!stored) pending.set(id, { type, userId: uid, challenge, exp });
  return id;
}

/* One statement deletes the matching row, so a second use finds nothing. */
function take(ctx, id, type) {
  const now = nowOf(ctx);
  const key = String(id || '');
  let row = null;
  try {
    row = ctx.db.prepare(`
      DELETE FROM passkey_challenges
      WHERE id = ? AND type = ? AND expires_at > ?
      RETURNING type, user_id, challenge, expires_at
    `).get(key, type, now) || null;
  } catch (e) {
    if (e && /no such table/i.test(String(e.message || ''))) throw e;
    row = null;
  }
  if (row) {
    pending.delete(key);
    return challengeFromRow(row);
  }
  const mem = pending.get(key);
  if (!mem) throw expired();
  if (!(Number(mem.exp) > now)) {
    pending.delete(key);
    throw expired();
  }
  if (mem.type !== type) throw expired();
  pending.delete(key);
  return mem;
}

// Minimal CBOR reader. Handles definite length maps, arrays, byte and text strings, ints and tags.
function cbor(buf, off = 0) {
  const first = buf[off];
  if (first == null) throw new Error('cbor_eof');
  const major = first >> 5;
  const minor = first & 31;
  let p = off + 1;
  let len = minor;
  if (minor === 24) { len = buf.readUInt8(p); p += 1; }
  else if (minor === 25) { len = buf.readUInt16BE(p); p += 2; }
  else if (minor === 26) { len = buf.readUInt32BE(p); p += 4; }
  else if (minor === 27) { len = Number(buf.readBigUInt64BE(p)); p += 8; }
  else if (minor > 27) throw new Error('cbor_indefinite');
  if (major === 0) return [len, p];
  if (major === 1) return [-1 - len, p];
  if (major === 2) return [buf.subarray(p, p + len), p + len];
  if (major === 3) return [buf.subarray(p, p + len).toString('utf8'), p + len];
  if (major === 4) { const out = []; for (let i = 0; i < len; i++) { const [v, q] = cbor(buf, p); out.push(v); p = q; } return [out, p]; }
  if (major === 5) { const out = new Map(); for (let i = 0; i < len; i++) { const [k, q1] = cbor(buf, p); const [v, q2] = cbor(buf, q1); out.set(k, v); p = q2; } return [out, p]; }
  if (major === 6) return cbor(buf, p);
  if (major === 7) return [len, p];
  throw new Error('cbor_type');
}

function parseAuthData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw new HttpError(400, 'passkey_invalid', 'That passkey response was not readable.');
  const rpIdHash = buf.subarray(0, 32);
  const flags = buf.readUInt8(32);
  const counter = buf.readUInt32BE(33);
  let credId = null;
  let cose = null;
  let next = 37;
  if (flags & 0x40) {
    if (buf.length < 55) throw new HttpError(400, 'passkey_invalid', 'That passkey response was short.');
    const idLen = buf.readUInt16BE(53);
    if (55 + idLen > buf.length) throw new HttpError(400, 'passkey_invalid', 'That passkey response was short.');
    credId = buf.subarray(55, 55 + idLen);
    let key; let end;
    try { [key, end] = cbor(buf, 55 + idLen); }
    catch { throw new HttpError(400, 'passkey_invalid', 'That passkey key was not readable.'); }
    cose = key;
    next = end;
  }
  return { rpIdHash, flags, counter, credId, cose, next };
}

function requireVerified(flags) {
  const bits = Number(flags);
  if (!Number.isInteger(bits) || bits < 0 || (bits & 0x01) === 0) {
    throw new HttpError(400, 'passkey_user_presence', 'Confirm it is you to continue.');
  }
  if ((bits & 0x04) === 0) {
    throw new HttpError(400, 'passkey_user_verified', 'Verify it is you to continue.');
  }
}

function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw new HttpError(400, 'passkey_invalid', 'That passkey key was not readable.');
  const kty = cose.get(1);
  const crv = cose.get(-1);
  const x = cose.get(-2);
  const y = cose.get(-3);
  if (kty !== 2 || crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y)) throw new HttpError(400, 'passkey_unsupported', 'Only P-256 passkeys are supported today.');
  return { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) };
}

function clientData(ctx, raw, type, expected) {
  let j;
  try { j = JSON.parse(unb64u(raw).toString('utf8')); } catch { throw new HttpError(400, 'passkey_invalid', 'That passkey client data was not readable.'); }
  if (j.type !== type) throw new HttpError(400, 'passkey_invalid', 'That passkey response was the wrong type.');
  if (j.challenge !== expected) throw new HttpError(400, 'passkey_challenge', 'That passkey challenge did not match. Please try again.');
  if (rp(ctx).origin !== j.origin) throw new HttpError(400, 'passkey_origin', 'That passkey came from another site.');
  return j;
}

function beginRegistration(ctx, user) {
  const r = rp(ctx);
  const challenge = b64u(crypto.randomBytes(32));
  const id = remember(ctx, 'reg', user.id, challenge);
  const existing = ctx.db.prepare('SELECT credential_id, transports FROM passkeys WHERE user_id = ?').all(user.id);
  const label = String(user.display_name || user.email_hint || ('DOVI user ' + user.id)).slice(0, 60);
  return {
    id,
    options: {
      challenge,
      rp: { id: r.id, name: RP_NAME },
      user: { id: b64u(Buffer.from('dovi:' + user.id)), name: label, displayName: label },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      timeout: 120000,
      attestation: 'none',
      // Discoverable (resident) credentials are what make "sign in with a passkey" work with no
      // username to look up: the login prompt sends an empty allow list, so a non-resident key is
      // invisible there even though it was saved. Required, not preferred.
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      excludeCredentials: existing.map((e) => ({ type: 'public-key', id: e.credential_id, transports: e.transports ? String(e.transports).split(',') : undefined }))
    }
  };
}

function finishRegistration(ctx, user, body) {
  const row = take(ctx, body && body.id, 'reg');
  if (row.userId !== Number(user.id)) throw new HttpError(401, 'sign_in_required', 'Sign in first.');
  const cd = clientData(ctx, body.clientDataJSON, 'webauthn.create', row.challenge);
  const att = unb64u(body.attestationObject);
  let obj;
  try { obj = cbor(att)[0]; } catch { throw new HttpError(400, 'passkey_invalid', 'That passkey attestation was not readable.'); }
  if (!(obj instanceof Map)) throw new HttpError(400, 'passkey_invalid', 'That passkey attestation was empty.');
  const authDataRaw = obj.get('authData');
  const auth = parseAuthData(authDataRaw);
  requireVerified(auth.flags);
  if (!auth.credId || !auth.cose) throw new HttpError(400, 'passkey_invalid', 'That passkey carried no credential.');
  if (!auth.rpIdHash.equals(sha256(rp(ctx).id))) throw new HttpError(400, 'passkey_rp', 'That passkey belongs to another site.');
  const credId = b64u(auth.credId);
  const jwk = coseToJwk(auth.cose);
  const transports = Array.isArray(body.transports) ? body.transports.filter((t) => /^[a-z]{3,20}$/.test(String(t))).slice(0, 4).join(',') : null;
  const now = ctx.now ? ctx.now() : Date.now();
  const exists = ctx.db.prepare('SELECT user_id FROM passkeys WHERE credential_id = ?').get(credId);
  if (exists && Number(exists.user_id) !== Number(user.id)) throw new HttpError(409, 'passkey_taken', 'That passkey is already on another DOVI account.');
  ctx.db.prepare('INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, label, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(credential_id) DO UPDATE SET public_key = excluded.public_key, transports = excluded.transports, label = excluded.label')
    .run(credId, user.id, JSON.stringify(jwk), auth.counter || 0, transports, (body.label || '').slice(0, 40) || null, now, null);
  return { ok: true, credentialId: credId, origin: cd.origin };
}

function beginLogin(ctx) {
  const r = rp(ctx);
  const challenge = b64u(crypto.randomBytes(32));
  const id = remember(ctx, 'login', null, challenge);
  return { id, options: { challenge, rpId: r.id, timeout: 120000, userVerification: 'required', allowCredentials: [] } };
}

function beginStepUp(ctx, user) {
  const creds = ctx.db.prepare('SELECT credential_id FROM passkeys WHERE user_id = ?').all(user.id);
  if (!creds.length) throw new HttpError(400, 'no_passkey', 'Add Face ID or a fingerprint in Account first.');
  const r = rp(ctx);
  const challenge = b64u(crypto.randomBytes(32));
  const id = remember(ctx, 'stepup', user.id, challenge);
  return {
    id,
    options: {
      challenge,
      rpId: r.id,
      timeout: 120000,
      userVerification: 'required',
      allowCredentials: creds.map((c) => ({ type: 'public-key', id: c.credential_id })),
    },
  };
}

function finishLogin(ctx, body) {
  const row = take(ctx, body && body.id, 'login');
  const credId = String(body.credentialId || '');
  const pk = ctx.db.prepare('SELECT * FROM passkeys WHERE credential_id = ?').get(credId);
  if (!pk) throw new HttpError(401, 'passkey_unknown', 'That passkey is not on this account. Try your email code.');
  clientData(ctx, body.clientDataJSON, 'webauthn.get', row.challenge);
  const authData = unb64u(body.authenticatorData);
  const auth = parseAuthData(authData);
  requireVerified(auth.flags);
  if (!auth.rpIdHash.equals(sha256(rp(ctx).id))) throw new HttpError(400, 'passkey_rp', 'That passkey belongs to another site.');
  const sig = unb64u(body.signature);
  const signed = Buffer.concat([authData, sha256(unb64u(body.clientDataJSON))]);
  let ok = false;
  try {
    const key = crypto.createPublicKey({ key: JSON.parse(pk.public_key), format: 'jwk' });
    ok = crypto.verify('sha256', signed, key, sig);
  } catch { ok = false; }
  if (!ok) throw new HttpError(401, 'passkey_bad_signature', 'That passkey did not verify. Try again.');
  if (!acceptCounter(pk.counter, auth.counter)) throw new HttpError(401, 'passkey_replay', 'That passkey looks cloned or reused. Remove it and add it again.');
  const user = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(pk.user_id);
  if (!user) throw new HttpError(401, 'passkey_unknown', 'That passkey is no longer linked to an account.');
  if (user.admin_frozen_at) throw new HttpError(423, 'account_on_hold', 'Your account is on hold.');
  const now = ctx.now ? ctx.now() : Date.now();
  ctx.db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?').run(auth.counter || 0, now, credId);
  return { user, identity: user.cdp_sub, credId };
}

function finishStepUp(ctx, user, body) {
  const row = take(ctx, body && body.id, 'stepup');
  if (Number(row.userId) !== Number(user.id)) throw new HttpError(401, 'sign_in_required', 'Sign in first.');
  const credId = String(body.credentialId || '');
  const pk = ctx.db.prepare('SELECT * FROM passkeys WHERE credential_id = ?').get(credId);
  if (!pk || Number(pk.user_id) !== Number(user.id)) throw new HttpError(401, 'passkey_unknown', 'That passkey is not on this account.');
  clientData(ctx, body.clientDataJSON, 'webauthn.get', row.challenge);
  const authData = unb64u(body.authenticatorData);
  const auth = parseAuthData(authData);
  requireVerified(auth.flags);
  if (!auth.rpIdHash.equals(sha256(rp(ctx).id))) throw new HttpError(400, 'passkey_rp', 'That passkey belongs to another site.');
  const sig = unb64u(body.signature);
  const signed = Buffer.concat([authData, sha256(unb64u(body.clientDataJSON))]);
  let ok = false;
  try {
    const key = crypto.createPublicKey({ key: JSON.parse(pk.public_key), format: 'jwk' });
    ok = crypto.verify('sha256', signed, key, sig);
  } catch { ok = false; }
  if (!ok) throw new HttpError(401, 'passkey_bad_signature', 'That passkey did not verify. Try again.');
  if (!acceptCounter(pk.counter, auth.counter)) throw new HttpError(401, 'passkey_replay', 'That passkey looks cloned or reused. Remove it and add it again.');
  const now = ctx.now ? ctx.now() : Date.now();
  ctx.db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?').run(auth.counter || 0, now, credId);
  return { ok: true };
}

function list(ctx, user) {
  return ctx.db.prepare('SELECT credential_id, label, transports, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at').all(user.id).map((p) => ({ id: p.credential_id, label: p.label, transports: p.transports ? String(p.transports).split(',') : [], createdAt: p.created_at, lastUsedAt: p.last_used_at }));
}

function remove(ctx, user, credentialId) {
  const r = ctx.db.prepare('DELETE FROM passkeys WHERE user_id = ? AND credential_id = ?').run(user.id, String(credentialId || ''));
  return { ok: true, removed: Number(r.changes) };
}

module.exports = { beginRegistration, finishRegistration, beginLogin, finishLogin, beginStepUp, finishStepUp, list, remove, acceptCounter };
