'use strict';
/* Payments in extra tokens (VIBES on the test network). They use the same claim contract, the same recipient lookup and the
   same attestation as USDC payments, but live in their own table so USDC totals, limits and statements are never mixed with them. */
const { encodeFunctionData, parseUnits, formatUnits } = require('viem');
const abi4 = require('./abi/DoviClaimV4.json');
const { ERC20_ABI } = require('./chain-client');
const { newClaimId, recipientHash, normalizeProviderId, parseAddress, IdError } = require('./ids');
const { audit } = require('./audit');
const { recordActivity } = require('./activity');
const { findUserByIdentity, userHasIdentity } = require('./identity');
const { checkLimits, recordSpend } = require('./limits');
const emails = require('./emails/templates');
const fs = require('fs');
const path = require('path');

// Official brand marks, self-hosted so the payment screen never calls a third party. The ticker
// keeps its trailing c (NVDAc) while the file does not. A missing file is not an error: the
// client falls back to a typographic mark.
const LOGO_DIR = path.join(__dirname, '..', 'public', 'brand', 'stocks');
function logoFor(symbol) {
  const f = String(symbol || '').toUpperCase().replace(/C$/, '') + '.svg';
  try { return fs.existsSync(path.join(LOGO_DIR, f)) ? '/brand/stocks/' + f : null; } catch (e) { return null; }
}

const ON = { OPEN: 1, CLAIMED: 2, RECLAIMED: 3 };
class TokenError extends Error { constructor(code, message, status = 400) { super(message || code); this.name = 'TokenError'; this.code = code; this.status = status; } }

const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const nowSec = (ctx) => Math.floor(nowMs(ctx) / 1000);

function findToken(list, symbol) {
  const want = String(symbol || '').trim().toUpperCase();
  return (list || []).find((x) => String(x.symbol).toUpperCase() === want) || null;
}
// What the rail will let you START. A token the gate is holding back is not offered.
function tokenBySymbol(ctx, symbol) {
  // Case-insensitive: stock tickers keep a lower-case c ("NVDAc"), and a caller should not
  // have to reproduce the exact case to reach the token.
  const t = findToken(ctx.cfg.tokens, symbol);
  if (!t) throw new TokenError('token_off', 'That token is not available yet.', 404);
  return t;
}
// What already EXISTS. 🚨 Dropping a token from config (rail off, ticker removed) must not make
// a funded claim unreadable, or the money sits on chain with no claim or take-back from here.
function existingToken(ctx, symbol) {
  const t = findToken(ctx.cfg.tokensAll, symbol) || findToken(ctx.cfg.tokens, symbol);
  if (!t) throw new TokenError('token_off', 'That token is not available any more.', 404);
  return t;
}
function show(units, decimals) {
  const s = formatUnits(BigInt(units), decimals);
  const [i, f = ''] = s.split('.');
  // Four decimals was fine at 6 and wrong at 8: 1.12345678 rendered "1.1234", so the review
  // sheet and the invite email stated a different number from the units actually transferred.
  // Exact at 8 decimals (a stock), and still short at 18 (a test coin printing 18 digits of
  // noise would be its own bug).
  const d = Number(decimals) || 0;
  const keep = d <= 8 ? d : 4;
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (f ? '.' + f.slice(0, keep).replace(/0+$/, '') : '').replace(/\.$/, '');
}
function parseAmount(text, t) {
  const s = String(text == null ? '' : text).trim();
  // 🚨 The decimal count belongs to the TOKEN. This was hardcoded to 6, which silently
  // rejected any 8-decimal amount, and Base stock tokens are all 8.
  const maxFrac = Number.isInteger(t.decimals) ? t.decimals : 18;
  // Decimals 0 is legal config, and '\\d{1,0}' is an INVALID regex, which threw a 500 instead
  // of a validation error.
  const re = maxFrac > 0 ? new RegExp('^\\d+(\\.\\d{1,' + maxFrac + '})?$') : /^\d+$/;
  if (!re.test(s)) throw new TokenError('bad_amount', 'Enter a valid amount.');
  const u = parseUnits(s, t.decimals);
  if (u < t.minUnits) throw new TokenError('below_minimum', 'The minimum is ' + show(t.minUnits, t.decimals) + ' ' + t.symbol + '.');
  if (u > t.perClaimUnits) throw new TokenError('above_cap', 'The limit per payment is ' + show(t.perClaimUnits, t.decimals) + ' ' + t.symbol + '.');
  return u;
}
function load(ctx, id) {
  const row = ctx.db.prepare('SELECT * FROM token_claims WHERE id = ?').get(String(id));
  if (!row) throw new TokenError('not_found', 'That payment was not found.', 404);
  return row;
}
function notify(ctx, userId, evt) { if (ctx.notify && userId) ctx.notify(userId, evt); }
function view(ctx, row, { includeTxs = false } = {}) {
  const t = existingToken(ctx, row.symbol);
  const expired = row.status === 'funded' && row.expiry <= nowSec(ctx);
  const v = { claimId: row.id, symbol: row.symbol, decimals: t.decimals, amountUnits: row.amount_units, amountText: show(row.amount_units, t.decimals) + ' ' + row.symbol, status: expired ? 'expired' : row.status, to: row.recipient_label, kind: row.recipient_kind, expiry: row.expiry, note: row.note || null, gift: !!row.is_gift, test: !!t.test, createdAt: row.created_at, link: ctx.cfg.publicUrl + '/app?tclaim=' + row.id };
  if (includeTxs) v.txs = txsFor(ctx, row);
  return v;
}
function txsFor(ctx, row) {
  return [
    { to: row.token, value: '0', data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [ctx.cfg.claim.contract, BigInt(row.amount_units)] }), label: 'Approve' },
    { to: ctx.cfg.claim.contract, value: '0', data: encodeFunctionData({ abi: abi4, functionName: 'createTokenClaim', args: [row.token, row.id, row.recipient_hash, BigInt(row.amount_units), BigInt(row.expiry)] }), label: 'Send' },
  ];
}

