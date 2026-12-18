'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user } = require('./helpers');
const cards = require('../server/cards');

function fakeNuvion(over = {}) {
  const calls = [];
  const rail = {
    calls,
    async cardFee({ accountId, currency }) { calls.push(['fee', accountId, currency]); return { feeMinor: 50, currency: 'USD' }; },
    async cards() { calls.push(['list']); return over.list || []; },
    async issueCard(args) { calls.push(['issue', args]); return over.issue || { id: 'c1', status: 'active', name: args.name, type: args.type, currency: args.currency }; },
    async card(id) { calls.push(['get', id]); return over.card || { id, number: '4242424242424242', cvv: '123', expMonth: '12', expYear: '28', status: 'active' }; },
    async cardFreeze(id) { calls.push(['freeze', id]); return { id, status: 'blocked' }; },
    async cardUnfreeze(id) { calls.push(['unfreeze', id]); return { id, status: 'active' }; },
    async cardDelete(id) { calls.push(['delete', id]); return { ok: true }; },
    async cardTransactions() { return []; },
  };
  return rail;
}

const who = { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com' };

test('cards: config explains exactly what is missing', () => {
  const ctx = makeCtx();
  assert.equal(cards.config(ctx).reason, 'rail_not_configured');
  const withRail = makeCtx({ ctx: { nuvion: fakeNuvion(), env: {} } });
  assert.equal(cards.config(withRail).reason, 'card_account_missing');
  const ready = makeCtx({ ctx: { nuvion: fakeNuvion(), env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const c = cards.config(ready);
  assert.equal(c.ok, true);
  assert.equal(c.accountId, 'acct_1');
  assert.equal(c.currency, 'USD', 'the rail only issues USD cards');
});

test('cards: the overview says unavailable instead of pretending', async () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:alice');
  const o = await cards.overview(ctx, u.id);
  assert.equal(o.available, false);
  assert.equal(o.reason, 'rail_not_configured');
  assert.deepEqual(o.cards, []);
  assert.equal(o.feeMinor, null);
});

test('cards: creating while the rail is off is a 503 with a plain sentence', async () => {
  const ctx = makeCtx();
  const u = user(ctx, 'x:alice');
  await assert.rejects(cards.create(ctx, u.id, { type: 'virtual', name: 'Ads', cardholder: who }), (e) => {
    assert.equal(e.status, 503);
    assert.match(e.message, /not switched on/i);
    return true;
  });
});

test('cards: input is checked before any money is charged', async () => {
  const rail = fakeNuvion();
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  const bad = (body, code) => assert.rejects(cards.create(ctx, u.id, body), (e) => e.code === code && e.status === 400);
  await bad({ type: 'plastic', name: 'Ads', cardholder: who }, 'bad_type');
  await bad({ type: 'virtual', name: 'A', cardholder: who }, 'name_short');
  await bad({ type: 'virtual', name: 'Ads', cardholder: { ...who, email: 'nope' } }, 'cardholder_email');
  await bad({ type: 'virtual', name: 'Ads', cardholder: { firstName: 'Ada', lastName: '', email: who.email } }, 'cardholder');
  assert.equal(rail.calls.filter((c) => c[0] === 'issue').length, 0, 'nothing reached the rail');
});

test('cards: a created card is owned here and the number is never stored', async () => {
  const rail = fakeNuvion({ issue: { id: 'c9', status: 'active', name: 'Ads and tools', type: 'virtual', currency: 'USD' } });
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  const made = await cards.create(ctx, u.id, { type: 'virtual', name: '  Ads   and tools ', cardholder: who });
  assert.equal(made.id, 'c9');
  assert.equal(made.name, 'Ads and tools', 'whitespace is normalised');
  assert.equal(made.number, undefined, 'no card number in the list view');
  const row = ctx.db.prepare('SELECT * FROM cards WHERE id = ?').get('c9');
  assert.equal(row.user_id, u.id);
  assert.equal(row.currency, 'USD');
  const issued = rail.calls.find((c) => c[0] === 'issue')[1];
  assert.equal(issued.accountId, 'acct_1');
  assert.equal(issued.currency, 'USD');
  assert.deepEqual(issued.cardholder, { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com', phone: null });
});

test('cards: a double tap returns the card it just made instead of buying a second one', async () => {
  const rail = fakeNuvion();
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  const a = await cards.create(ctx, u.id, { type: 'virtual', name: 'Ads', cardholder: who });
  const b = await cards.create(ctx, u.id, { type: 'virtual', name: 'Ads', cardholder: who });
  assert.equal(a.id, b.id);
  assert.equal(rail.calls.filter((c) => c[0] === 'issue').length, 1, 'only one card and one fee');
});

test('cards: the card limit holds', async () => {
  const rail = fakeNuvion();
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  for (let i = 0; i < cards.MAX_CARDS; i++) {
    ctx.db.prepare('INSERT INTO cards (id, user_id, name, type, status, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('c' + i, u.id, 'Card ' + i, 'virtual', 'active', 'USD', 1, 1);
  }
  await assert.rejects(cards.create(ctx, u.id, { type: 'virtual', name: 'One more', cardholder: who }), (e) => e.code === 'too_many' && e.status === 400);
});

test('cards: only the owner can reveal a card, and reveal returns the live details', async () => {
  const rail = fakeNuvion();
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const alice = user(ctx, 'x:alice');
  const bob = user(ctx, 'x:bob');
  await cards.create(ctx, alice.id, { type: 'virtual', name: 'Ads', cardholder: who });
  await assert.rejects(cards.reveal(ctx, bob.id, 'c1'), (e) => e.code === 'not_found' && e.status === 404);
  const d = await cards.reveal(ctx, alice.id, 'c1');
  assert.equal(d.number, '4242424242424242');
  assert.equal(d.cvv, '123');
  assert.equal(rail.calls.filter((c) => c[0] === 'get').length, 1, 'bob never reached the rail');
});

test('cards: freeze, unfreeze and delete move the local status too', async () => {
  const rail = fakeNuvion();
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  await cards.create(ctx, u.id, { type: 'virtual', name: 'Ads', cardholder: who });
  assert.equal((await cards.freeze(ctx, u.id, 'c1')).status, 'blocked');
  assert.equal((await cards.unfreeze(ctx, u.id, 'c1')).status, 'active');
  await cards.remove(ctx, u.id, 'c1');
  assert.equal(ctx.db.prepare('SELECT status FROM cards WHERE id = ?').get('c1').status, 'deleted');
  assert.equal((await cards.overview(ctx, u.id)).cards.length, 0);
});

test('cards: the overview reads the fee and refreshes status from the rail', async () => {
  const rail = fakeNuvion({ list: [{ id: 'c1', status: 'blocked' }] });
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  await cards.create(ctx, u.id, { type: 'virtual', name: 'Ads', cardholder: who });
  const o = await cards.overview(ctx, u.id);
  assert.equal(o.available, true);
  assert.equal(o.feeMinor, 50);
  assert.equal(o.feeLabel, '$0.50');
  assert.equal(o.cards[0].status, 'blocked', 'the rail wins on status');
});

test('cards: a rail failure while reading the fee does not break the screen', async () => {
  const rail = fakeNuvion();
  rail.cardFee = async () => { throw Object.assign(new Error('down'), { code: 'server' }); };
  rail.cards = async () => { throw Object.assign(new Error('down'), { code: 'server' }); };
  const ctx = makeCtx({ ctx: { nuvion: rail, env: { NUVION_ACCOUNT_ID: 'acct_1' } } });
  const u = user(ctx, 'x:alice');
  await cards.create(ctx, u.id, { type: 'virtual', name: 'Ads', cardholder: who });
  const o = await cards.overview(ctx, u.id);
  assert.equal(o.available, true);
  assert.equal(o.feeMinor, null);
  assert.equal(o.cards.length, 1);
});
