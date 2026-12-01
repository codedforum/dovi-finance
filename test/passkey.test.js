'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const passkey = require('../server/auth/passkey');

function ctx() {
  const rows = [];
  return {
    cfg: { publicUrl: 'https://dovi.finance' },
    now: () => 1700000000000,
    db: {
      prepare(sql) {
        return {
          all: () => rows.slice(),
          get: () => undefined,
          run: () => ({ changes: 1 })
        };
      }
    },
    rows
  };
}

test('passkey login begin returns a challenge for the configured site', () => {
  const c = ctx();
  const r = passkey.beginLogin(c);
  assert.match(r.id, /^[0-9a-f]{32}$/);
  assert.equal(r.options.rpId, 'dovi.finance');
  assert.ok(r.options.challenge.length >= 40);
  assert.deepEqual(r.options.allowCredentials, []);
});

test('passkey registration options bind the user and ask for ES256 only', () => {
  const c = ctx();
  const r = passkey.beginRegistration(c, { id: 7, display_name: 'Ada' });
  assert.equal(r.options.rp.id, 'dovi.finance');
  assert.equal(r.options.rp.name, 'DOVI');
  assert.deepEqual(r.options.pubKeyCredParams, [{ type: 'public-key', alg: -7 }]);
  assert.equal(Buffer.from(r.options.user.id, 'base64url').toString(), 'dovi:7');
  assert.equal(r.options.user.name, 'Ada');
});

test('an unknown challenge is rejected', () => {
  const c = ctx();
  assert.throws(() => passkey.finishLogin(c, { id: 'nope', credentialId: 'x' }), (e) => e.code === 'passkey_expired');
});

test('an unknown credential is rejected after a valid challenge', () => {
  const c = ctx();
  const begin = passkey.beginLogin(c);
  assert.throws(() => passkey.finishLogin(c, { id: begin.id, credentialId: 'unknown' }), (e) => e.code === 'passkey_unknown');
});

test('a challenge cannot be reused', () => {
  const c = ctx();
  const begin = passkey.beginLogin(c);
  assert.throws(() => passkey.finishLogin(c, { id: begin.id, credentialId: 'unknown' }), (e) => e.code === 'passkey_unknown');
  assert.throws(() => passkey.finishLogin(c, { id: begin.id, credentialId: 'unknown' }), (e) => e.code === 'passkey_expired');
});

test('registration finish requires the same user that started it', () => {
  const c = ctx();
  const begin = passkey.beginRegistration(c, { id: 1, display_name: 'A' });
  assert.throws(() => passkey.finishRegistration(c, { id: 2 }, { id: begin.id }), (e) => e.code === 'sign_in_required');
});

test('list returns the stored credentials for a user', () => {
  const c = ctx();
  c.db.prepare = () => ({ all: () => [{ credential_id: 'abc', label: 'Laptop', transports: 'internal', created_at: 1, last_used_at: null }], get: () => undefined, run: () => ({ changes: 1 }) });
  const r = passkey.list(c, { id: 1 });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].transports, ['internal']);
  assert.equal(r[0].id, 'abc');
});

test('passkey counters: a rising or both-zero counter is accepted, a reuse is not', () => {
  assert.equal(passkey.acceptCounter(0, 0), true);
  assert.equal(passkey.acceptCounter(0, 1), true);
  assert.equal(passkey.acceptCounter(4, 5), true);
  assert.equal(passkey.acceptCounter(5, 5), false);
  assert.equal(passkey.acceptCounter(5, 4), false);
  assert.equal(passkey.acceptCounter(2, 0), false);
});