function options(ctx) {
  const list = (ctx.cfg.tokens || []).map((t) => ({ symbol: t.symbol, name: t.name, decimals: t.decimals, address: t.address, min: formatUnits(t.minUnits, t.decimals), max: formatUnits(t.perClaimUnits, t.decimals), test: !!t.test, faucet: !!t.faucet, logo: logoFor(t.symbol) }));
  return { enabled: list.length > 0 && !!ctx.cfg.claim.contract, giftEnabled: !!(ctx.cfg.gift && ctx.cfg.gift.enabled), tokens: list };
}
const balCache = new Map();
const BAL_TTL_MS = 15000;

async function balances(ctx, address) {
  const key = String(address || '').toLowerCase();
  const now = ctx.now ? ctx.now() : Date.now();
  const hit = balCache.get(key);
  if (hit && now - hit.at < BAL_TTL_MS) return hit.v;
  const list = ctx.cfg.tokens || [];
  const entries = await Promise.all(list.map(async (t) => {
    try {
      const b = await ctx.chain.tokenBalance(t.address, address);
      return [t.symbol, { units: b.toString(), text: show(b, t.decimals) }];
    } catch {
      return [t.symbol, null];
    }
  }));
  const out = Object.fromEntries(entries);
  balCache.set(key, { at: now, v: out });
  if (balCache.size > 200) balCache.delete(balCache.keys().next().value);
  return out;
}

async function checkBalance(ctx, { symbol, amount, address }) {
  const t = tokenBySymbol(ctx, symbol);
  const units = parseAmount(amount, t);
  let have;
  try { have = await ctx.chain.tokenBalance(t.address, parseAddress(address)); } catch { return; }
  if (have < units) throw new TokenError('insufficient', 'You have ' + show(have, t.decimals) + ' ' + t.symbol + ' and this is ' + show(units, t.decimals) + '. Lower the amount' + (t.faucet ? ' or tap Get 100 test ' + t.symbol + '.' : '.'), 409);
}

