'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx } = require('./helpers');
const { userFromSession } = require('../server/auth/login');
const { resolveRecipient, lookupXHandle } = require('../server/auth/resolve');

test('resolveRecipient: uses verified local X identity before spending any twitterapi.io credits', async () => {
  const ctx = makeCtx({ ctx: { env: { DOVI_ENV: 'test', TWITTERAPI_IO_KEY: 'test-key' } } });
  ctx.lookupDelayMs = 0;
  let paidCalls = 0;
  ctx.fetch = async (url) => {
    if (String(url).includes('twitterapi.io')) { paidCalls++; return { ok: true, status: 200, json: async () => ({}) }; }
    return { status: 404, ok: false, json: async () => ({}) };
  };
  const u = userFromSession(ctx, 'x:123456789');
  ctx.db.prepare("UPDATE identities SET label = '@miketherizzler' WHERE kind = 'x' AND provider_id = '123456789'").run();

  const hit = await resolveRecipient(ctx, '@miketherizzler');
  assert.equal(hit.kind, 'x');
  assert.equal(hit.providerId, '123456789');
  assert.equal(hit.label, '@miketherizzler');
  assert.equal(hit.existingUserId, u.id);
  assert.equal(paidCalls, 0, 'must spend 0 twitterapi.io credits for existing DOVI users');
});

test('resolveRecipient: falls back to twitterapi.io once, caches result, and respects hourly cap', async () => {
  const ctx = makeCtx({ ctx: { env: { DOVI_ENV: 'test', TWITTERAPI_IO_KEY: 'test-key', DOVI_TWITTERAPI_LOOKUP: '1', DOVI_TWITTERAPI_LOOKUP_HOURLY_CAP: '1' } } });
  ctx.lookupDelayMs = 0;
  let paidCalls = 0;
  ctx.fetch = async (url, init) => {
    if (String(url).includes('twitterapi.io')) {
      paidCalls++;
      assert.equal(init.headers['X-API-Key'], 'test-key');
      return { ok: true, status: 200, json: async () => ({ data: { id: '555666777', userName: 'newfriend', name: 'New Friend' } }) };
    }
    return { status: 404, ok: false, json: async () => ({}) };
  };

  // Public preview never spends credits
  await assert.rejects(() => lookupXHandle(ctx, 'newfriend'), /could not find/i);
  assert.equal(paidCalls, 0);

  // Authenticated recipient resolution uses twitterapi.io once and caches it
  const a = await resolveRecipient(ctx, '@newfriend');
  assert.equal(a.providerId, '555666777');
  assert.equal(a.label, '@newfriend');
  assert.equal(paidCalls, 1);

  const b = await resolveRecipient(ctx, '@newfriend');
  assert.equal(b.providerId, '555666777');
  assert.equal(paidCalls, 1, 'cached lookup spends 0 extra credits');

  // Hourly cap of 1 prevents a second paid lookup in the same hour
  await assert.rejects(() => resolveRecipient(ctx, '@another_user'), (e) => e.code === 'x_lookup_failed');
  assert.equal(paidCalls, 1, 'hourly cap blocked extra paid lookup');
});

test('a paid check that could not run says try again instead of not found', async () => {
  const ctx = makeCtx({ ctx: { env: { DOVI_ENV: 'test', TWITTERAPI_IO_KEY: 'test-key', DOVI_TWITTERAPI_LOOKUP: '1' } } });
  ctx.lookupDelayMs = 0;
  ctx.fetch = async (url) => (String(url).includes('twitterapi.io') ? { ok: false, status: 503, json: async () => ({}) } : { status: 404, ok: false, json: async () => ({}) });
  await assert.rejects(resolveRecipient(ctx, '@late_friend'), (e) => e.code === 'x_lookup_failed');
});

test('a paid 404 is a definitive miss', async () => {
  const ctx = makeCtx({ ctx: { env: { DOVI_ENV: 'test', TWITTERAPI_IO_KEY: 'test-key', DOVI_TWITTERAPI_LOOKUP: '1' } } });
  ctx.lookupDelayMs = 0;
  ctx.fetch = async (url) => (String(url).includes('twitterapi.io') ? { ok: false, status: 404, json: async () => ({}) } : { status: 404, ok: false, json: async () => ({}) });
  await assert.rejects(resolveRecipient(ctx, '@ghost'), (e) => e.code === 'x_not_found');
});

test('a 200 with no user is not a miss unless the body says so', async () => {
  const ctx = makeCtx({ ctx: { env: { DOVI_ENV: 'test', TWITTERAPI_IO_KEY: 'test-key', DOVI_TWITTERAPI_LOOKUP: '1' } } });
  ctx.lookupDelayMs = 0;
  let body = {};
  ctx.fetch = async (url) => (String(url).includes('twitterapi.io') ? { ok: true, status: 200, json: async () => body } : { status: 404, ok: false, json: async () => ({}) });
  await assert.rejects(resolveRecipient(ctx, '@maybe'), (e) => e.code === 'x_lookup_failed');
  body = { status: 'error', message: 'User not found' };
  await assert.rejects(resolveRecipient(ctx, '@maybe2'), (e) => e.code === 'x_not_found');
});

test('a paid lookup runs without an opt in flag when a key is set, and a explicit 0 turns it off', async () => {
  const ctx = makeCtx({ ctx: { env: { DOVI_ENV: 'test', TWITTERAPI_IO_KEY: 'test-key' } } });
  ctx.lookupDelayMs = 0;
  let paidCalls = 0;
  ctx.fetch = async (url) => {
    if (String(url).includes('twitterapi.io')) { paidCalls++; return { ok: true, status: 200, json: async () => ({ data: { id: '42', userName: 'hinted' } }) }; }
    return { status: 404, ok: false, json: async () => ({}) };
  };
  assert.equal((await resolveRecipient(ctx, '@hinted')).providerId, '42');
  assert.equal(paidCalls, 1);
  ctx.env.DOVI_TWITTERAPI_LOOKUP = '0';
  ctx.profileCache = new Map();
  await assert.rejects(resolveRecipient(ctx, '@other'), (e) => e.code === 'x_not_found');
  assert.equal(paidCalls, 1, 'an explicit 0 must not spend credits');
});

test('a handle named in the tweet resolves from the mention itself, with no lookup', async () => {
  const ctx = makeCtx();
  let calls = 0;
  ctx.fetch = async () => { calls++; return { status: 404, ok: false, json: async () => ({}) }; };
  const x = await resolveRecipient(ctx, '@SmartCodedBot', { hint: { username: 'SmartCodedBot', providerId: '2014585879218552832' } });
  assert.equal(x.providerId, '2014585879218552832');
  assert.equal(x.label, '@SmartCodedBot');
  assert.equal(calls, 0, 'no network lookup when the tweet already named the account');
});
