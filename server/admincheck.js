'use strict';
// One place that decides who is an admin: the signed-in identity or 'user:<id>' must be listed in DOVI_ADMINS.
function isAdmin(ctx, user, identity) {
  if (!user || !Array.isArray(ctx.cfg.admins)) return false;
  const a = ctx.cfg.admins;
  return a.includes(String(identity || '').toLowerCase()) || a.includes('user:' + user.id);
}
module.exports = { isAdmin };
