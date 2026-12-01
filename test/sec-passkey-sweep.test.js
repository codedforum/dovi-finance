'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeCtx, user, ADDR } = require('./helpers');
const passkey = require('../server/auth/passkey');
const treasury = require('../server/treasury');
const ledger = require('../server/ledger');
const { setAddress } = require('../server/identity');

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

function cborBytes(buf) {
  if (buf.length < 24) return Buffer.concat([Buffer.from([0x40 | buf.length]), buf]);
  if (buf.length < 256) return Buffer.concat([Buffer.from([0x58, buf.length]), buf]);
  const head = Buffer.alloc(3);
  head[0] = 0x59;
  head.writeUInt16BE(buf.length, 1);
  return Buffer.concat([head, buf]);
}

function attestationOf(authData) {
  return Buffer.concat([
    Buffer.from([0xa3, 0x63]), Buffer.from('fmt'),
    Buffer.from([0x64]), Buffer.from('none'),
    Buffer.from([0x67]), Buffer.from('attStmt'),
    Buffer.from([0xa0, 0x68]), Buffer.from('authData'),
    cborBytes(authData),
  ]);
}

function coseKey(x, y) {
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ]);
}

function authData({ flags, counter = 0, credId = null, x = null, y = null }) {
  const buf = Buffer.alloc(37);
  crypto.createHash('sha256').update('dovi.test').digest().copy(buf, 0);
  buf.writeUInt8(flags, 32);
  buf.writeUInt32BE(counter, 33);
  if (!credId) return buf;
  const idLen = Buffer.alloc(2);
  idLen.writeUInt16BE(credId.length, 0);
  return Buffer.concat([buf, Buffer.alloc(16), idLen, credId, coseKey(x, y)]);
}

function clientFields(type, challenge, auth) {
  const json = JSON.stringify({ type, challenge, origin: 'https://dovi.test' });
  return {
    clientDataJSON: Buffer.from(json).toString('base64url'),
    authenticatorData: auth.toString('base64url'),
    json,
    auth,
  };
}

function signGet(privateKey, challenge, flags, counter) {
  const auth = authData({ flags, counter });
  const fields = clientFields('webauthn.get', challenge, auth);
  const signed = Buffer.concat([auth, crypto.createHash('sha256').update(fields.json).digest()]);
  const sig = crypto.sign('sha256', signed, privateKey);
  return { ...fields, signature: sig.toString('base64url') };
}

test('passkeys: challenges are stored, single use, and fail closed', () => {
  const ctx = makeCtx();
  const begin = passkey.beginLogin(ctx);
  assert.equal(begin.options.userVerification, 'required');
  const row = ctx.db.prepare('SELECT type, challenge, user_id, expires_at FROM passkey_challenges WHERE id = ?').get(begin.id);
  assert.equal(row.type, 'login');
  assert.equal(row.user_id, null);
  assert.equal(row.challenge, begin.options.challenge);
  assert.equal(row.expires_at, ctx.now() + 5 * 60 * 1000);

  assert.throws(() => passkey.finishLogin(ctx, { id: begin.id, credentialId: 'missing' }), (e) => e.code === 'passkey_unknown');
  assert.equal(ctx.db.prepare('SELECT id FROM passkey_challenges WHERE id = ?').get(begin.id), undefined);
  assert.throws(() => passkey.finishLogin(ctx, { id: begin.id, credentialId: 'missing' }), (e) => e.code === 'passkey_expired');

  const reg = passkey.beginRegistration(ctx, { id: 7, display_name: 'Ada' });
  assert.equal(reg.options.authenticatorSelection.userVerification, 'required');
  assert.throws(() => passkey.finishLogin(ctx, { id: reg.id, credentialId: 'missing' }), (e) => e.code === 'passkey_expired');
  const kept = ctx.db.prepare('SELECT type FROM passkey_challenges WHERE id = ?').get(reg.id);
  assert.equal(kept.type, 'reg');

  const foreign = 'ab'.repeat(16);
  ctx.db.prepare('INSERT INTO passkey_challenges (id, type, user_id, challenge, expires_at) VALUES (?, ?, NULL, ?, ?)').run(foreign, 'login', 'from-other-process', ctx.now() + 1000);
  assert.throws(() => passkey.finishLogin(ctx, { id: foreign, credentialId: 'nope' }), (e) => e.code === 'passkey_unknown');
  assert.throws(() => passkey.finishLogin(ctx, { id: foreign, credentialId: 'nope' }), (e) => e.code === 'passkey_expired');

  const stale = 'cd'.repeat(16);
  ctx.db.prepare('INSERT INTO passkey_challenges (id, type, user_id, challenge, expires_at) VALUES (?, ?, NULL, ?, ?)').run(stale, 'login', 'old', ctx.now() - 1);
  assert.throws(() => passkey.finishLogin(ctx, { id: stale, credentialId: 'nope' }), (e) => e.code === 'passkey_expired');
  assert.ok(ctx.db.prepare('SELECT id FROM passkey_challenges WHERE id = ?').get(stale));
  assert.throws(() => passkey.finishLogin(ctx, { id: 'not-a-challenge', credentialId: 'x' }), (e) => e.code === 'passkey_expired');

  passkey.beginLogin(ctx);
  assert.equal(ctx.db.prepare('SELECT id FROM passkey_challenges WHERE id = ?').get(stale), undefined);
});

