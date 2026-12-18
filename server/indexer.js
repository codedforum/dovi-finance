'use strict';

const MAX_STEP = 2000;
const DEPTH = 5;
const restarted = new Set();

function chainScope(ctx) {
  const contract = ctx && ctx.cfg && ctx.cfg.claim && ctx.cfg.claim.contract;
  const chainId = ctx && ctx.cfg && ctx.cfg.base && ctx.cfg.base.chainId;
  if (contract == null || String(contract).trim() === '') return null;
  if (chainId == null || chainId === '') return null;
  return String(chainId) + ':' + String(contract).trim().toLowerCase();
}

function callBudget(ctx) {
  const raw = ctx && ctx.env ? ctx.env.DOVI_INDEX_MAX_CALLS : undefined;
  if (raw == null || String(raw).trim() === '') return 20;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return 20;
  const n = Number(s);
  if (!Number.isFinite(n)) return 20;
  if (n < 1) return 1;
  if (n > 60) return 60;
  return n;
}

function toBig(raw) {
  if (typeof raw === 'bigint') return raw;
  if (raw == null || raw === '') return null;
  try { return BigInt(String(raw).trim()); } catch { return null; }
}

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

function readStart(startBlock) {
  if (startBlock == null || startBlock === '') return 0;
  const n = Number(startBlock);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function readCursor(raw) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

async function syncEvents(ctx, { startBlock = 0 } = {}) {
  const scope = chainScope(ctx);
  if (!scope) return { head: 0, inserted: 0 };
  const get = (k) => { const r = ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get(k); return r ? r.v : null; };
  const set = (k, v) => ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').run(k, String(v), Date.now());
  const blockKey = 'idx:block:' + scope;
  const stepKey = 'idx:step:' + scope;
  const tip = toBig(await ctx.chain.blockNumber());
  if (tip == null || tip < 0n) return { head: 0, inserted: 0 };
  const depth = BigInt(DEPTH);
  const head = tip > depth ? Number(tip - depth) : 0;
  if (!Number.isFinite(head)) return { head: 0, inserted: 0 };
  set('idx:head:' + scope, head);
  const seen = [];
  const start = readStart(startBlock);
  const cursor = readCursor(get(blockKey));
  let from = start;
  if (cursor != null && cursor > head) {
    /* cursor is past this chain; a previous network left it there, so start again */
    if (!restarted.has(scope)) {
      restarted.add(scope);
      console.error('[dovi] index cursor above head for ' + scope + ', restarting from block ' + start);
    }
    from = start;
  } else if (cursor != null) from = cursor + 1;
  let inserted = 0;
  const ins = ctx.db.prepare('INSERT OR IGNORE INTO chain_events (tx_hash, log_index, kind, claim_id, amount_micro, fee_micro, block_time, scope) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const rawStep = get(stepKey);
  let step = MAX_STEP;
  if (rawStep != null && rawStep !== '') {
    const n = Number(rawStep);
    if (Number.isFinite(n) && n >= 10) step = Math.floor(n);
  }
  const budget = callBudget(ctx);
  let calls = 0;
  while (from <= head && calls < budget) {
    const to = Math.min(head, from + step - 1);
    const fromBlk = toBig(from);
    const toBlk = toBig(to);
    if (fromBlk == null || toBlk == null) break;
    let events;
    try { events = await ctx.chain.getEvents(fromBlk, toBlk); calls++; }
    catch (err) {
      const m = /limited to a (\d+) range|range (?:is )?(?:too large|limited)[^0-9]*(\d+)/i.exec(String(err && (err.details || err.message) || ''));
      const lim = m ? Number(m[1] || m[2]) : 0;
      if (lim >= 10 && lim < step) { step = lim; set(stepKey, step); continue; }
      /* a lagging RPC node answers head from one backend and logs from another; wait for the next tick */
      if (/beyond current head|after (?:the )?(?:latest|current) block|block range.*head/i.test(String(err && (err.details || err.message) || ''))) break;
      throw err;
    }
    if (!Array.isArray(events)) break;
    ctx.db.exec('BEGIN');
    try {
      for (const e of events) {
        const kind = e.name === 'ClaimCreated' ? 'created' : e.name === 'ClaimClaimed' ? 'claimed' : 'reclaimed';
        const args = e.args || {};
        const amount = args.amount != null ? args.amount : args.returned;
        const r = ins.run(e.txHash, e.logIndex, kind, args.id, amount == null ? null : String(amount), args.fee == null ? null : String(args.fee), null, scope);
        inserted += Number(r.changes);
        seen.push({ kind, claimId: String(args.id), txHash: e.txHash });
      }
      set(blockKey, to);
      ctx.db.exec('COMMIT');
    } catch (err) { ctx.db.exec('ROLLBACK'); throw err; }
    from = to + 1;
  }
  await reconcile(ctx, seen);
  return { head, inserted };
}

async function reconcile(ctx, list) {
  const claims = require('./claims');
  const { findUserByIdentity } = require('./identity');
  for (const e of list) {
    try {
      const row = ctx.db.prepare('SELECT * FROM claims WHERE lower(id) = lower(?)').get(e.claimId);
      if (!row) continue;
      if (e.kind === 'created' && row.status === 'draft') await claims.confirmFunded(ctx, { claimId: row.id, userId: row.sender_user_id, txHash: e.txHash });
      else if (e.kind === 'reclaimed' && (row.status === 'funded' || row.status === 'expired')) await claims.confirmReclaimed(ctx, { claimId: row.id, userId: row.sender_user_id, txHash: e.txHash });
      else if (e.kind === 'claimed' && (row.status === 'funded' || row.status === 'expired')) {
        const uId = row.recipient_kind === 'self'
          ? row.sender_user_id
          : (findUserByIdentity(ctx.db, row.recipient_kind, row.recipient_provider_id) || {}).id;
        if (uId) await claims.confirmClaimed(ctx, { claimId: row.id, userId: uId, txHash: e.txHash });
      }
    } catch (err) { console.error('[dovi] reconcile', e.kind, e.claimId, err && err.code || err && err.message); }
  }
}

/* Rows written before the scope column existed carry no scope, so a scoped count skips every one of
   them and the homepage reads zero on a database with real history. This stamps them with the
   contract they belong to, once at boot, and is a no-op afterwards. Scoped readers need no fallback
   clause after that: every row either has a scope or never will. */
function backfillScope(ctx) {
  const scope = chainScope(ctx);
  if (!scope) return 0;
  const r = ctx.db.prepare('UPDATE chain_events SET scope = ? WHERE scope IS NULL').run(scope);
  return Number(r.changes || 0);
}

function earnings(ctx) {
  const scope = chainScope(ctx);
  const none = 'on-chain events from the DoviClaim contract, indexed to block none';
  if (!scope) {
    return {
      claimsCompleted: 0, feesEarnedMicro: '0', volumeClaimedMicro: '0',
      claimsCreated: 0, volumeCreatedMicro: '0', claimsReturned: 0, source: none,
    };
  }
  const row = ctx.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(fee_micro AS INTEGER)), 0) AS fees, COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS volume FROM chain_events WHERE kind = 'claimed' AND scope = ?").get(scope);
  const created = ctx.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_micro AS INTEGER)), 0) AS volume FROM chain_events WHERE kind = 'created' AND scope = ?").get(scope);
  const returned = ctx.db.prepare("SELECT COUNT(*) AS n FROM chain_events WHERE kind = 'reclaimed' AND scope = ?").get(scope);
  const cursor = ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get('idx:block:' + scope);
  return {
    claimsCompleted: n0(row.n), feesEarnedMicro: micro(row.fees), volumeClaimedMicro: micro(row.volume),
    claimsCreated: n0(created.n), volumeCreatedMicro: micro(created.volume), claimsReturned: n0(returned.n),
    source: 'on-chain events from the DoviClaim contract, indexed to block ' + (cursor && cursor.v ? cursor.v : 'none'),
  };
}

module.exports = { syncEvents, earnings, chainScope, backfillScope };
