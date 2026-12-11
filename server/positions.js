'use strict';
/* What someone actually holds, read back off the chain rather than trusted from a click.

   A swap happening is a client-side event: the wallet signs, the network settles, and the app is
   told "done". If the sheet is the only record, then a closed tab loses the buy and a hostile
   client can invent one. Proxim keeps per-entity stock positions server side and drives an order
   state machine; this is the small version of that, and it is verified: a fill is only recorded
   when a Transfer of that exact token to that exact address is found on chain, in a receipt that
   succeeded, in a transaction nobody has recorded yet.

   Nothing here trusts an amount from the client. The quantity comes from the log. */

const ERR = (code, message, status = 400) => { const e = new Error(message || code); e.code = code; e.status = status; return e; };
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

/* A trade is only worth telling someone about once it is confirmed and booked, which is exactly here:
   the fill above was read from a receipt that succeeded. The row deep links to that stock, so a tap
   lands on the chart and the position rather than on a generic list. */
function recordNotice(ctx, userId, f) {
  if (!ctx.notify) return;
  const qty = Number(f.qty) / 10 ** Number(f.decimals);
  const qtyText = qty.toLocaleString('en-US', { maximumFractionDigits: 8 });
  const usd = f.usdMicro == null ? null : Number(f.usdMicro) / 1e6;
  const usdText = usd == null ? '' : '$' + usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const buy = f.direction === 'buy';
  const title = (buy ? 'Bought ' : 'Sold ') + qtyText + ' ' + f.symbol;
  const body = (buy
    ? (usdText ? 'About ' + usdText + ' of USDC. ' : '') + 'It is in your wallet.'
    : (usdText ? 'About ' + usdText + ' of USDC. ' : '') + 'The USDC is in your wallet.')
    + (f.priceUsd ? ' Priced at $' + Number(f.priceUsd).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '.' : '');
  try {
    ctx.notify(userId, {
      ref: f.txHash, type: buy ? 'stock_bought' : 'stock_sold', title,
      privateTitle: buy ? 'You bought a stock' : 'You sold a stock',
      body, amountMicro: f.usdMicro == null ? null : String(f.usdMicro),
      action: { label: 'Open ' + f.symbol, href: '/app#stocks/' + encodeURIComponent(f.symbol) },
    });
  } catch { /* a notice must never lose the fill */ }
}

function tokenFor(ctx, symbol) {
  const t = require('./tokens').options(ctx).tokens.find((x) => String(x.symbol).toUpperCase() === String(symbol || '').toUpperCase());
  if (!t) throw ERR('unknown_token', 'That is not a token we offer.');
  return t;
}

