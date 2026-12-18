'use strict';
const crypto = require('node:crypto');
const { encodeFunctionData } = require('viem');
const { ERC20_ABI } = require('./chain-client');
const { parseAddress } = require('./ids');
const { checkLimits, recordSpend } = require('./limits');
const { getAddress } = require('./identity');
const { resolveRecipient } = require('./auth/resolve');
const { formatUsd } = require('./money');
const { audit } = require('./audit');
const { tx } = require('./db');

class SendError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.name = 'SendError'; this.code = code; this.status = status; }
}

function dropIntent(ctx, id) { try { ctx.db.prepare('DELETE FROM send_intents WHERE id = ?').run(id); } catch { /* the window still drops it */ } }

const TRANSFER_ABI = [{ type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] }];

async function prepareDirect(ctx, { userId, senderAddress, text, amountMicro }) {
  ctx.registry.assertLive('base');
  if (typeof senderAddress !== 'string' || !senderAddress) throw new SendError('no_wallet', 'Your wallet is still connecting. Try again in a moment.');
  const sender = parseAddress(senderAddress);
  const target = await resolveRecipient(ctx, text);
  if (!target.existingUserId) return { mode: 'claim', target: { kind: target.kind, label: target.label } };
  if (target.existingUserId === userId) throw new SendError('self_send', 'You cannot send a payment to yourself.');
  const to = getAddress(ctx.db, target.existingUserId, 'base');
  if (!to) return { mode: 'claim', target: { kind: target.kind, label: target.label } };
  const amount = BigInt(amountMicro);
  const now = ctx.now ? ctx.now() : Date.now();
  const cutoff = now - 30 * 60 * 1000;
  ctx.db.prepare('DELETE FROM send_intents WHERE created_at < ?').run(cutoff);
  /* Write the in-flight row before measuring, so two prepares in the same tick each see the other.
     Check then record was the gap: both reads happened before either write. The row is removed when
     the send settles, and the 30 minute window drops an abandoned one. */
  const intentId = 'si_' + crypto.randomUUID().replace(/-/g, '');
  ctx.db.prepare('INSERT INTO send_intents (id, user_id, to_address, amount_micro, created_at) VALUES (?, ?, ?, ?, ?)').run(intentId, userId, to.toLowerCase(), amount.toString(), now);
  let lim;
  try { lim = checkLimits(ctx.db, ctx.cfg, { userId, amountMicro: amount, now, excludeIntent: intentId }); } catch (e) { dropIntent(ctx, intentId); throw e; }
  if (!lim.ok) { dropIntent(ctx, intentId); throw new SendError(lim.reason, lim.message || 'That amount is not allowed.'); }
  return {
    mode: 'direct',
    target: { kind: target.kind, label: target.label },
    to, amountMicro: amount.toString(), sender,
    tx: { to: ctx.cfg.base.usdc, value: '0', data: encodeFunctionData({ abi: TRANSFER_ABI, functionName: 'transfer', args: [to, amount] }) },
    preview: { lines: [{ label: 'To', value: target.label }, { label: 'They receive', value: formatUsd(amount) }, { label: 'DOVI fee', value: '$0.00' }, { label: 'You pay', value: formatUsd(amount) }], note: 'Sending to someone who already uses DOVI has no DOVI fee.' },
  };
}

