'use strict';
/* NEAR Intents rail: quote a multi-chain deposit or withdrawal, then follow the provider status. */
const { randomBytes } = require('node:crypto');
const { encodeFunctionData } = require('viem');
const TRANSFER_ABI = [{ type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] }];
const { getAddress } = require('./identity');

class IntentsError extends Error {
  constructor(code, message, http = 400) { super(message); this.name = 'IntentsError'; this.code = code; this.http = http; }
}

const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newId = () => 'i_' + randomBytes(6).toString('hex');

const SUPPORTED = {
  base: { name: 'Base', kind: 'evm', decimals: 6, native: true },
  robinhood: { name: 'Robinhood Chain', kind: 'evm', decimals: 6, symbol: 'USDG' },
  solana: { name: 'Solana', kind: 'solana', decimals: 6 },
  near: { name: 'NEAR', kind: 'near', decimals: 6 },
  arbitrum: { name: 'Arbitrum', kind: 'evm', decimals: 6 },
  ethereum: { name: 'Ethereum', kind: 'evm', decimals: 6 },
  polygon: { name: 'Polygon', kind: 'evm', decimals: 6 },
  optimism: { name: 'Optimism', kind: 'evm', decimals: 6 },
};

const DAY_MICRO = 500000000n;        // 500 USD
const NEW_ACCOUNT_DAY_MICRO = 100000000n; // 100 USD under seven days
const WITHDRAW_FEE_BPS = 50;         // 0.5 percent
const WITHDRAW_FEE_MIN = 100000n;    // 0.10 USD
const NEW_ACCOUNT_MS = 7 * 24 * 60 * 60 * 1000;

/* fallbacks used only until /v0/tokens has been cached */
const FALLBACK_ASSET = {
  base: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
  solana: 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near',
  near: 'nep141:17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
  arbitrum: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
  ethereum: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
  polygon: 'nep141:pol-0x3c499c542cef5e3811e1192ce70d8cc03d5c3359.omdep.near',
  optimism: 'nep245:v2_1.omni.hot.tg:10_A2ewyUyDp6qsue1jqZsGypkCxRJ',
};

const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const SOL_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const NEAR_RE = /^[a-z0-9][a-z0-9._-]{1,62}$/;

const STATUS_MAP = {
  PENDING_DEPOSIT: 'quoted',
  KNOWN_DEPOSIT_TX: 'pending',
  PROCESSING: 'processing',
  SUCCESS: 'success',
  INCOMPLETE_DEPOSIT: 'incomplete',
  REFUNDED: 'refunded',
  FAILED: 'failed',
};

function enabled(ctx) { return String((ctx.env && ctx.env.DOVI_INTENTS) || '') === '1'; }
function client(ctx) { return ctx.oneclick || null; }

function assertEnabled(ctx) {
  if (!enabled(ctx)) throw new IntentsError('disabled', 'Cross-chain deposits and withdrawals are not switched on yet.', 409);
  if (!client(ctx)) throw new IntentsError('unavailable', 'The intents rail is not connected.', 503);
}

function assetFor(ctx, chain) {
  const spec = SUPPORTED[chain];
  const symbol = (spec && spec.symbol) || 'USDC';
  const c = client(ctx);
  if (c && typeof c.findAsset === 'function') {
    const found = c.findAsset(chain, symbol);
    if (found) return found;
  }
  return FALLBACK_ASSET[chain] || null;
}

function feeFor(amountMicro) {
  const raw = (BigInt(amountMicro) * BigInt(WITHDRAW_FEE_BPS)) / 10000n;
  return raw < WITHDRAW_FEE_MIN ? WITHDRAW_FEE_MIN : raw;
}

/* daily cap, lower for an account younger than seven days */
function dailyCap(ctx, userId) {
  let created = 0;
  try {
    const row = ctx.db.prepare('SELECT created_at FROM users WHERE id = ?').get(String(userId));
    created = row ? Number(row.created_at) : 0;
  } catch { created = 0; }
  const fresh = created && (nowMs(ctx) - created) < NEW_ACCOUNT_MS;
  return fresh ? NEW_ACCOUNT_DAY_MICRO : DAY_MICRO;
}