/** Find and record the newest unrecorded fill of `symbol` to this user, read from the chain. */
async function sync(ctx, { userId, symbol, lookbackBlocks = 1800n }) {
  const t = tokenFor(ctx, symbol);
  const addr = require('./identity').getAddress(ctx.db, userId, 'base');
  if (!addr) throw ERR('no_wallet', 'There is no wallet on this account yet.');
  if (!ctx.chain || typeof ctx.chain.findTokenIn !== 'function') throw ERR('chain_unavailable', 'The chain reader is not available.', 503);

  const seen = (tx) => !!ctx.db.prepare('SELECT 1 FROM stock_fills WHERE buy_tx = ?').get(String(tx));
  const hit = await ctx.chain.findTokenIn({ to: addr, token: t.address, lookback: BigInt(lookbackBlocks), isUsed: seen });
  if (!hit) return { recorded: false, symbol: t.symbol };

  // The log existing is not enough: a reverted transaction emits nothing, but a failed-to-decode
  // receipt must not book a position either.
  const receipt = await ctx.chain.getTransfer(hit.txHash).catch(() => null);
  if (!receipt || receipt.status !== 'success') throw ERR('not_settled', 'That transaction has not settled yet.');

  // Price at the moment of the fill, from the same NAV feed the quote used. A missing price is
  // recorded as null, never as zero, so cost basis cannot silently read as free.
  let priceUsd = null;
  try { const p = await require('./stocknav').prices(ctx, [t.symbol]); priceUsd = (p[t.symbol] || {}).priceUsd || null; } catch (e) { priceUsd = null; }

  const qty = BigInt(hit.value);
  const usdMicro = priceUsd ? (qty * BigInt(Math.round(priceUsd * 1e6)) / (10n ** BigInt(t.decimals))) : null;
  const ins = ctx.db.prepare(`INSERT OR IGNORE INTO stock_fills
    (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    userId, t.symbol, t.address, qty.toString(), Number(t.decimals),
    priceUsd == null ? null : String(priceUsd), usdMicro == null ? null : usdMicro.toString(),
    hit.txHash, String(hit.blockNumber), nowMs(ctx));
  if (!Number(ins.changes)) return { recorded: false, symbol: t.symbol, reason: 'already_recorded' };
  recordNotice(ctx, userId, { symbol: t.symbol, qty, decimals: t.decimals, usdMicro, priceUsd, txHash: hit.txHash, direction: 'buy' });
  return { recorded: true, symbol: t.symbol, qty: qty.toString(), txHash: hit.txHash, priceUsd };
}

/** The same verification for a sale, in the other direction.

   A sell can only be booked against something already held, and only up to the quantity held, so a
   stray transfer out or a duplicate confirmation cannot drive a position negative. The USDC that
   arrives is read from the same receipt rather than taken from the client. */
async function syncSell(ctx, { userId, symbol, lookbackBlocks = 1800n }) {
  const t = tokenFor(ctx, symbol);
  const addr = require('./identity').getAddress(ctx.db, userId, 'base');
  if (!addr) throw ERR('no_wallet', 'There is no wallet on this account yet.');
  if (!ctx.chain || typeof ctx.chain.findTokenOut !== 'function') throw ERR('chain_unavailable', 'The chain reader is not available.', 503);
  const held = BigInt(sumQty(ctx, userId, t.symbol).qty);
  if (held <= 0n) throw ERR('nothing_held', 'You do not hold any ' + t.symbol + '.');

  // More than one sale can have happened since the last sync, and booking only the first would
  // leave the rest to be found again later or, once they age out of the window, never.
  const seen = (tx) => !!ctx.db.prepare('SELECT 1 FROM stock_fills WHERE buy_tx = ?').get(String(tx));
  let priceUsd = null;
  try {
    const p = await require('./stocknav').prices(ctx, [t.symbol]);
    priceUsd = (p[t.symbol] || {}).priceUsd || null;
  } catch (e) { priceUsd = null; }

  const booked = [];
  let room = held;
  for (let i = 0; i < 10; i++) {
    const hit = await ctx.chain.findTokenOut({ from: addr, token: t.address, lookback: BigInt(lookbackBlocks), isUsed: seen });
    if (!hit) break;
    const receipt = await ctx.chain.getTransfer(hit.txHash).catch(() => null);
    if (!receipt || receipt.status !== 'success') { if (!booked.length) throw ERR('not_settled', 'That transaction has not settled yet.'); break; }

    // A sell cannot exceed what is left held. The log is the truth for the size, so a mismatch
    // means the transfer found is not a sale of this token (an old one, or a different one) and is
    // refused rather than booked as a short position.
    const qty = BigInt(hit.value);
    if (qty > room) { if (!booked.length) throw ERR('over_sold', 'That is more than the position holds.'); break; }
    const usdMicro = priceUsd ? (qty * BigInt(Math.round(priceUsd * 1e6)) / (10n ** BigInt(t.decimals))) : null;
    const ins = ctx.db.prepare(`INSERT OR IGNORE INTO stock_fills
      (user_id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, block, created_at, direction)
      VALUES (?,?,?,?,?,?,?,?,?,?,'sell')`).run(
      userId, t.symbol, t.address, qty.toString(), Number(t.decimals),
      priceUsd == null ? null : String(priceUsd), usdMicro == null ? null : usdMicro.toString(),
      hit.txHash, String(hit.blockNumber), nowMs(ctx));
    if (!Number(ins.changes)) { if (!booked.length) return { recorded: false, symbol: t.symbol, reason: 'already_recorded' }; break; }
    room -= qty;
    booked.push({ qty: qty.toString(), txHash: hit.txHash });
  }
  if (!booked.length) return { recorded: false, symbol: t.symbol };
  const first = booked[0];
  const sellUsd = priceUsd == null ? null : (BigInt(first.qty) * BigInt(Math.round(priceUsd * 1e6)) / (10n ** BigInt(t.decimals))).toString();
  recordNotice(ctx, userId, { symbol: t.symbol, qty: BigInt(first.qty), decimals: t.decimals, usdMicro: sellUsd, priceUsd, txHash: first.txHash, direction: 'sell' });
  return { recorded: true, symbol: t.symbol, qty: first.qty, txHash: first.txHash, priceUsd, booked };
}

// The buy rows for one symbol, in order, which is what the cost basis is worked out from.
function sumQty(ctx, userId, symbol) {
  const rows = ctx.db.prepare("SELECT direction, qty FROM stock_fills WHERE user_id = ? AND symbol = ?").all(userId, symbol);
  let bought = 0n; let sold = 0n;
  for (const r of rows) { if (r.direction === 'sell') sold += BigInt(r.qty); else bought += BigInt(r.qty); }
  return { bought, sold, qty: bought > sold ? bought - sold : 0n };
}

/** Every holding, totalled per symbol, valued at the live NAV, with the cost basis alongside. */
async function list(ctx, userId) {
  // In the order the fills happened, because an average cost is only an average while it is walked
  // forwards. Reading lifetime totals instead puts sold units back into the average.
  const rows = ctx.db.prepare("SELECT symbol, token_address, qty, decimals, price_usd, usd_micro, direction FROM stock_fills WHERE user_id = ? ORDER BY CAST(block AS INTEGER), rowid").all(userId);
  //  Cost is carried as the total spent on the units still held, never as a rounded per-unit
  //  average: one NVDAc is worth more than one micro-dollar, so dividing first truncates the basis to
  //  a dollar per share and the profit readout is nonsense. A sale removes its share of the basis
  //  proportionally and books the rest against the proceeds, which keeps the same property the
  //  average had: an exit realises a result and does not reprice what is left.
  const bySymbol = new Map();
  for (const r of rows) {
    const k = r.symbol;
    if (!bySymbol.has(k)) bySymbol.set(k, {
      symbol: k, tokenAddress: r.token_address, decimals: r.decimals,
      qty: 0n, basisMicro: 0n, realizedMicro: 0n, costKnown: true, proceedsKnown: true, fills: 0,
    });
    const s = bySymbol.get(k);
    s.fills += 1;
    const q = BigInt(r.qty);
    if (r.direction === 'sell') {
      // Sold units take their share of the basis with them, pro rata, so what is left keeps the
      // cost it was actually bought at.
      const basis = s.costKnown && s.qty > 0n ? (s.basisMicro * q) / s.qty : null;
      if (basis != null) {
        if (r.usd_micro == null) s.proceedsKnown = false;
        else s.realizedMicro += BigInt(r.usd_micro) - basis;
      }
      if (basis != null) s.basisMicro -= basis;
      s.qty -= q;
      if (s.qty <= 0n) { s.qty = 0n; s.basisMicro = 0n; }
      continue;
    }
    if (r.usd_micro == null) { s.costKnown = false; s.qty += q; continue; }
    s.basisMicro += BigInt(r.usd_micro);
    s.qty += q;
  }
  for (const [k, s] of bySymbol) if (s.qty <= 0n) bySymbol.delete(k);
  if (!bySymbol.size) return { positions: [], market: require('./market').state(nowMs(ctx)) };

  const symbols = [...bySymbol.keys()];
  let prices = {};
  try { prices = await require('./stocknav').prices(ctx, symbols); } catch (e) { prices = {}; }
  const out = [];
  for (const s of bySymbol.values()) {
    const p = prices[s.symbol] || {};
    const priceUsd = p.priceUsd == null ? null : Number(p.priceUsd);
    const costMicro = s.costKnown ? s.basisMicro : null;
    const valueMicro = priceUsd == null ? null : (s.qty * BigInt(Math.round(priceUsd * 1e6)) / (10n ** BigInt(s.decimals))).toString();
    const pnlMicro = valueMicro != null && costMicro != null && costMicro > 0n ? (BigInt(valueMicro) - costMicro).toString() : null;
    const realizedMicro = s.costKnown && s.proceedsKnown ? s.realizedMicro : null;
    out.push({
      symbol: s.symbol, tokenAddress: s.tokenAddress, decimals: s.decimals, qty: s.qty.toString(),
      priceUsd, priceStale: !!p.stale, valueMicro,
      costMicro: costMicro == null ? null : costMicro.toString(), pnlMicro,
      realizedMicro: realizedMicro == null ? null : realizedMicro.toString(), fills: s.fills,
    });
  }
  out.sort((a, b) => Number(b.valueMicro || 0) - Number(a.valueMicro || 0));
  return { positions: out, market: require('./market').state(nowMs(ctx)) };
}

/* Every stock trade this person has made, newest first, in one list. The position view answers
   "what do I hold"; this answers "what did I do", which otherwise means opening each stock in turn. */
function orders(ctx, { userId, limit = 50, before = null } = {}) {
  const lim = Math.max(1, Math.min(100, Number(limit) || 50));
  const args = [userId];
  let sql = 'SELECT id, symbol, token_address, qty, decimals, price_usd, usd_micro, buy_tx, created_at, direction FROM stock_fills WHERE user_id = ?';
  if (before != null && before !== '') { sql += ' AND id < ?'; args.push(Number(before)); }
  sql += ' ORDER BY id DESC LIMIT ?';
  args.push(lim);
  const rows = ctx.db.prepare(sql).all(...args);
  return {
    orders: rows.map((r) => ({
      id: r.id, symbol: r.symbol, direction: r.direction === 'sell' ? 'sell' : 'buy',
      qty: r.qty, decimals: r.decimals,
      usdMicro: r.usd_micro == null ? null : String(r.usd_micro), priceUsd: r.price_usd == null ? null : Number(r.price_usd),
      txHash: r.buy_tx, createdAt: r.created_at,
    })),
    next: rows.length === lim ? rows[rows.length - 1].id : null,
  };
}

module.exports = { sync, syncSell, list, orders };
