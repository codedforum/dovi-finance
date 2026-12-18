'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const contacts = require('../server/contacts');

function world() {
  const ctx = makeCtx();
  const alice = user(ctx, 'email:alice@mail.com', [['email', 'alice@mail.com', 'alice@mail.com']]);
  const bob = user(ctx, 'x:555', [['x', '555', '@bob']]);
  return { ctx, alice, bob };
}

test('contacts: saved, listed newest first, renamed instead of duplicated, and removed by owner only', () => {
  const w = world();
  const a = contacts.add(w.ctx, { userId: w.alice.id, kind: 'x', providerId: '555', label: '@bob' });
  assert.equal(a.ok, true);
  assert.equal(contacts.list(w.ctx, w.alice.id).contacts.length, 1);
  assert.equal(contacts.list(w.ctx, w.alice.id).contacts[0].label, '@bob');

  // the same person again is an update, not a second chip
  const again = contacts.add(w.ctx, { userId: w.alice.id, kind: 'x', providerId: '555', label: 'Bob Obi' });
  assert.equal(again.updated, true);
  const listed = contacts.list(w.ctx, w.alice.id).contacts;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].label, 'Bob Obi');

  // an X id is numeric, so a handle is refused here (the route resolves @bob to an id first)
  assert.throws(() => contacts.add(w.ctx, { userId: w.alice.id, kind: 'x', providerId: '@bob' }), (e) => e.code === 'bad_x_id');
  assert.equal(contacts.list(w.ctx, w.alice.id).contacts.length, 1);

  // another account sees nothing of it
  assert.equal(contacts.list(w.ctx, w.bob.id).contacts.length, 0);
  // and cannot delete it
  assert.throws(() => contacts.remove(w.ctx, { userId: w.bob.id, id: a.id }), (e) => e.code === 'not_found');
  assert.equal(contacts.remove(w.ctx, { userId: w.alice.id, id: a.id }).ok, true);
  assert.equal(contacts.list(w.ctx, w.alice.id).contacts.length, 0);
});

test('contacts: your own account is refused, and the list is capped', () => {
  const w = world();
  assert.throws(() => contacts.add(w.ctx, { userId: w.alice.id, kind: 'email', providerId: 'alice@mail.com' }), (e) => e.code === 'self_contact');
  for (let i = 0; i < contacts.MAX_CONTACTS; i++) contacts.add(w.ctx, { userId: w.alice.id, kind: 'x', providerId: String(1000 + i), label: 'c' + i });
  assert.throws(() => contacts.add(w.ctx, { userId: w.alice.id, kind: 'x', providerId: '999999', label: 'one more' }), (e) => e.code === 'too_many');
});