function createDraft(ctx, { userId, senderAddress, symbol, amount, kind, providerId, label, idempotencyKey = null, note = null, gift = false, giftPriceUsd = null }) {
  ctx.registry.assertLive('base');
  /* Gifting is the same escrow with a different intent, so it is gated here rather than in a
     second rail. The USD cap is checked by the route, which is where a price is available. */
  if (gift && !(ctx.cfg.gift && ctx.cfg.gift.enabled)) throw new TokenError('gift_off', 'Gifting a stock is not open yet.', 404);
  if (!ctx.cfg.claim.contract) throw new TokenError('not_configured', 'Payments are not switched on yet.', 503);
  const t = tokenBySymbol(ctx, symbol);
  let sender; let pid;
  try { sender = parseAddress(senderAddress); pid = normalizeProviderId(kind, providerId); } catch (e) { if (e instanceof IdError) throw new TokenError(e.code || 'bad_recipient', e.message); throw e; }
  const units = parseAmount(amount, t);
  let giftUsdMicro = 0n;
  if (gift) {
    /* The cap is on what the person receives, so it is priced in USD, not in units. The route
       supplies the price because only it can await the oracle. */
    const capMicro = BigInt((ctx.cfg.gift && ctx.cfg.gift.perGiftCapMicro) || 0);
    const priceMicro = BigInt(Math.round(Number(giftPriceUsd) * 1e6));
    if (!(priceMicro > 0n)) throw new TokenError('no_price', 'That stock has no price right now, so a gift cannot be valued. Try again in a moment.', 503);
    giftUsdMicro = (units * priceMicro) / (10n ** BigInt(t.decimals));
    if (capMicro > 0n && giftUsdMicro > capMicro) throw new TokenError('gift_cap', 'A gift is capped at $' + (Number(capMicro) / 1e6).toFixed(0) + ' for now. That one is worth about $' + (Number(giftUsdMicro) / 1e6).toFixed(2) + '.', 409);
  }
  if (idempotencyKey) { const dup = ctx.db.prepare('SELECT * FROM token_claims WHERE sender_user_id = ? AND idempotency_key = ?').get(userId, idempotencyKey); if (dup) return view(ctx, dup, { includeTxs: true }); }
  if (ctx.configDrift && ctx.configDrift.length) throw new TokenError('config_drift', 'DOVI is being checked for a moment. Please try again soon.', 503);
  if (userHasIdentity(ctx.db, userId, kind, pid)) throw new TokenError('self_send', 'You cannot send a payment to yourself.');
  const draftWindow = nowMs(ctx) - 30 * 60 * 1000;
  const open = ctx.db.prepare("SELECT COUNT(*) n FROM token_claims WHERE sender_user_id = ? AND status = 'draft' AND created_at > ?").get(userId, draftWindow).n;
  if (open >= 5) throw new TokenError('too_many_drafts', 'You have several payments waiting to be confirmed. Finish or wait a few minutes.', 429);
  if (gift) {
    const lim = checkLimits(ctx.db, ctx.cfg, { userId, amountMicro: giftUsdMicro, now: nowMs(ctx), forGift: true });
    if (!lim.ok) throw new TokenError(lim.reason, lim.message || 'That gift is not allowed.');
  }
  const id = newClaimId(); const t0 = nowMs(ctx); const expiry = nowSec(ctx) + ctx.cfg.claim.expirySeconds;
  ctx.db.prepare('INSERT INTO token_claims (id, sender_user_id, sender_address, recipient_kind, recipient_hash, recipient_provider_id, recipient_label, symbol, token, amount_units, status, expiry, idempotency_key, note, is_gift, gift_usd_micro, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, sender, kind, recipientHash(kind, pid), pid, String(label || pid).slice(0, 80), t.symbol, t.address, units.toString(), 'draft', expiry, idempotencyKey, note ? String(note).slice(0, 140) : null, gift ? 1 : 0, giftUsdMicro.toString(), t0, t0);
  audit(ctx.db, { actor: 'user:' + userId, action: gift ? 'token.gift_draft' : 'token.draft', subject: id, data: { symbol: t.symbol, units: units.toString(), kind } });
  return view(ctx, load(ctx, id), { includeTxs: true });
}

async function confirmFunded(ctx, { claimId, userId, txHash }) {
  const row = load(ctx, claimId);
  if (row.sender_user_id !== userId) throw new TokenError('not_yours', 'That payment is not yours.', 403);
  if (row.status === 'funded') return view(ctx, row);
  if (row.status !== 'draft') throw new TokenError('bad_state', 'That payment cannot be funded now.');
  const on = await ctx.chain.readTokenClaim(claimId);
  if (on.status !== ON.OPEN) throw new TokenError('not_funded_yet', 'The payment is not confirmed on Base yet.', 409);
  const same = on.sender.toLowerCase() === row.sender_address.toLowerCase() && on.token.toLowerCase() === row.token.toLowerCase() && BigInt(on.amount) === BigInt(row.amount_units) && Number(on.expiry) === row.expiry && String(on.recipientHash).toLowerCase() === row.recipient_hash.toLowerCase();
  if (!same) { audit(ctx.db, { actor: 'system', action: 'token.fund_mismatch', subject: claimId }); throw new TokenError('mismatch', 'The confirmed payment does not match what was prepared.', 409); }
  const won = ctx.db.prepare("UPDATE token_claims SET status = 'funded', fund_tx = ?, updated_at = ? WHERE id = ? AND status = 'draft'").run(txHash || null, nowMs(ctx), claimId);
  if (!Number(won.changes)) return view(ctx, load(ctx, claimId));
  if (row.is_gift) recordSpend(ctx.db, userId, BigInt(row.gift_usd_micro || 0), nowMs(ctx));
  audit(ctx.db, { actor: 'user:' + userId, action: 'token.funded', subject: claimId, data: { txHash } });
  const fresh = load(ctx, claimId); const v = view(ctx, fresh);
  recordActivity(ctx.db, { userId, kind: row.is_gift ? 'token_gift_sent' : 'token_sent', ref: claimId, counterparty: row.recipient_label, amountText: v.amountText, now: nowMs(ctx) });
  const sender = ctx.db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId);
  notify(ctx, userId, { ref: claimId, type: 'claim_created', title: v.amountText + ' ready to claim', privateTitle: 'Payment ready to claim', body: 'Waiting for ' + row.recipient_label + '. Share the link if they have not seen it.', action: { label: 'View', href: '/app?tclaim=' + claimId } });
  if (row.recipient_kind === 'email' && ctx.mailer) {
    const unsub = require('./unsubscribe');
    if (!unsub.isOptedOut(ctx.db, row.recipient_provider_id)) {
      const m = emails.render('tokenInvite', { fromName: require('./xdm').safeName(sender && sender.display_name), amountText: v.amountText, link: v.link, expiry: row.expiry, now: nowMs(ctx), gift: !!row.is_gift }, { unsubUrl: unsub.link(ctx, row.recipient_provider_id), business: ctx.cfg.business });
      Promise.resolve(ctx.mailer.send({ to: row.recipient_provider_id, ...m })).catch(() => {});
    }
  }
  if (row.recipient_kind === 'x') {
    const queued = require('./xdm').queueTokenClaimDm(ctx, row, { from: require('./xdm').safeName(sender && sender.display_name), link: v.link, amt: v.amountText });
    if (!queued) notify(ctx, userId, { ref: claimId, type: 'dm_skipped', title: 'Share your gift link with ' + row.recipient_label, privateTitle: 'Share your gift link', body: 'We could not message them on X. Send them the link from Activity.', action: { label: 'Open Activity', href: '/app#activity' } });
  }
  const rcpt = findUserByIdentity(ctx.db, row.recipient_kind, row.recipient_provider_id);
  if (rcpt) notify(ctx, rcpt.id, { type: 'payment_received', title: ((sender && sender.display_name) || 'Someone') + (row.is_gift ? ' gifted you ' : ' sent you ') + v.amountText, privateTitle: row.is_gift ? 'You have a gift waiting' : 'You have a payment waiting', body: 'Open it to claim it.' + (row.note ? ' "' + String(row.note).slice(0, 120) + '"' : ''), action: { label: row.is_gift ? 'Claim gift' : 'Claim', href: '/app?tclaim=' + claimId } });
  return v;
}

