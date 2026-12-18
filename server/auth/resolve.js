'use strict';
const { normalizeHandle, IdError } = require('../ids');
const { findUserByIdentity } = require('../identity');

const PROFILE_TTL_MS = 30 * 60 * 1000;
const NEGATIVE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_SIZE = 2000;
const DEFAULT_PAID_HOURLY_CAP = 60;

function safeAvatar(url) {
  const u = String(url || '');
  return /^https:\/\/pbs\.twimg\.com\/[A-Za-z0-9_\/.\-]+$/.test(u) ? u.replace('_normal.', '_400x400.') : '';
}
function profileOf(u) {
  const followers = Number(u.followers ?? u.followersCount);
  return {
    name: String(u.name || '').slice(0, 60),
    avatarUrl: safeAvatar(u.avatar_url || u.profilePicture),
    followers: Number.isFinite(followers) && followers >= 0 ? followers : null,
    verified: !!(u.isBlueVerified || u.isVerified || (u.verification && u.verification.verified)),
    bio: String(u.description || '').replace(/\s+/g, ' ').slice(0, 140),
  };
}

function setBounded(cache, key, entry) {
  if (cache.size >= MAX_CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, entry);
}

function consumePaidBudget(ctx, now) {
  const env = ctx.env || {};
  const cap = Number(env.DOVI_TWITTERAPI_LOOKUP_HOURLY_CAP);
  const limit = Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_PAID_HOURLY_CAP;
  if (limit === 0) return false;
  const bucket = Math.floor(now / 3600000);
  const st = ctx.paidXLookupBudget || (ctx.paidXLookupBudget = { bucket, used: 0 });
  if (st.bucket !== bucket) { st.bucket = bucket; st.used = 0; }
  if (st.used >= limit) return false;
  st.used++;
  return true;
}

