'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const txpin = require('../server/txpin');
const passkey = require('../server/auth/passkey');

function world() {
  const ctx = makeCtx();
  const u = user(ctx, 'email:pin@mail.com', [['email', 'pin@mail.com', 'pin@mail.com']]);
  return { ctx, u };
}

const code = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test('no PIN means a spend needs nothing, and a set PIN is single use', () => {
  const { ctx, u } = world();
  assert.equal(txpin.isSpend('POST', '/api/send/prepare'), true);
  assert.equal(txpin.isSpend('POST', '/api/send/confirmed'), false);
  assert.equal(txpin.isSpend('GET', '/api/account/lock'), false);
  assert.equal(txpin.isSpend('POST', '/api/agent/abc/approve'), true);
  txpin.assertSpend(ctx, u, {});
  const first = txpin.setPin(ctx, { userId: u.id, pin: '4821' });
  assert.equal(first.ok, true);
  assert.equal(typeof first.stepUp, 'string');
  assert.equal(ctx.events.filter((e) => e.type === 'system' && e.privateTitle === 'Your transaction PIN is on').length, 1);
  txpin.assertSpend(ctx, u, { stepUp: first.stepUp });
  assert.equal(code(() => txpin.assertSpend(ctx, u, { stepUp: first.stepUp })), 'pin_required');
  assert.equal(code(() => txpin.assertSpend(ctx, u, {})), 'pin_required');
  assert.deepEqual(txpin.status(ctx, u), { set: true, biometric: false, locked: false });
});

test('a weak PIN is refused, a change needs the current one, and five misses lock it', () => {
  const { ctx, u } = world();
  assert.equal(code(() => txpin.setPin(ctx, { userId: u.id, pin: '1234' })), 'pin_weak');
  assert.equal(code(() => txpin.setPin(ctx, { userId: u.id, pin: '1111' })), 'pin_weak');
  txpin.setPin(ctx, { userId: u.id, pin: '4821' });
  assert.equal(code(() => txpin.setPin(ctx, { userId: u.id, pin: '7391' })), 'pin_current');
  const changed = txpin.setPin(ctx, { userId: u.id, pin: '7391', current: '4821' });
  assert.equal(changed.ok, true);
  assert.equal(changed.stepUp, undefined);
  assert.equal(ctx.events.filter((e) => e.privateTitle === 'Your transaction PIN changed').length, 1);
  assert.equal(typeof txpin.checkPin(ctx, { userId: u.id, pin: '7391' }).stepUp, 'string');
  for (let i = 0; i < 4; i++) assert.equal(code(() => txpin.checkPin(ctx, { userId: u.id, pin: '0000' })), 'pin_wrong');
  assert.equal(code(() => txpin.checkPin(ctx, { userId: u.id, pin: '0000' })), 'pin_locked');
  assert.equal(code(() => txpin.checkPin(ctx, { userId: u.id, pin: '7391' })), 'pin_locked');
  assert.equal(ctx.events.filter((e) => e.privateTitle === 'Your transaction PIN is locked').length, 1);
  assert.equal(txpin.status(ctx, u).locked, true);
});

test('a step up without a passkey says so', () => {
  const { ctx, u } = world();
  assert.equal(code(() => passkey.beginStepUp(ctx, u)), 'no_passkey');
});