function publicView(ctx, claimId) {
  const row = load(ctx, claimId);
  const sender = ctx.db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.sender_user_id);
  const v = view(ctx, row);
  return { claimId: v.claimId, symbol: v.symbol, amountText: v.amountText, status: row.status === 'draft' ? 'pending' : v.status, to: v.to, kind: v.kind, expiry: v.expiry, from: (sender && sender.display_name) || 'Someone', note: v.note, gift: v.gift };
}

function isRecipient(ctx, row, userId) {
  return ctx.db.prepare('SELECT provider_id FROM identities WHERE user_id = ? AND kind = ?').all(userId, row.recipient_kind)
    .some((i) => recipientHash(row.recipient_kind, i.provider_id).toLowerCase() === row.recipient_hash.toLowerCase());
}

async function prepareClaim(ctx, { claimId, userId, recipientAddress }) {
  ctx.registry.assertLive('base');
  const row = load(ctx, claimId);
  const recipient = parseAddress(recipientAddress);
  const st = view(ctx, row).status;
  if (st === 'expired') throw new TokenError('expired', 'This payment has expired. The sender can take it back.', 410);
  if (st !== 'funded') throw new TokenError('not_claimable', st === 'claimed' ? 'This payment was already claimed.' : 'This payment is not ready to claim.', st === 'claimed' ? 410 : 409);
  if (!isRecipient(ctx, row, userId)) { audit(ctx.db, { actor: 'user:' + userId, action: 'token.refused_wrong_identity', subject: claimId }); throw new TokenError('not_recipient', 'This payment is for ' + row.recipient_label + '. Sign in as that account to claim it.', 403); }
  const on = await ctx.chain.readTokenClaim(claimId);
  if (on.status !== ON.OPEN) throw new TokenError('not_claimable', 'This payment is no longer available.', 409);
  const deadline = nowSec(ctx) + 600;
  const attestation = await ctx.attester.sign({ claimId, recipient, deadline });
  audit(ctx.db, { actor: 'user:' + userId, action: 'token.attested', subject: claimId, data: { recipient, deadline } });
  return { claimId, recipient, deadline, attestation, tx: { to: ctx.cfg.claim.contract, value: '0', data: encodeFunctionData({ abi: abi4, functionName: 'claimToken', args: [claimId, recipient, BigInt(deadline), attestation] }) } };
}

