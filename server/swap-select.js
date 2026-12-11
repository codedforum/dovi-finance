'use strict';
/* Choosing between swap venues.

   Two independent on-chain quotes come back (Aerodrome, Uniswap V3). The rule is deliberately
   small and testable: the best USABLE route wins, and if none is usable the best route is still
   returned with its reason, so the screen can say why instead of showing nothing. */

/** true when a quote can actually be offered to a person */
function usable(q) {
  return !!(q && q.ok !== false && q.usable === true && BigInt(q.amountOut || 0) > 0n);
}

/** Rank quotes: usable first, then by output. Returns null when there is nothing at all. */
function choose(quotes) {
  const list = (quotes || []).filter((q) => q && q.ok !== false && q.amountOut);
  if (!list.length) return null;
  const good = list.filter(usable).sort((a, b) => (BigInt(a.amountOut) > BigInt(b.amountOut) ? -1 : BigInt(a.amountOut) < BigInt(b.amountOut) ? 1 : 0));
  if (good.length) return Object.assign({}, good[0], { chosen: true, alternatives: list.filter((q) => q !== good[0]).map(brief) });
  // Nothing usable: show the best fill and let the reason travel with it.
  const best = list.slice().sort((a, b) => (BigInt(a.amountOut) > BigInt(b.amountOut) ? -1 : BigInt(a.amountOut) < BigInt(b.amountOut) ? 1 : 0))[0];
  return Object.assign({}, best, { chosen: false, alternatives: list.filter((q) => q !== best).map(brief) });
}

function brief(q) {
  return { venue: q.venue, amountOut: q.amountOut ? String(q.amountOut) : null, usable: usable(q), reason: q.reason || null, impactPct: q.impactPct == null ? null : q.impactPct };
}

module.exports = { choose, usable };
