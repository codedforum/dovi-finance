'use strict';

const { chainScope } = require('./indexer');

function n0(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'bigint') return Number(v);
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function micro(v) {
  if (v == null || v === '') return '0';
  if (typeof v === 'bigint') return v.toString();
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.trunc(n)) : '0';
}

function kvNum(row) {
  if (!row || row.v == null || row.v === '') return null;
  const n = Number(row.v);
  return Number.isFinite(n) ? n : null;
}

function explorerAddress(ctx) {
  const row = ctx && ctx.registry && typeof ctx.registry.getChain === 'function' ? ctx.registry.getChain('base') : null;
  const tx = row && row.explorerTx != null ? String(row.explorerTx) : '';
  if (!tx.endsWith('/tx/')) return '';
  return tx.slice(0, -4) + '/address/';
}

function readLastGood(db, scope) {
  if (!scope) return null;
  try {
    const r = db.prepare('SELECT v FROM kv WHERE k = ?').get('stats:last_good:' + scope);
    return r && r.v ? JSON.parse(r.v) : null;
  } catch { return null; }
}

function writeLastGood(db, scope, snap, now) {
  if (!scope) return;
  try {
    db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').run('stats:last_good:' + scope, JSON.stringify(snap), now);
  } catch { /* ignore kv write errors */ }
}