test('passkeys: registration and login require user presence and user verification', () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:8801', [['x', '8801', '@ada']]);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const cred = crypto.randomBytes(16);

  function finishReg(flags) {
    const begin = passkey.beginRegistration(ctx, { id: u.id, display_name: 'Ada' });
    const auth = authData({ flags, credId: cred, x, y });
    const fields = clientFields('webauthn.create', begin.options.challenge, auth);
    return () => passkey.finishRegistration(ctx, { id: u.id }, {
      id: begin.id,
      clientDataJSON: fields.clientDataJSON,
      attestationObject: attestationOf(auth).toString('base64url'),
    });
  }

  assert.throws(finishReg(UP | AT), (e) => e.code === 'passkey_user_verified');
  assert.throws(finishReg(UV | AT), (e) => e.code === 'passkey_user_presence');
  const created = finishReg(UP | UV | AT)();
  assert.equal(created.ok, true);

  const before = ctx.db.prepare('SELECT counter FROM passkeys WHERE credential_id = ?').get(created.credentialId);
  assert.equal(before.counter, 0);

  function finishGet(flags, counter) {
    const begin = passkey.beginLogin(ctx);
    const fields = signGet(privateKey, begin.options.challenge, flags, counter);
    return () => passkey.finishLogin(ctx, { id: begin.id, credentialId: created.credentialId, ...fields });
  }

  assert.throws(finishGet(UP, 1), (e) => e.code === 'passkey_user_verified');
  assert.throws(finishGet(UV, 1), (e) => e.code === 'passkey_user_presence');
  assert.equal(ctx.db.prepare('SELECT counter FROM passkeys WHERE credential_id = ?').get(created.credentialId).counter, 0);

  const logged = finishGet(UP | UV, 1)();
  assert.equal(logged.user.id, u.id);
  assert.equal(ctx.db.prepare('SELECT counter FROM passkeys WHERE credential_id = ?').get(created.credentialId).counter, 1);
});

function sweepWorld() {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia' } });
  ctx.env = { DOVI_NAIRA: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  const sends = [];
  ctx.executor = {
    async address() { return '0x00000000000000000000000000000000000e0ec1'; },
    async sendUsdc(a) {
      sends.push(a);
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { txHash: '0x' + String(sends.length).padStart(64, 'ab') };
    },
  };
  const u = user(ctx, 'x:8802', [['x', '8802', '@till']]);
  setAddress(ctx.db, u.id, 'base', ADDR.alice, ctx.now());
  return { ctx, u, sends };
}

async function armSweep(ctx, u) {
  await treasury.configureAutoSweep(ctx, { userId: u.id, thresholdAmount: '50000', enabled: 1 });
  ledger.bookNairaCollected(ctx, { userId: u.id, ref: 'held', ngnKobo: 5000000 });
}

test('treasury: two overlapping sweeps send USDC once', async () => {
  const { ctx, u, sends } = sweepWorld();
  await armSweep(ctx, u);
  const [a, b] = await Promise.all([
    treasury.executeSweep(ctx, { userId: u.id }),
    treasury.executeSweep(ctx, { userId: u.id }),
  ]);
  const done = [a, b].filter((r) => r.status === 'completed');
  const skipped = [a, b].filter((r) => r.status === 'skipped');
  assert.equal(done.length, 1);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, 'sweep_in_progress');
  assert.equal(sends.length, 1);
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 0);
});

test('treasury: a recent pending sweep blocks another send, a stale one does not', async () => {
  const { ctx, u, sends } = sweepWorld();
  await armSweep(ctx, u);
  const sweep = ctx.db.prepare('SELECT id FROM treasury_sweeps WHERE user_id = ?').get(u.id);
  ctx.db.prepare(`
    INSERT INTO treasury_sweep_history (id, sweep_id, user_id, amount_kobo, usdc_micro, rate_milli, tx_hash, status, created_at)
    VALUES ('swh_fresh', ?, ?, 100, 100, 1500000, NULL, 'pending', ?)
  `).run(sweep.id, u.id, ctx.now() - 60 * 1000);
  const blocked = await treasury.executeSweep(ctx, { userId: u.id });
  assert.equal(blocked.status, 'skipped');
  assert.equal(blocked.reason, 'sweep_in_progress');
  assert.equal(sends.length, 0);
  assert.equal(ledger.balanceOf(ctx, u.id, 'cash_ngn', 'NGN'), 5000000);

  ctx.db.prepare(`UPDATE treasury_sweep_history SET created_at = ? WHERE id = 'swh_fresh'`).run(ctx.now() - 10 * 60 * 1000);
  const again = await treasury.executeSweep(ctx, { userId: u.id });
  assert.equal(again.status, 'completed');
  assert.equal(sends.length, 1);
});
