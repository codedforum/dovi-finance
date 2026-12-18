'use strict';
/* Money that arrives from outside the app.

   A payment made through DOVI announces itself. USDC that lands on a DOVI address from a wallet, an
   exchange withdrawal or a payroll run does not: nothing in the send path ever sees it, so without
   this it exists on chain and nowhere the person would look. The activity screen and the bell are the
   two places a received dollar is supposed to appear, so this walks USDC transfers to the person's own
   address and books the ones nothing has claimed yet.

   Every booking is by transaction hash, which is what keeps it honest: a transfer already recorded
   against this user, already spent by another operation, or already the settlement of a claim is
   skipped rather than counted twice.

   The walk is resumable. A cursor per user remembers the next block to read, so opening Activity
   again reads only what is new instead of the same hour of chain over and over, and a scan that runs
   out of its time budget picks up where it stopped. */

const { formatUsd } = require('./money');

// One scan per user per window: Activity is opened often and a scan costs log queries.
const THROTTLE_MS = 45000;
const last = new Map();
// How much chain is worth reading on a first scan (an hour of Base) and how far back a cursor may
// fall before catching up is abandoned in favour of just covering that window again.
const WINDOW = 1800n;
const STALE = 18000n;
const STEP = 190n;      // the public nodes refuse log queries much wider than this
const BUDGET_MS = 5000;

function short(addr) {
  const s = String(addr || '');
  return s.length > 10 ? s.slice(0, 6) + '…' + s.slice(-4) : s;
}

/* Who sent it matters as much as how much. An address that belongs to a DOVI account is named the
   way that person shows up everywhere else; anything else is a shortened address, which is still an
   answer to "from who" and never a claim that it is someone it is not. */
function senderName(ctx, addr) {
  try {
    const row = ctx.db.prepare("SELECT u.display_name AS name FROM addresses a JOIN users u ON u.id = a.user_id WHERE a.chain = 'base' AND lower(a.address) = lower(?) LIMIT 1").get(String(addr));
    if (row && row.name) return row.name;
  } catch { /* the address is the fallback */ }
  return short(addr);
}

function cursor(db, userId) {
  const r = db.prepare('SELECT v FROM kv WHERE k = ?').get('inbound:block:' + userId);
  return r && r.v != null && /^\d+$/.test(String(r.v)) ? BigInt(r.v) : null;
}
function setCursor(db, userId, block, now) {
  db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
    .run('inbound:block:' + userId, String(block), now);
}

function recorded(ctx, userId, hash) {
  if (ctx.db.prepare('SELECT 1 FROM activity WHERE user_id = ? AND ref = ? LIMIT 1').get(userId, hash)) return true;
  if (ctx.db.prepare('SELECT 1 FROM consumed_transfers WHERE tx_hash = ? LIMIT 1').get(String(hash).toLowerCase())) return true;
  if (ctx.db.prepare('SELECT 1 FROM claims WHERE lower(claim_tx) = lower(?) OR lower(reclaim_tx) = lower(?) LIMIT 1').get(hash, hash)) return true;
  if (ctx.db.prepare('SELECT 1 FROM token_claims WHERE lower(claim_tx) = lower(?) OR lower(reclaim_tx) = lower(?) LIMIT 1').get(hash, hash)) return true;
  if (ctx.db.prepare('SELECT 1 FROM bill_orders WHERE lower(refund_tx) = lower(?) LIMIT 1').get(hash)) return true;
  // A sale fills as USDC into the wallet and is already its own row.
  if (ctx.db.prepare('SELECT 1 FROM stock_fills WHERE lower(buy_tx) = lower(?) LIMIT 1').get(hash)) return true;
  return false;
}

/** Book anything new that arrived. Returns how many were booked. */
async function scan(ctx, userId, { force = false } = {}) {
  if (!ctx.chain || typeof ctx.chain.findUsdcIn !== 'function' || typeof ctx.chain.blockNumber !== 'function') return 0;
  const addr = require('./identity').getAddress(ctx.db, userId, 'base');
  if (!addr) return 0;
  const now = ctx.now ? ctx.now() : Date.now();
  if (!force && now - (last.get(userId) || 0) < THROTTLE_MS) return 0;
  last.set(userId, now);
  if (last.size > 5000) last.delete(last.keys().next().value);

  let head;
  try { head = BigInt(await ctx.chain.blockNumber()); } catch { return 0; }
  let from = cursor(ctx.db, userId);
  // No cursor, a cursor that fell too far behind, or one that is ahead of the chain (a reorg or a
  // fresh database) all mean the same thing: cover the recent window rather than chase forever.
  // (a cursor exactly one past the head just means the last scan finished the chain)
  if (from == null || from < head - STALE || from > head + 1n) from = head > WINDOW ? head - WINDOW : 0n;

  const hits = [];
  const started = Date.now();
  for (let lo = from; lo <= head; lo += STEP) {
    const hi = lo + STEP - 1n > head ? head : lo + STEP - 1n;
    let part = [];
    try { part = await ctx.chain.findUsdcIn({ to: addr, fromBlock: lo, toBlock: hi, isUsed: (h) => recorded(ctx, userId, h) }); } catch { return hits.length ? book(ctx, userId, hits, now) : 0; }
    hits.push(...part);
    setCursor(ctx.db, userId, hi + 1n, now);
    if (Date.now() - started > BUDGET_MS) break;
  }
  return book(ctx, userId, hits, now);
}

function book(ctx, userId, hits, now) {
  let booked = 0;
  // Oldest first, so the rows and the notices read in the order they happened.
  for (const hit of hits.slice().reverse()) {
    if (recorded(ctx, userId, hit.txHash)) continue;
    const amount = BigInt(hit.value);
    try {
      ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(userId, 'receive', hit.txHash, short(hit.from), String(amount), 'done', now);
      if (ctx.notify) {
        ctx.notify(userId, {
          ref: hit.txHash, type: 'payment_received',
          title: 'You received ' + formatUsd(amount) + ' from ' + senderName(ctx, hit.from), privateTitle: 'You received a payment',
          body: 'It is in your DOVI wallet.',
          amountMicro: String(amount),
          action: { label: 'Open Activity', href: '/app#activity' },
        });
      }
      booked += 1;
    } catch { /* one bad row must not lose the rest */ }
  }
  return booked;
}

module.exports = { scan, recorded, WINDOW };
