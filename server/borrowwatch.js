'use strict';
/* Health watch for stock loans.

   A position is watched from the moment its receipt is recorded, because the app cannot
   warn about a borrow it does not know about. Every run reads each watched address once:
   positions, market totals and oracle prices, three multicalls. Below the alert health the
   person gets one notification per market per cooldown. A closed position loses its row.
   The alert is a security notice, so it is never silenced by a marketing preference. */
const morpho = require('./morpho');
const { borrowAssetsUp, ALERT_HEALTH_WAD } = require('./borrow');

/* Below 1.25 there is still a quarter of the buffer between the position and the 1.00
   liquidation line, which is enough warning without crying wolf on every small move.
   The threshold itself is in server/borrow.js, shared with the screen. */
const COOLDOWN_MS = 12 * 60 * 60 * 1000;
const MAX_WATCH = 5000;
/* How often the job runs and how long the first run waits for boot to settle. */
const EVERY_MS = 10 * 60 * 1000;
const FIRST_MS = 90 * 1000;

function watch(db, { userId, marketId, now = Date.now() }) {
  try { db.prepare('INSERT OR IGNORE INTO borrow_watch (user_id, market_id, created_at) VALUES (?, ?, ?)').run(userId, String(marketId).toLowerCase(), now); } catch { /* a watch never blocks a receipt */ }
}

async function check(ctx, { now = ctx.now ? ctx.now() : Date.now() } = {}) {
  const none = { checked: 0, alerted: 0, closed: 0 };
  if (!ctx.db || !ctx.chain || typeof ctx.chain.morphoPositions !== 'function' || typeof ctx.chain.morphoMarkets !== 'function' || typeof ctx.chain.oraclePrices !== 'function') return none;
  const rows = ctx.db.prepare('SELECT w.user_id AS userId, w.market_id AS marketId, w.last_alert_at AS lastAlertAt, a.address AS address FROM borrow_watch w JOIN addresses a ON a.user_id = w.user_id AND a.chain = ? LIMIT ?').all('base', MAX_WATCH);
  if (!rows.length) return none;
  const d = await morpho.marketsFor(ctx);
  const byId = new Map();
  for (const t of d.markets) for (const m of t.markets) byId.set(String(m.id).toLowerCase(), { ...m, token: t });
  const byAddr = new Map();
  for (const r of rows) {
    const market = byId.get(String(r.marketId).toLowerCase());
    if (!market) continue;
    const key = String(r.address).toLowerCase();
    if (!byAddr.has(key)) byAddr.set(key, { address: r.address, rows: [] });
    byAddr.get(key).rows.push({ ...r, market });
  }
  let checked = 0; let alerted = 0; let closed = 0;
  for (const { address, rows: mine } of byAddr.values()) {
    const [positions, markets, prices] = await Promise.all([
      ctx.chain.morphoPositions(mine.map((x) => x.market.id), address),
      ctx.chain.morphoMarkets(mine.map((x) => x.market.id)),
      ctx.chain.oraclePrices(mine.map((x) => x.market.oracle)),
    ]);
    for (let i = 0; i < mine.length; i++) {
      const x = mine[i]; const p = positions[i]; const mk = markets[i]; const px = prices[i];
      if (!p || !mk || px == null) continue;
      checked++;
      const debt = borrowAssetsUp({ shares: p.borrowShares, totalAssets: mk.borrowAssets, totalShares: mk.borrowShares });
      const value = (p.collateral * BigInt(px)) / 10n ** 36n;
      if (p.collateral === 0n && debt === 0n) {
        ctx.db.prepare('DELETE FROM borrow_watch WHERE user_id = ? AND market_id = ?').run(x.userId, x.marketId);
        closed++;
        continue;
      }
      const hf = debt === 0n ? null : (value * BigInt(x.market.lltvWad)) / debt;
      ctx.db.prepare('UPDATE borrow_watch SET last_health = ? WHERE user_id = ? AND market_id = ?').run(hf == null ? null : String(hf), x.userId, x.marketId);
      if (hf == null || hf >= ALERT_HEALTH_WAD) continue;
      if (x.lastAlertAt && now - Number(x.lastAlertAt) < COOLDOWN_MS) continue;
      if (!ctx.notify) continue;
      try {
        ctx.notify(x.userId, {
          type: 'borrow_health',
          ref: String(x.marketId).toLowerCase(),
          title: 'Your stock loan is close to liquidation',
          privateTitle: 'A stock loan needs attention',
          body: 'Health is ' + (Number(hf) / 1e18).toFixed(2) + ' on ' + x.market.token.symbol + '. Repay some USDC or add collateral.',
          action: { label: 'Open', href: '/app#borrow/loans' },
        });
        ctx.db.prepare('UPDATE borrow_watch SET last_alert_at = ? WHERE user_id = ? AND market_id = ?').run(now, x.userId, x.marketId);
        alerted++;
      } catch { /* the next run tries again */ }
    }
  }
  return { checked, alerted, closed };
}

module.exports = { watch, check, ALERT_HEALTH_WAD, COOLDOWN_MS, EVERY_MS, FIRST_MS };
