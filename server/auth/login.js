'use strict';
const { normalizeProviderId } = require('../ids');
const { findUserByIdentity, linkIdentity, upsertUser, userFromSessionIdentity } = require('../identity');
const { audit } = require('../audit');

function loginWithIdentity(ctx, { kind, providerId, label = null, linkToUserId = null }) {
  const pid = normalizeProviderId(kind, providerId);
  const now = ctx.now ? ctx.now() : Date.now();
  const existing = findUserByIdentity(ctx.db, kind, pid);
  if (linkToUserId != null) {
    const linked = linkIdentity(ctx.db, { userId: linkToUserId, kind, providerId: pid, label, now });
    audit(ctx.db, { actor: 'user:' + linkToUserId, action: 'identity.link', subject: kind + ':' + pid });
    const u = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(linkToUserId);
    return { user: u, identity: u.cdp_sub, linked: true, label: linked.label };
  }
  if (existing) {
    if (label) linkIdentity(ctx.db, { userId: existing.id, kind, providerId: pid, label, now });
    return { user: existing, identity: existing.cdp_sub, linked: false };
  }
  const user = userFromSessionIdentity(ctx.db, kind + ':' + pid, { label, now });
  audit(ctx.db, { actor: 'user:' + user.id, action: 'user.create', subject: kind + ':' + pid });
  return { user, identity: user.cdp_sub, linked: false };
}

function userFromSession(ctx, identity) {
  if (!identity) return null;
  const row = ctx.db.prepare('SELECT * FROM users WHERE cdp_sub = ?').get(identity);
  if (row) return row;
  return userFromSessionIdentity(ctx.db, identity, { now: ctx.now ? ctx.now() : Date.now() });
}

module.exports = { loginWithIdentity, userFromSession };