async function confirmDirect(ctx, { userId, txHash = null, from = null, to, amountMicro, label, note = null, notBeforeMs = null }) {
  const cleanNote = note ? String(note).replace(/[\u2014\u2013\u00b7]/g, ',').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  const amount = BigInt(amountMicro);
  let hash = txHash;
  const isUsed = (h) => !!ctx.db.prepare('SELECT 1 FROM consumed_transfers WHERE tx_hash = ?').get(String(h).toLowerCase());
  if (hash) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash))) throw new SendError('bad_tx', 'That transaction id is not valid.');
    const t = await ctx.chain.getTransfer(hash);
    if (!t || t.status !== 'success') throw new SendError('not_confirmed', 'The transfer is not confirmed on Base yet.', 409);
    const mine = getAddress(ctx.db, userId, 'base');
    if (!mine) throw new SendError('no_wallet', 'Your wallet address is not set up yet.', 409);
    const match = (t.transfers || []).find((x) => x.token.toLowerCase() === ctx.cfg.base.usdc.toLowerCase() && x.from.toLowerCase() === mine.toLowerCase() && x.to.toLowerCase() === to.toLowerCase() && BigInt(x.value) === amount);
    if (!match) throw new SendError('mismatch', 'That transaction does not match this payment.', 409);
  } else {
    if (!from) throw new SendError('bad_request', 'Missing sender address.');
    const mine = getAddress(ctx.db, userId, 'base');
    if (!mine || mine.toLowerCase() !== String(from).toLowerCase()) throw new SendError('not_yours', 'That transfer did not come from your wallet.', 403);
    const found = await ctx.chain.findTransfer({ from: parseAddress(from), to, value: amount, notBeforeMs, isUsed });
    if (!found) throw new SendError('not_confirmed', 'The transfer is not confirmed on Base yet.', 409);
    hash = found.txHash;
  }
  const dup = ctx.db.prepare("SELECT 1 FROM activity WHERE kind = 'send' AND ref = ? AND user_id = ?").get(hash, userId);
  if (dup) return { ok: true, duplicate: true, txHash: hash };
  const hashLower = String(hash).toLowerCase();
  const sendRef = String(userId) + ':' + hashLower;
  const consumed = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
  if (consumed) {
    if (consumed.kind === 'send' && consumed.ref === sendRef) return { ok: true, duplicate: true, txHash: hash };
    throw new SendError('mismatch', 'That transaction already settled another operation.', 409);
  }
  const now = ctx.now ? ctx.now() : Date.now();
  let duplicate = false;
  tx(ctx.db, () => {
    ctx.db.prepare('DELETE FROM send_intents WHERE user_id = ? AND amount_micro = ? AND lower(to_address) = lower(?)').run(userId, amount.toString(), String(to || ''));
    const ins = ctx.db.prepare('INSERT OR IGNORE INTO consumed_transfers (tx_hash, kind, ref, created_at) VALUES (?, ?, ?, ?)').run(hashLower, 'send', sendRef, now);
    if (!Number(ins.changes)) {
      const again = ctx.db.prepare("SELECT 1 FROM activity WHERE kind = 'send' AND ref = ? AND user_id = ?").get(hash, userId);
      if (again) { duplicate = true; return; }
      throw new SendError('mismatch', 'That transaction already settled another operation.', 409);
    }
    recordSpend(ctx.db, userId, amount, now);
    ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(userId, 'send', hash, label || null, amount.toString(), 'done', now);
    const rcpt = ctx.db.prepare('SELECT user_id FROM addresses WHERE chain = ? AND lower(address) = lower(?)').get('base', to);
    if (rcpt) {
      require('./requests').settlePaid(ctx, { payerUserId: userId, requesterUserId: rcpt.user_id, amountMicro: amount });
      // The receiver is told who paid, by the name their sender uses everywhere else.
      const payer = ctx.db.prepare('SELECT display_name FROM users WHERE id = ?').get(userId);
      const from = (payer && payer.display_name) || 'a DOVI account';
      ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(rcpt.user_id, 'receive', hash, from, amount.toString(), 'done', now);
      const rcptBody = cleanNote ? 'Note: "' + cleanNote + '". It is in your DOVI account.' : 'It is in your DOVI account.';
      if (ctx.notify) ctx.notify(rcpt.user_id, { ref: hash, type: 'payment_received', title: 'You received ' + formatUsd(amount) + ' from ' + from, privateTitle: 'You received a payment', body: rcptBody, amountMicro: amount.toString(), action: { label: 'View', href: '/app#activity' } });
    }
    if (ctx.notify) ctx.notify(userId, { type: 'send_confirmed', title: 'Sent ' + formatUsd(amount) + (label ? ' to ' + label : ''), privateTitle: 'Your payment was sent', body: cleanNote ? 'Note: "' + cleanNote + '". Settled on Base.' : 'It settled on Base.', amountMicro: amount.toString(), action: { label: 'View', href: '/app#activity' } });
    audit(ctx.db, { actor: 'user:' + userId, action: 'send.direct', subject: hash, data: { amount, to, ...(cleanNote ? { note: cleanNote } : {}) } });
  });
  if (duplicate) return { ok: true, duplicate: true, txHash: hash };
  return { ok: true, txHash: hash };
}

module.exports = { SendError, prepareDirect, confirmDirect };