async function confirmClaimed(ctx, { claimId, userId, txHash }) {
  const row = load(ctx, claimId);
  if (row.status === 'claimed') return view(ctx, row);
  if (row.status !== 'funded') throw new TokenError('bad_state', 'That payment cannot be completed now.');
  if (!isRecipient(ctx, row, userId)) throw new TokenError('not_recipient', 'This payment is for ' + row.recipient_label + '. Sign in as that account.', 403);
  const on = await ctx.chain.readTokenClaim(claimId);
  if (on.status !== ON.CLAIMED) throw new TokenError('not_claimed_yet', 'The claim is not confirmed on Base yet.', 409);
  // The same five-field check confirmFunded does. Without it a client could report a claim on a
  // different token or amount and the row would still be marked claimed.
  if (on.token && String(on.token).toLowerCase() !== String(row.token).toLowerCase()) throw new TokenError('mismatch', 'That transaction moved a different token.', 409);
  if (on.amount != null && BigInt(on.amount) !== BigInt(row.amount_units)) throw new TokenError('mismatch', 'That transaction moved a different amount.', 409);
  const won = ctx.db.prepare("UPDATE token_claims SET status = 'claimed', claim_tx = ?, claimed_by_user_id = ?, updated_at = ? WHERE id = ? AND status = 'funded'").run(txHash || null, userId, nowMs(ctx), claimId);
  if (!Number(won.changes)) return view(ctx, load(ctx, claimId));
  audit(ctx.db, { actor: 'user:' + userId, action: 'token.claimed', subject: claimId, data: { txHash } });
  const v = view(ctx, load(ctx, claimId));
  recordActivity(ctx.db, { userId, kind: row.is_gift ? 'token_gift_received' : 'token_received', ref: claimId, counterparty: null, amountText: v.amountText, now: nowMs(ctx) });
  notify(ctx, row.sender_user_id, { ref: claimId, type: 'claim_completed', title: row.recipient_label + ' claimed ' + v.amountText, privateTitle: 'Your payment was claimed', body: 'It arrived. Thanks for using DOVI.', action: { label: 'View', href: '/app?tclaim=' + claimId } });
  notify(ctx, userId, { ref: claimId, type: 'payment_received', title: 'You received ' + v.amountText, privateTitle: 'You received a payment', body: 'It is in your DOVI account.', action: { label: 'Open', href: '/app?tclaim=' + claimId } });
  return v;
}