function spentToday(ctx, userId) {
  const since = nowMs(ctx) - 24 * 60 * 60 * 1000;
  try {
    const row = ctx.db.prepare("SELECT COALESCE(SUM(CAST(amount_in AS INTEGER)), 0) AS s FROM intents_quotes WHERE user_id = ? AND created_at >= ?").get(String(userId), since);
    return BigInt((row && row.s) || 0);
  } catch { return 0n; }
}

function assertWithinLimit(ctx, userId, amountMicro) {
  const cap = dailyCap(ctx, userId);
  if (spentToday(ctx, userId) + BigInt(amountMicro) > cap) {
    throw new IntentsError('over_limit', 'That is over the daily limit of $' + (Number(cap) / 1e6).toFixed(0) + '. Try a smaller amount.', 409);
  }
}

function validateAddress(chain, raw) {
  const addr = String(raw || '').trim();
  const spec = SUPPORTED[chain];
  if (!spec) throw new IntentsError('bad_chain', 'That network is not supported yet.');
  if (spec.kind === 'evm' && !EVM_RE.test(addr)) throw new IntentsError('bad_address', 'Enter a 0x address on ' + spec.name + '.');
  if (spec.kind === 'solana' && !SOL_RE.test(addr)) throw new IntentsError('bad_address', 'Enter a Solana address.');
  if (spec.kind === 'near' && !NEAR_RE.test(addr)) throw new IntentsError('bad_address', 'Enter a NEAR account.');
  return addr;
}

function options(ctx) {
  const out = Object.entries(SUPPORTED).map(([id, s]) => ({
    id, name: s.name, kind: s.kind, decimals: s.decimals,
    assetId: assetFor(ctx, id), enabled: enabled(ctx),
  }));
  return { enabled: enabled(ctx), chains: out };
}

function quoteBody(ctx, { originAsset, destinationAsset, amountMicro, refundTo, refundType = 'ORIGIN_CHAIN', recipient, deadline }) {
  return {
    dry: false,
    swapType: 'EXACT_INPUT',
    slippageTolerance: 100,
    originAsset,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset,
    amount: BigInt(amountMicro).toString(),
    refundTo,
    refundType,
    recipient,
    recipientType: 'DESTINATION_CHAIN',
    deadline,
  };
}

function store(ctx, row) {
  ctx.db.prepare('INSERT INTO intents_quotes (id, user_id, direction, chain, origin_asset, destination_asset, amount_in, expected_out, deposit_address, deposit_memo, refund_to, recipient, status, status_at, deadline, tx_hash, quote_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(row.id, String(row.user_id), row.direction, row.chain, row.origin_asset, row.destination_asset, row.amount_in,
      row.expected_out, row.deposit_address, row.deposit_memo, row.refund_to, row.recipient, row.status,
      row.status_at, row.deadline, null, row.quote_json, row.created_at, row.updated_at);
  return row.id;
}

async function resolveAsset(ctx, chain) {
  const c = client(ctx);
  const direct = assetFor(ctx, chain);
  if (direct) return direct;
  if (c && typeof c.tokens === 'function') {
    try { await c.tokens(); } catch { /* fallback stands */ }
    return assetFor(ctx, chain);
  }
  return null;
}

