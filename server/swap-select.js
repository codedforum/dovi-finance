'use strict';
/* Choosing between swap venues.

   Two independent on-chain quotes come back (Aerodrome, Uniswap V3). The rule is deliberately
   small and testable: the best USABLE route wins, and if none is usable the best route is still
   returned with its reason, so the screen can say why instead of showing nothing.

   One exception, and it is measured rather than assumed: a Slipstream swap is executed by the
   MetaRouter, and on 2026-12-16 a real sell through it failed on Base. Replaying that call at its
   own block reverts with the router's IG (insufficient gas) error at 300k gas and only succeeds at
   the 523k the operation had, and the operation still failed, because the paymaster's postOp needs
   the remainder. The wallet SDK exposes no gas override, so the only lever here is which venue we
   ask. When Slipstream is the best and another usable route is within a few basis points, take the
   other one: a few bps of price is worth less than a trade that completes. */

/** how much worse than the best route a cheaper-to-execute one may be and still win */
const GAS_TOLERANCE_BPS = 25n;

/** true when `other` is at most GAS_TOLERANCE_BPS worse than `best` */
function withinTolerance(best, other) {
  const b = BigInt(best || 0);
  const o = BigInt(other || 0);
  if (b <= 0n || o <= 0n) return false;
  return ((b - o) * 10000n) / b <= GAS_TOLERANCE_BPS;
}

/** true when a quote can actually be offered to a person */
function usable(q) {
  return !!(q && q.ok !== false && q.usable === true && BigInt(q.amountOut || 0) > 0n);
}

/** the venue whose execution we avoid when the price is close, see the note at the top */
const GAS_HEAVY = 'aero-cl';

const byOutput = (a, b) => (BigInt(a.amountOut) > BigInt(b.amountOut) ? -1 : BigInt(a.amountOut) < BigInt(b.amountOut) ? 1 : 0);

/** Rank quotes: usable first, then by output. Returns null when there is nothing at all. */
function choose(quotes) {
  const list = (quotes || []).filter((q) => q && q.ok !== false && q.amountOut);
  if (!list.length) return null;
  const good = list.filter(usable).sort(byOutput);
  if (good.length) {
    const best = good[0];
    let pick = best;
    if (best.venue === GAS_HEAVY) {
      const alt = good.find((q) => q.venue !== GAS_HEAVY && withinTolerance(best.amountOut, q.amountOut));
      if (alt) pick = alt;
    }
    return Object.assign({}, pick, {
      chosen: true,
      /* true when the best price was given up for a route that can actually execute */
      gasPreference: pick !== best,
      bestVenue: best.venue,
      alternatives: list.filter((q) => q !== pick).map(brief),
    });
  }
  // Nothing usable: show the best fill and let the reason travel with it.
  const worst = list.slice().sort(byOutput)[0];
  return Object.assign({}, worst, { chosen: false, alternatives: list.filter((q) => q !== worst).map(brief) });
}

function brief(q) {
  return { venue: q.venue, amountOut: q.amountOut ? String(q.amountOut) : null, usable: usable(q), reason: q.reason || null, impactPct: q.impactPct == null ? null : q.impactPct };
}

module.exports = { choose, usable, withinTolerance, GAS_TOLERANCE_BPS, GAS_HEAVY };
