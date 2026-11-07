'use strict';
/* Test network only: when the shared faucet is at its limit, send a one time starter amount of test USDC from the DOVI executor wallet. */
const kvGet = (ctx, k) => ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get(k);
const kvSet = (ctx, k, v) => ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').run(k, String(v), ctx.now());

async function starterDrip(ctx, userId, address) {
  const env = ctx.env || {};
  if (env.DOVI_DRIP === '0' || !ctx.executor || typeof ctx.executor.sendUsdc !== 'function') return null;
  const amount = BigInt(env.DOVI_DRIP_MICRO || 5000000);
  const perDay = Number(env.DOVI_DRIP_PER_DAY || 40);
  const ukey = 'drip:user:' + userId; const akey = 'drip:addr:' + String(address).toLowerCase();
  if (kvGet(ctx, ukey) || kvGet(ctx, akey)) return { already: true };
  const day = 'drip:day:' + new Date(ctx.now()).toISOString().slice(0, 10);
  const used = Number((kvGet(ctx, day) || {}).v || 0);
  if (used >= perDay) return null;
  const bal = BigInt(await (ctx.chain || ctx.reader).usdcBalance(await ctx.executor.address()));
  if (bal < amount) return null;
  kvSet(ctx, ukey, ctx.now()); kvSet(ctx, akey, ctx.now()); kvSet(ctx, day, used + 1);
  try { await ctx.executor.sendUsdc({ to: address, amountMicro: amount }); }
  catch (e) {
    ctx.db.prepare('DELETE FROM kv WHERE k IN (?, ?)').run(ukey, akey); kvSet(ctx, day, used);
    return null;
  }
  return { micro: amount };
}

module.exports = { starterDrip };