function view(row) {
  let q = {};
  try { q = row.quote_json ? JSON.parse(row.quote_json) : {}; } catch { q = {}; }
  const outAmt = row.expected_out || q.amountOut || null;
  return {
    id: row.id,
    direction: row.direction,
    chain: row.chain,
    status: row.status,
    depositAddress: row.deposit_address,
    depositMemo: row.deposit_memo || null,
    amountIn: row.amount_in,
    expectedOut: outAmt,
    refundTo: row.refund_to,
    recipient: row.recipient,
    deadline: row.deadline,
    txHash: row.tx_hash,
    timeEstimate: q.timeEstimate || null,
    fee: '0',
    receive: row.direction === 'withdraw' ? (outAmt ? String(outAmt) : null) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function quoteDeposit(ctx, { userId, chain, amountMicro }) {
  assertEnabled(ctx);
  const spec = SUPPORTED[chain];
  if (!spec) throw new IntentsError('bad_chain', 'That network is not supported yet.');
  const amount = BigInt(amountMicro);
  if (amount <= 0n) throw new IntentsError('bad_amount', 'Enter an amount to deposit.');
  if (spec.native) throw new IntentsError('native_chain', 'Base is already your DOVI account. Send USDC straight to your address.');
  assertWithinLimit(ctx, userId, amount);
  const account = getAddress(ctx.db, userId, 'base');
  if (!account) throw new IntentsError('no_wallet', 'Your DOVI wallet is still being created. Try again in a moment.', 409);
  const originAsset = await resolveAsset(ctx, chain);
  const destinationAsset = await resolveAsset(ctx, 'base');
  if (!originAsset || !destinationAsset) throw new IntentsError('unavailable', 'That route is not priced right now.', 503);
  const deadline = new Date(nowMs(ctx) + 30 * 60 * 1000).toISOString();
  // Non-EVM origin chains (Solana, NEAR) cannot refund to a 0x EVM address on ORIGIN_CHAIN;
  // NEAR 1-Click accepts 0x addresses cleanly under refundType: 'INTENTS'.
  const refundType = spec.kind === 'evm' ? 'ORIGIN_CHAIN' : 'INTENTS';
  const refundTo = refundType === 'INTENTS' ? account.toLowerCase() : account;
  const body = quoteBody(ctx, { originAsset, destinationAsset, amountMicro: amount, refundTo, refundType, recipient: account, deadline });
  let res;
  try { res = await client(ctx).quote(body); }
  catch (e) { throw new IntentsError('quote_failed', (e && e.message) || 'Could not quote that deposit right now.', 502); }
  const q = (res && res.quote) || res || {};
  if (!q.depositAddress) throw new IntentsError('no_quote', 'The rail did not return a deposit address. Try again.', 502);
  const t = nowMs(ctx);
  const row = {
    id: newId(), user_id: userId, direction: 'deposit', chain,
    origin_asset: originAsset, destination_asset: destinationAsset,
    amount_in: String(q.amountIn || amount), expected_out: q.amountOut ? String(q.amountOut) : null,
    deposit_address: String(q.depositAddress), deposit_memo: q.depositMemo || null,
    refund_to: account, recipient: account, status: 'quoted', status_at: t,
    deadline: q.deadline || deadline, quote_json: JSON.stringify({ amountOut: q.amountOut, amountIn: q.amountIn, timeEstimate: q.timeEstimate, feeUsd: q.feeUsd, deadline: q.deadline || deadline }),
    created_at: t, updated_at: t,
  };
  store(ctx, row);
  audit(ctx, userId, row);
  return view(row);
}

async function quoteWithdraw(ctx, { userId, chain, to, amountMicro }) {
  assertEnabled(ctx);
  const spec = SUPPORTED[chain];
  if (!spec) throw new IntentsError('bad_chain', 'That network is not supported yet.');
  const recipient = validateAddress(chain, to);
  const amount = BigInt(amountMicro);
  if (amount <= 0n) throw new IntentsError('bad_amount', 'Enter an amount to withdraw.');
  assertWithinLimit(ctx, userId, amount);
  const account = getAddress(ctx.db, userId, 'base');
  if (!account) throw new IntentsError('no_wallet', 'Your DOVI wallet is still being created. Try again in a moment.', 409);
  const originAsset = await resolveAsset(ctx, 'base');
  const destinationAsset = await resolveAsset(ctx, chain);
  if (!originAsset || !destinationAsset) throw new IntentsError('unavailable', 'That route is not priced right now.', 503);
  const deadline = new Date(nowMs(ctx) + 30 * 60 * 1000).toISOString();
  const body = quoteBody(ctx, { originAsset, destinationAsset, amountMicro: amount, refundTo: account, recipient, deadline });
  let res;
  try { res = await client(ctx).quote(body); }
  catch (e) { throw new IntentsError('quote_failed', (e && e.message) || 'Could not quote that withdrawal right now.', 502); }
  const q = (res && res.quote) || res || {};
  if (!q.depositAddress) throw new IntentsError('no_quote', 'The rail did not return a deposit address. Try again.', 502);
  const t = nowMs(ctx);
  const row = {
    id: newId(), user_id: userId, direction: 'withdraw', chain,
    origin_asset: originAsset, destination_asset: destinationAsset,
    amount_in: String(q.amountIn || amount), expected_out: q.amountOut ? String(q.amountOut) : null,
    deposit_address: String(q.depositAddress), deposit_memo: q.depositMemo || null,
    refund_to: account, recipient, status: 'quoted', status_at: t,
    deadline: q.deadline || deadline, quote_json: JSON.stringify({ amountOut: q.amountOut, amountIn: q.amountIn, timeEstimate: q.timeEstimate, feeUsd: q.feeUsd, deadline: q.deadline || deadline }),
    created_at: t, updated_at: t,
  };
  store(ctx, row);
  audit(ctx, userId, row);
  const out = view(row);
  out.tx = { to: ctx.cfg.base.usdc, value: '0', data: encodeFunctionData({ abi: TRANSFER_ABI, functionName: 'transfer', args: [row.deposit_address, amount] }) };
  return out;
}

function audit(ctx, userId, row) {
  try {
    const { audit: write } = require('./audit');
    write(ctx.db, { actor: 'user:' + userId, action: 'intents.' + row.direction, subject: row.id, data: { chain: row.chain, amount: row.amount_in } });
  } catch { /* audit must not block a quote */ }
}

async function submit(ctx, { userId, id, txHash }) {
  assertEnabled(ctx);
  const row = own(ctx, userId, id);
  if (row.direction !== 'deposit') throw new IntentsError('bad_direction', 'Only a deposit can submit a source transaction.');
  const spec = SUPPORTED[row.chain] || { kind: 'evm' };
  const h = String(txHash || '').trim();
  const okHash = spec.kind === 'evm'
    ? /^0x[0-9a-fA-F]{64}$/.test(h)
    : /^[1-9A-HJ-NP-Za-km-z]{32,128}$/.test(h);
  if (!okHash) throw new IntentsError('bad_tx', 'Enter the transaction hash from the sending wallet.');
  if (row.tx_hash) return view(row);
  try { await client(ctx).submit(txHash, row.deposit_address); } catch { /* detection still happens by polling */ }
  ctx.db.prepare('UPDATE intents_quotes SET tx_hash = ?, updated_at = ? WHERE id = ?').run(String(txHash), nowMs(ctx), id);
  return view(own(ctx, userId, id));
}

function own(ctx, userId, id) {
  const row = ctx.db.prepare('SELECT * FROM intents_quotes WHERE id = ?').get(id);
  if (!row || String(row.user_id) !== String(userId)) throw new IntentsError('not_found', 'That quote was not found.', 404);
  return row;
}

function get(ctx, { userId, id }) { return view(own(ctx, userId, id)); }

function list(ctx, userId, limit = 20) {
  const rows = ctx.db.prepare('SELECT * FROM intents_quotes WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(String(userId), Math.min(50, Number(limit) || 20));
  return rows.map(view);
}

const INTENT_DONE = new Set(['success', 'failed', 'refunded', 'incomplete', 'expired']);

function intentNotice(row, next) {
  const chain = (SUPPORTED[row.chain] && SUPPORTED[row.chain].name) || 'another chain';
  const deposit = row.direction !== 'withdraw';
  const titles = {
    success: deposit ? 'Money from ' + chain + ' arrived' : 'Withdrawal to ' + chain + ' completed',
    failed: deposit ? 'A ' + chain + ' deposit did not arrive' : 'A withdrawal to ' + chain + ' did not complete',
    refunded: deposit ? 'A ' + chain + ' deposit was refunded' : 'A withdrawal to ' + chain + ' was refunded',
    incomplete: 'A ' + chain + ' deposit is incomplete',
    expired: 'A ' + chain + ' quote expired',
  };
  const bodies = {
    success: deposit ? 'It is in your DOVI account.' : 'It is on its way.',
    failed: 'Nothing else was moved. You can try again from Activity.',
    refunded: 'The money was sent back.',
    incomplete: 'The amount that arrived did not match the quote.',
    expired: 'Start a new one if you still want to move the money.',
  };
  return {
    type: 'intent_updated', ref: row.id,
    title: titles[next] || (deposit ? 'A deposit was updated' : 'A withdrawal was updated'),
    privateTitle: deposit ? 'A deposit was updated' : 'A withdrawal was updated',
    body: bodies[next] || 'Open Activity for the latest status.',
    action: { label: 'View', href: '/app#activity' },
  };
}

function tellIntent(ctx, row, next) {
  if (!ctx.notify || !INTENT_DONE.has(next)) return;
  try { ctx.notify(row.user_id, intentNotice(row, next)); } catch { /* notifications must not break polling */ }
}

function applyStatus(ctx, row, providerStatus, payload) {
  const next = STATUS_MAP[providerStatus] || null;
  if (!next || next === row.status) return false;
  const t = nowMs(ctx);
  const expected = payload && payload.amountOut ? String(payload.amountOut) : row.expected_out;
  const upd = ctx.db.prepare('UPDATE intents_quotes SET status = ?, status_at = ?, expected_out = ?, updated_at = ? WHERE id = ? AND status <> ?')
    .run(next, t, expected, t, row.id, 'success');
  ctx.db.prepare('INSERT OR IGNORE INTO intents_events (quote_id, status, payload, at) VALUES (?, ?, ?, ?)')
    .run(row.id, next, JSON.stringify(payload || {}), t);
  if (Number(upd.changes)) tellIntent(ctx, row, next);
  return true;
}

async function tick(ctx, { limit = 40 } = {}) {
  if (!enabled(ctx) || !client(ctx)) return 0;
  const t = nowMs(ctx);
  const rows = ctx.db.prepare("SELECT * FROM intents_quotes WHERE status IN ('quoted','pending','processing') AND updated_at <= ? ORDER BY updated_at ASC LIMIT ?").all(t - 4000, limit);
  let changed = 0;
  for (const row of rows) {
    const deadline = row.deadline ? Date.parse(row.deadline) : 0;
    if (deadline && t > deadline + 60 * 60 * 1000) {
      const upd = ctx.db.prepare("UPDATE intents_quotes SET status = 'expired', status_at = ?, updated_at = ? WHERE id = ? AND status <> 'expired'").run(t, t, row.id);
      ctx.db.prepare('INSERT OR IGNORE INTO intents_events (quote_id, status, payload, at) VALUES (?, ?, ?, ?)').run(row.id, 'expired', '{}', t);
      if (Number(upd.changes)) tellIntent(ctx, row, 'expired');
      changed++;
      continue;
    }
    let s;
    try { s = await client(ctx).status(row.deposit_address); } catch { continue; }
    const provider = String((s && (s.status || s.state)) || '').toUpperCase();
    if (applyStatus(ctx, row, provider, s)) changed++;
  }
  return changed;
}

module.exports = {
  IntentsError, SUPPORTED, STATUS_MAP, enabled, options, assetFor, validateAddress,
  quoteDeposit, quoteWithdraw, submit, get, list, tick, view,
};