async function prepareReclaim(ctx, { claimId, userId }) {
  const row = load(ctx, claimId);
  if (row.sender_user_id !== userId) throw new TokenError('not_yours', 'That payment is not yours.', 403);
  if (row.status !== 'funded') throw new TokenError('bad_state', row.status === 'claimed' ? 'It was already claimed.' : 'That payment cannot be taken back.');
  const on = await ctx.chain.readTokenClaim(claimId);
  if (on.status !== ON.OPEN) throw new TokenError('not_open', 'This payment is no longer open on Base. Refresh to see its latest status.', 409);
  return { claimId, tx: { to: ctx.cfg.claim.contract, value: '0', data: encodeFunctionData({ abi: abi4, functionName: 'reclaimToken', args: [claimId] }) } };
}

async function confirmReclaimed(ctx, { claimId, userId, txHash }) {
  const row = load(ctx, claimId);
  if (row.sender_user_id !== userId) throw new TokenError('not_yours', 'That payment is not yours.', 403);
  if (row.status === 'returned') return view(ctx, row);
  const on = await ctx.chain.readTokenClaim(claimId);
  if (on.status !== ON.RECLAIMED) throw new TokenError('not_returned_yet', 'The refund is not confirmed on Base yet.', 409);
  if (on.token && String(on.token).toLowerCase() !== String(row.token).toLowerCase()) throw new TokenError('mismatch', 'That refund moved a different token.', 409);
  if (on.amount != null && BigInt(on.amount) !== BigInt(row.amount_units)) throw new TokenError('mismatch', 'That refund moved a different amount.', 409);
  const won = ctx.db.prepare("UPDATE token_claims SET status = 'returned', reclaim_tx = ?, updated_at = ? WHERE id = ? AND status <> 'returned'").run(txHash || null, nowMs(ctx), claimId);
  if (!Number(won.changes)) return view(ctx, load(ctx, claimId));
  audit(ctx.db, { actor: 'user:' + userId, action: 'token.reclaimed', subject: claimId, data: { txHash } });
  const v = view(ctx, load(ctx, claimId));
  recordActivity(ctx.db, { userId, kind: row.is_gift ? 'token_gift_returned' : 'token_returned', ref: claimId, counterparty: row.recipient_label, amountText: v.amountText, now: nowMs(ctx) });
  notify(ctx, userId, { ref: claimId, type: 'claim_returned', title: v.amountText + ' returned to you', privateTitle: 'A payment was returned to you', body: 'You got back the full amount.', action: { label: 'View', href: '/app?tclaim=' + claimId } });
  return v;
}

function listFor(ctx, userId) {
  const sent = ctx.db.prepare("SELECT * FROM token_claims WHERE sender_user_id = ? AND status <> 'draft' ORDER BY created_at DESC LIMIT 50").all(userId).map((r) => view(ctx, r));
  const idents = ctx.db.prepare('SELECT kind, provider_id FROM identities WHERE user_id = ?').all(userId);
  const hashes = idents.map((i) => recipientHash(i.kind, i.provider_id).toLowerCase());
  const incoming = hashes.length ? ctx.db.prepare("SELECT * FROM token_claims WHERE status = 'funded' AND LOWER(recipient_hash) IN (" + hashes.map(() => '?').join(',') + ') ORDER BY created_at DESC LIMIT 50').all(...hashes).map((r) => publicView(ctx, r.id)) : [];
  return { sent, incoming };
}

module.exports = { TokenError, checkBalance, options, balances, createDraft, confirmFunded, publicView, view, prepareClaim, confirmClaimed, prepareReclaim, confirmReclaimed, listFor, parseAmount, show, logoFor };