async function lookupViaTwitterApiIo(ctx, handle, now) {
  const env = ctx.env || {};
  if (env.DOVI_TWITTERAPI_LOOKUP === '0') return null;
  const key = env.TWITTERAPI_IO_KEY || (ctx.env ? '' : process.env.TWITTERAPI_IO_KEY);
  if (!key) return null;
  if (!consumePaidBudget(ctx, now)) return { unavailable: true };
  const f = ctx.fetch || fetch;
  let r;
  try {
    r = await f('https://api.twitterapi.io/twitter/user/info?userName=' + encodeURIComponent(handle), {
      headers: { 'X-API-Key': key, 'user-agent': 'dovi/1.0' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
    });
  } catch { return { unavailable: true }; }
  if (r && r.status === 404) return { notFound: true };
  if (!r || (r.status && r.status >= 400)) return { unavailable: true };
  let j;
  try { j = await r.json(); } catch { return { unavailable: true }; }
  const u = j && (j.data || j.user || j);
  if (!u || !/^\d+$/.test(String(u.id || ''))) {
    /* a 200 with no user is a miss, but only believe it when the body actually says so */
    return /not.?found|no such user|does not exist/i.test(JSON.stringify(j).slice(0, 400)) ? { notFound: true } : { unavailable: true };
  }
  if (u.isProtected || u.protected) throw new IdError('x_protected', '@' + handle + ' has a protected account. Send to their email instead.');
  return {
    providerId: String(u.id),
    label: '@' + String(u.userName || u.screen_name || handle).replace(/^@/, ''),
    profile: profileOf(u),
  };
}

async function lookupXHandle(ctx, handle, { allowPaid = false } = {}) {
  const f = ctx.fetch || fetch;
  const cache = ctx.profileCache || (ctx.profileCache = new Map());
  const key = handle.toLowerCase();
  const now = ctx.now ? ctx.now() : Date.now();
  const hit = cache.get(key);
  if (hit) {
    if (hit.notFound && now - hit.at < NEGATIVE_TTL_MS && (!allowPaid || hit.paidChecked)) {
      throw new IdError('x_not_found', 'We could not find an X account called @' + handle + '.');
    }
    if (!hit.notFound && now - hit.at < PROFILE_TTL_MS) return hit.value;
  }
  let r;
  for (let i = 0; i < 2; i++) {
    try {
      r = await f('https://api.fxtwitter.com/' + encodeURIComponent(handle), {
        redirect: 'manual',
        headers: { 'user-agent': 'dovi/1.0' },
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
      });
    } catch {
      r = null;
      break;
    }
    if (r.status === 200) break;
    if (r.status !== 404 || i === 1) break;
    await new Promise((res) => setTimeout(res, ctx.lookupDelayMs == null ? 250 : ctx.lookupDelayMs));
  }
  if (r && r.status === 200) {
    const j = await r.json();
    const u = j && j.user;
    if (u && /^\d+$/.test(String(u.id))) {
      if (u.protected) throw new IdError('x_protected', '@' + handle + ' has a protected account. Send to their email instead.');
      const value = { providerId: String(u.id), label: '@' + u.screen_name, profile: profileOf(u) };
      setBounded(cache, key, { at: now, value });
      return value;
    }
  }
  if (allowPaid) {
    const paid = await lookupViaTwitterApiIo(ctx, handle, now);
    if (paid && paid.notFound) {
      setBounded(cache, key, { at: now, notFound: true, paidChecked: true });
      throw new IdError('x_not_found', 'We could not find an X account called @' + handle + '.');
    }
    if (paid && paid.unavailable) throw new IdError('x_lookup_failed', 'Could not look up that X account right now. Try again in a moment.');
    if (paid) {
      setBounded(cache, key, { at: now, value: paid });
      return paid;
    }
  }
  if (!r || r.status === 429 || r.status >= 500) {
    throw new IdError('x_lookup_failed', 'Could not look up that X account right now. Try again in a moment.');
  }
  setBounded(cache, key, { at: now, notFound: true, paidChecked: false });
  throw new IdError('x_not_found', 'We could not find an X account called @' + handle + '.');
}

function localXIdentity(db, handle) {
  if (!db) return null;
  const clean = String(handle || '').replace(/^@/, '');
  const want = '@' + clean;
  const row = db.prepare("SELECT user_id, provider_id, label FROM identities WHERE kind = 'x' AND lower(label) = lower(?) LIMIT 1").get(want);
  if (!row || !/^\d+$/.test(String(row.provider_id))) return null;
  let name = '';
  let avatarUrl = '';
  try {
    const wl = db.prepare('SELECT name, avatar_url FROM waitlist WHERE x_id = ?').get(String(row.provider_id));
    if (wl) { name = String(wl.name || '').slice(0, 60); avatarUrl = safeAvatar(wl.avatar_url); }
  } catch { /* waitlist optional */ }
  if (!avatarUrl && /^[A-Za-z0-9_]{1,15}$/.test(clean)) avatarUrl = 'https://unavatar.io/x/' + encodeURIComponent(clean) + '?fallback=false';
  const profile = (name || avatarUrl) ? { name, avatarUrl, followers: null, verified: false, bio: '' } : null;
  return { kind: 'x', providerId: String(row.provider_id), label: row.label || want, profile, existingUserId: row.user_id };
}

async function resolveRecipient(ctx, text, { hint = null } = {}) {
  const h = normalizeHandle(text);
  if (h.kind === 'x' && hint && /^\d+$/.test(String(hint.providerId || '')) && String(hint.username || '').toLowerCase() === h.handle.toLowerCase()) {
    const existing = findUserByIdentity(ctx.db, 'x', String(hint.providerId));
    return { kind: 'x', providerId: String(hint.providerId), label: '@' + h.handle, profile: null, existingUserId: existing ? existing.id : null };
  }
  if (h.kind === 'email') {
    const existing = findUserByIdentity(ctx.db, 'email', h.handle);
    return { kind: 'email', providerId: h.handle, label: h.handle, existingUserId: existing ? existing.id : null };
  }
  // 1. Try free fxtwitter first (0 credits)
  try {
    const x = await lookupXHandle(ctx, h.handle, { allowPaid: false });
    const existing = findUserByIdentity(ctx.db, 'x', x.providerId);
    return { kind: 'x', providerId: x.providerId, label: x.label, profile: x.profile || null, existingUserId: existing ? existing.id : null };
  } catch (e) {
    // 2. Check our own verified DOVI identities table next (0 credits)
    const local = localXIdentity(ctx.db, h.handle);
    if (local) return local;
    // 3. Only if both free paths missed, call credit-capped twitterapi.io directly (no duplicate fxtwitter calls)
    const now = ctx.now ? ctx.now() : Date.now();
    const cache = ctx.profileCache || (ctx.profileCache = new Map());
    const key = h.handle.toLowerCase();
    const paid = await lookupViaTwitterApiIo(ctx, h.handle, now);
    if (paid && paid.notFound) {
      setBounded(cache, key, { at: now, notFound: true, paidChecked: true });
      throw new IdError('x_not_found', 'We could not find an X account called @' + h.handle + '.');
    }
    if (paid && paid.unavailable) throw new IdError('x_lookup_failed', 'I could not check that X account just now. Try again in a minute.');
    if (paid) {
      setBounded(cache, key, { at: now, value: paid });
      const existing = findUserByIdentity(ctx.db, 'x', paid.providerId);
      return { kind: 'x', providerId: paid.providerId, label: paid.label, profile: paid.profile || null, existingUserId: existing ? existing.id : null };
    }
    throw e;
  }
}

module.exports = { resolveRecipient, lookupXHandle, localXIdentity };
