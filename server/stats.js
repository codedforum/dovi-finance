'use strict';

function compute(ctx) {
  const db = ctx.db;
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const sent = one("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS s, MIN(funded_at) AS first FROM claims WHERE status IN ('funded', 'claimed', 'returned', 'expired')");
  const claimed = one("SELECT COUNT(*) AS n, COUNT(DISTINCT recipient_label) AS handles, AVG((claimed_at - funded_at) / 1000.0) AS avgsec FROM claims WHERE status = 'claimed' AND claimed_at IS NOT NULL AND funded_at IS NOT NULL");
  const returned = one("SELECT COUNT(*) AS n FROM claims WHERE status = 'returned'");
  const waiting = one("SELECT COUNT(*) AS n FROM claims WHERE status IN ('funded', 'expired')");
  const users = one('SELECT COUNT(*) AS n FROM users');
  const waitlist = one("SELECT COUNT(*) AS n FROM waitlist WHERE source = 'waitlist'");
  const settled = Number(claimed.n) + Number(returned.n);
  return {
    network: ctx.cfg.base.testnet ? 'Base Sepolia' : 'Base', testnet: !!ctx.cfg.base.testnet,
    payments: { sent: Number(sent.n), totalMicro: String(sent.s), claimed: Number(claimed.n), returned: Number(returned.n), waiting: Number(waiting.n) },
    claimRatePct: settled >= 3 ? Math.round((Number(claimed.n) / settled) * 100) : null,
    handlesPaid: Number(claimed.handles),
    avgClaimSeconds: claimed.avgsec == null ? null : Math.round(Number(claimed.avgsec)),
    accounts: Number(users.n), waitlist: Number(waitlist.n),
    since: sent.first ? Number(sent.first) : null, generatedAt: ctx.now ? ctx.now() : Date.now(),
  };
}

function cached(ctx) {
  const t = ctx.now ? ctx.now() : Date.now();
  if (ctx.statsCache && t - ctx.statsCache.at < 60000) return ctx.statsCache.v;
  const v = compute(ctx); ctx.statsCache = { at: t, v }; return v;
}

module.exports = { compute, cached };
