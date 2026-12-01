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
  return {
    network: ctx.cfg.base.testnet ? 'Base Sepolia' : 'Base', testnet: !!ctx.cfg.base.testnet,
    contract: (ctx.cfg.claim && ctx.cfg.claim.contract) || null,
    explorerAddress: explorerAddress(ctx),
    payments: { sent: createdN, totalMicro: micro(sent.s), claimed: claimedN, returned: returnedN, waiting: waiting },
    claimRatePct: settled >= 3 ? Math.round((claimedN / settled) * 100) : null,
    handlesPaid: n0(claimed.handles),
    avgClaimSeconds: avg == null || !Number.isFinite(avg) ? null : Math.round(avg),
    accounts: n0(users.n), waitlist: n0(waitlist.n),
    source: 'escrow contract events', indexedToBlock: cursor,
    syncing: !!syncing,
    since: sent.first == null || sent.first === '' ? null : n0(sent.first),
    generatedAt: ctx.now ? ctx.now() : Date.now(),
  };
}

function cached(ctx) {
  const t = ctx.now ? ctx.now() : Date.now();
  if (ctx.statsCache && t - ctx.statsCache.at < 60000) return ctx.statsCache.v;
  const v = compute(ctx); ctx.statsCache = { at: t, v }; return v;
}

module.exports = { compute, cached, explorerAddress };
