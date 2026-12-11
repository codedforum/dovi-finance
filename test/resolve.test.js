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
  await assert.rejects(() => resolveRecipient(ctx, '@another_user'), /could not find/i);
  assert.equal(paidCalls, 1, 'hourly cap blocked extra paid lookup');
});