function compute(ctx) {
  const db = ctx.db;
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const scope = chainScope(ctx);
  /* counts are this chain and contract only, so rows from an older network stay out */
  const ev = (kind) => scope
    ? one('SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS s FROM chain_events WHERE kind = ? AND scope = ?', kind, scope)
    : { n: 0, s: 0 };
  const created = ev('created'), claimedEv = ev('claimed'), reclaimed = ev('reclaimed');
  const firstRow = scope
    ? one("SELECT MIN(funded_at) AS first FROM claims WHERE status IN ('funded', 'claimed', 'returned', 'expired') AND EXISTS (SELECT 1 FROM chain_events e WHERE e.kind = 'created' AND e.scope = ? AND lower(e.claim_id) = lower(claims.id))", scope)
    : { first: null };
  const sent = { n: created.n, s: created.s, first: firstRow.first };
  const claimed = scope
    ? one("SELECT COUNT(DISTINCT recipient_label) AS handles, AVG((claimed_at - funded_at) / 1000.0) AS avgsec FROM claims WHERE status = 'claimed' AND claimed_at IS NOT NULL AND funded_at IS NOT NULL AND EXISTS (SELECT 1 FROM chain_events e WHERE e.kind = 'created' AND e.scope = ? AND lower(e.claim_id) = lower(claims.id))", scope)
    : { handles: 0, avgsec: null };
  const returnedN = n0(reclaimed.n);
  const claimedN = n0(claimedEv.n);
  const createdN = n0(created.n);
  const waiting = Math.max(0, createdN - claimedN - returnedN);
  const cursor = scope ? kvNum(one('SELECT v FROM kv WHERE k = ?', 'idx:block:' + scope)) : null;
  const head = scope ? kvNum(one('SELECT v FROM kv WHERE k = ?', 'idx:head:' + scope)) : null;
  const syncing = cursor == null || (head != null && head - cursor > 1000);
  const users = one('SELECT COUNT(*) AS n FROM users');
  const waitlist = one("SELECT COUNT(*) AS n FROM waitlist WHERE source = 'waitlist'");
  const settled = claimedN + returnedN;
  const avg = claimed.avgsec == null || claimed.avgsec === '' ? null : Number(claimed.avgsec);
  const now = ctx.now ? ctx.now() : Date.now();

  /* The money rail is not the only rail. Stocks are bought, sold and sent here too, and a homepage
     that counted only escrow dollars described a smaller app than the one running. These counts come
     from the fills the chain reader booked, split by direction, and from the stock claims.
     A table missing on an old database reads as zero rather than failing the whole page. */
  const zero = { n: 0, s: 0, people: 0 };
  const side = (sql) => { try { const r = one(sql); return { n: n0(r.n), s: r.s == null ? 0 : String(r.s), people: n0(r.people) }; } catch { return zero; } };
  const stockBuys = side("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(usd_micro AS INTEGER)), 0) AS s, COUNT(DISTINCT user_id) AS people FROM stock_fills WHERE direction = 'buy'");
  const stockSells = side("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(usd_micro AS INTEGER)), 0) AS s, COUNT(DISTINCT user_id) AS people FROM stock_fills WHERE direction = 'sell'");
  const stockClaims = side('SELECT COUNT(*) AS n, 0 AS s, COUNT(DISTINCT sender_user_id) AS people FROM token_claims WHERE status IN (\'funded\', \'claimed\')');
  const stockClaimed = side("SELECT COUNT(*) AS n, 0 AS s, COUNT(DISTINCT claimed_by_user_id) AS people FROM token_claims WHERE status = 'claimed'");
  const holders = side("SELECT COUNT(DISTINCT user_id) AS n, 0 AS s, COUNT(DISTINCT user_id) AS people FROM stock_fills");

  const stock = {
    buys: stockBuys.n, sells: stockSells.n, trades: stockBuys.n + stockSells.n,
    volumeMicro: String(n0(stockBuys.s) + n0(stockSells.s)),
    traders: Math.max(stockBuys.people, stockSells.people),
    claimsSent: stockClaims.n, claimsSettled: stockClaimed.n, accounts: holders.n,
  };
  // Everything that moved, on either rail, which is what the headline number should mean.
  const allPayments = createdN + stock.trades + stock.claimsSent;
  const allVolumeMicro = String(n0(sent.s) + n0(stock.volumeMicro));

  let payments = { sent: createdN, totalMicro: micro(sent.s), claimed: claimedN, returned: returnedN, waiting: waiting };
  let claimRatePct = settled >= 3 ? Math.round((claimedN / settled) * 100) : null;
  let handlesPaid = n0(claimed.handles);
  let avgClaimSeconds = avg == null || !Number.isFinite(avg) ? null : Math.round(avg);
  let indexedToBlock = cursor;
  let since = sent.first == null || sent.first === '' ? null : n0(sent.first);
  let stale = false;
  if (!syncing && cursor != null) {
    writeLastGood(db, scope, { payments, claimRatePct, handlesPaid, avgClaimSeconds, indexedToBlock, since, stock, allPayments, allVolumeMicro }, now);
  } else if (syncing) {
    const prev = readLastGood(db, scope);
    if (prev && prev.payments) {
      payments = prev.payments;
      claimRatePct = prev.claimRatePct ?? null;
      handlesPaid = n0(prev.handlesPaid);
      avgClaimSeconds = prev.avgClaimSeconds ?? null;
      indexedToBlock = prev.indexedToBlock ?? cursor;
      since = prev.since ?? since;
      stale = true;
    }
  }
  let offered = 0;
  try { offered = require('./tokens').options(ctx).tokens.length; } catch { offered = 0; }
  return {
    network: ctx.cfg.base.testnet ? 'Base Sepolia' : 'Base', testnet: !!ctx.cfg.base.testnet,
    contract: (ctx.cfg.claim && ctx.cfg.claim.contract) || null,
    explorerAddress: explorerAddress(ctx),
    payments,
    stock, allPayments, allVolumeMicro, stocksOffered: offered,
    claimRatePct,
    handlesPaid,
    avgClaimSeconds,
    accounts: n0(users.n), waitlist: n0(waitlist.n),
    source: 'escrow contract events', indexedToBlock,
    syncing: stale ? false : !!syncing,
    stale,
    since,
    generatedAt: now,
  };
}

function cached(ctx) {
  const t = ctx.now ? ctx.now() : Date.now();
  if (ctx.statsCache && t - ctx.statsCache.at < 60000) return ctx.statsCache.v;
  const v = compute(ctx); ctx.statsCache = { at: t, v }; return v;
}

module.exports = { compute, cached, explorerAddress };
