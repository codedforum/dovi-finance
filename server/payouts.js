'use strict';
/* Bank batch payouts: one USDC transfer from the sender funds a run of bank transfers.
   Each item resolves, disburses and settles on its own, and an item the bank rejects sends
   that item's USDC back to the sender. */

const { randomBytes } = require('node:crypto');
const { encodeFunctionData, getAddress } = require('viem');
const naira = require('./naira');
const ledger = require('./ledger');
const { getAddress: userAddress } = require('./identity');
const { formatUsd } = require('./money');
const { audit } = require('./audit');
const { bankName } = require('./banks');
const { tx } = require('./db');

class PayoutError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'PayoutError';
    this.code = code;
    this.status = status;
  }
}

const MAX_ITEMS = 100;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newRunId = () => 'pr_' + randomBytes(8).toString('hex');
const TRANSFER_ABI = [{ type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] }];
const OPEN = new Set(['draft', 'processing']);
const DONE = new Set(['paid', 'partial', 'needs_attention']);

function cleanText(value, max = 80) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function parseItems(raw) {
  if (!Array.isArray(raw) || !raw.length) throw new PayoutError('no_items', 'Add at least one person to pay.');
  if (raw.length > MAX_ITEMS) throw new PayoutError('too_many_items', 'A payout run can hold up to ' + MAX_ITEMS + ' people.');
  return raw.map((item, i) => {
    const bankCode = String(item.bankCode || item.bank_code || '');
    const name = bankName(bankCode);
    if (!name) throw new PayoutError('bad_bank', 'Row ' + (i + 1) + ' needs a bank.');
    const account = String(item.accountNumber || item.account_number || '').replace(/\s/g, '');
    if (!/^\d{10}$/.test(account)) throw new PayoutError('bad_account', 'Row ' + (i + 1) + ' needs a 10 digit account number.');
    let kobo;
    try { kobo = naira.parseNgn(item.amountNgn == null ? item.amount : item.amountNgn); } catch { throw new PayoutError('bad_amount', 'Row ' + (i + 1) + ' needs an amount in naira.'); }
    if (kobo < naira.MIN_KOBO) throw new PayoutError('bad_amount', 'Row ' + (i + 1) + ' is below the ' + naira.ngnText(naira.MIN_KOBO).replace('.00', '') + ' minimum.');
    return { bankCode, bankName: name, accountNumber: account, accountName: cleanText(item.accountName || item.account_name || '', 80), amountKobo: kobo };
  });
}

function shareMicro(totalMicro, itemKobo, totalKobo, isLast, carried) {
  const total = BigInt(totalMicro); const kobo = BigInt(itemKobo); const all = BigInt(totalKobo);
  if (isLast) return total - carried;
  return (total * kobo) / all;
}

async function resolveNames(ctx, items) {
  const out = [];
  for (const item of items) {
    let name = item.accountName;
    let found = false;
    try {
      const r = await naira.resolveAccount(ctx, { bankCode: item.bankCode, accountNumber: item.accountNumber });
      if (r.found && r.accountName) { name = r.accountName; found = true; }
    } catch { /* a lookup failure does not block a run, the typed name is used */ }
    if (!found && !/^[\p{L} .,'-]{2,80}$/u.test(name) && !naira.rail(ctx).simulated) {
      throw new PayoutError('bad_name', 'Row with account ending ' + item.accountNumber.slice(-4) + ' needs an account name.');
    }
    out.push({ ...item, accountName: name || 'Account ending ' + item.accountNumber.slice(-4), resolved: found });
  }
  return out;
}

async function createRun(ctx, { userId, title, items, idempotencyKey = null, lockHours = null }) {
  if (!userId) throw new PayoutError('unauthorized', 'User authentication required.', 401);
  const r = naira.rail(ctx);
  if (!r) throw new PayoutError('unavailable', 'Naira payouts are not switched on yet.', 409);
  if (!ctx.executor) throw new PayoutError('executor_unavailable', 'The payout signer is offline.', 503);
  const from = userAddress(ctx.db, userId, 'base');
  if (!from) throw new PayoutError('no_wallet', 'Your wallet is still being created. Try again in a moment.', 409);

  const key = idempotencyKey ? cleanText(idempotencyKey, 80) : null;
  if (key) {
    const existing = ctx.db.prepare('SELECT id FROM payout_runs WHERE user_id = ? AND idempotency_key = ?').get(userId, key);
    if (existing) return detail(ctx, { runId: existing.id, userId });
  }

  const parsed = parseItems(items);
  const named = await resolveNames(ctx, parsed);
  const totalKobo = named.reduce((a, i) => a + i.amountKobo, 0n);
  const biggest = named.reduce((a, i) => (i.amountKobo > a ? i.amountKobo : a), 0n);
  try { require('./limits').checkFiatPayoutAccess(ctx.db, ctx.env, userId, totalKobo); }
  catch (e) { throw new PayoutError(e.code || 'kyc_required', e.message || 'Verification required for bank payouts.', e.status || 403); }
  const env = ctx.env || {};
  if (env.DOVI_PAYOUT_MAX_ITEM_KOBO && /^\d+$/.test(String(env.DOVI_PAYOUT_MAX_ITEM_KOBO)) && biggest > BigInt(env.DOVI_PAYOUT_MAX_ITEM_KOBO)) {
    throw new PayoutError('above_item_cap', 'Each transfer in a run can be at most ' + naira.ngnText(BigInt(env.DOVI_PAYOUT_MAX_ITEM_KOBO)) + '.', 409);
  }
  if (env.DOVI_PAYOUT_MAX_RUN_KOBO && /^\d+$/.test(String(env.DOVI_PAYOUT_MAX_RUN_KOBO)) && totalKobo > BigInt(env.DOVI_PAYOUT_MAX_RUN_KOBO)) {
    throw new PayoutError('above_run_cap', 'A payout run can move at most ' + naira.ngnText(BigInt(env.DOVI_PAYOUT_MAX_RUN_KOBO)) + '.', 409);
  }
  const payoutFeeBpsRaw = env.DOVI_PAYOUT_FEE_BPS && /^\d+$/.test(String(env.DOVI_PAYOUT_FEE_BPS)) ? Number(env.DOVI_PAYOUT_FEE_BPS) : naira.FEE_BPS;
  const payoutFeeBps = Math.min(150, Math.max(0, payoutFeeBpsRaw));
  try { await require('./rails').checkLimits(ctx, { totalKobo, itemKobo: biggest, userId }); }
  catch (e) { throw new PayoutError(e.code || 'rail_limits', e.message || 'That run is outside the rail limits.', e.status || 409); }
  const q = await naira.quoteSellFromNgn(ctx, totalKobo, payoutFeeBps);
  if (q.usdcMicro < naira.MIN_USDC_MICRO) throw new PayoutError('below_minimum', 'The run must be at least ' + formatUsd(naira.MIN_USDC_MICRO) + '.');
  const totalMicro = q.usdcMicro;

  const prov = naira.payoutProvider(ctx) || r.provider;
  const railId = prov ? (prov.id || r.id) : r.id;
  const runId = newRunId();
  const t = nowMs(ctx);
  const deposit = getAddress(await ctx.executor.address());
  const cleanTitle = cleanText(title || 'Payout run', 60) || 'Payout run';

  ctx.db.exec('BEGIN IMMEDIATE');
  let itemsOut = [];
  try {
    ctx.db.prepare(`
      INSERT INTO payout_runs (id, user_id, title, rail, status, total_ngn_kobo, total_usdc_micro, rate_milli, fee_bps, deposit_address, item_count, idempotency_key, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(runId, userId, cleanTitle, railId, totalKobo.toString(), totalMicro.toString(), q.rateMilli.toString(), payoutFeeBps, deposit, named.length, key, t, t);

    const ins = ctx.db.prepare(`
      INSERT INTO payout_run_items (run_id, position, bank_code, bank_name, account_number, account_name, name_resolved, amount_ngn_kobo, usdc_micro, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `);
    let carried = 0n;
    named.forEach((item, idx) => {
      const micro = shareMicro(totalMicro, item.amountKobo, totalKobo, idx === named.length - 1, carried);
      carried += micro;
      ins.run(runId, idx, item.bankCode, item.bankName, item.accountNumber, item.accountName, item.resolved ? 1 : 0, item.amountKobo.toString(), micro.toString(), t, t);
    });
    ctx.db.exec('COMMIT');
  } catch (e) {
    ctx.db.exec('ROLLBACK');
    throw e;
  }

  audit(ctx.db, { actor: 'user:' + userId, action: 'payout.run_created', subject: runId, data: { items: named.length, usdcMicro: totalMicro.toString() } });

  const view = detail(ctx, { runId, userId });
  return {
    ...view,
    tx: { to: ctx.cfg.base.usdc, value: '0', data: encodeFunctionData({ abi: TRANSFER_ABI, functionName: 'transfer', args: [deposit, totalMicro] }) },
    preview: {
      lines: [
        { label: 'People paid', value: String(named.length) },
        { label: 'You send', value: formatUsd(totalMicro) },
        { label: 'Rate', value: 'NGN ' + (Number(q.rateMilli) / 1000).toFixed(2) + ' per $1' },
        { label: 'Fee', value: (payoutFeeBps / 100).toFixed(1) + '%' },
        { label: 'Total in naira', value: naira.ngnText(totalKobo) },
      ],
      note: r.simulated ? 'Test mode: no real naira moves. The run is simulated end to end.' : 'Each person is paid to their own bank account. An account the bank rejects is sent back to you in USDC.',
    },
  };
}

function runRow(ctx, runId, userId) {
  const run = ctx.db.prepare('SELECT * FROM payout_runs WHERE id = ? AND user_id = ?').get(runId, userId);
  if (!run) throw new PayoutError('not_found', 'That payout run was not found.', 404);
  return run;
}

function itemRows(ctx, runId) {
  return ctx.db.prepare('SELECT * FROM payout_run_items WHERE run_id = ? ORDER BY position').all(runId);
}

function detail(ctx, { runId, userId }) {
  const run = runRow(ctx, runId, userId);
  const items = itemRows(ctx, run.id).map((i) => ({
    position: i.position, bankName: i.bank_name, bankCode: i.bank_code, last4: i.account_number.slice(-4),
    accountName: i.account_name, nameResolved: !!i.name_resolved, amountNgnKobo: i.amount_ngn_kobo, amountNgnText: naira.ngnText(BigInt(i.amount_ngn_kobo)),
    usdcMicro: i.usdc_micro, status: i.status, detail: i.detail || null, paidAt: i.paid_at || null,
  }));
  const counts = items.reduce((a, i) => { a[i.status] = (a[i.status] || 0) + 1; return a; }, {});
  return {
    run: {
      id: run.id, title: run.title, status: run.status, rail: run.rail,
      totalNgnKobo: run.total_ngn_kobo, totalNgnText: naira.ngnText(BigInt(run.total_ngn_kobo)),
      totalUsdcMicro: run.total_usdc_micro, rateMilli: run.rate_milli, feeBps: run.fee_bps,
      itemCount: run.item_count, txHash: run.tx_hash || null, detail: run.detail || null,
      createdAt: run.created_at, updatedAt: run.updated_at,
    },
    items,
    counts,
  };
}

function list(ctx, userId) {
  const rows = ctx.db.prepare(`
    SELECT r.*, (SELECT COUNT(*) FROM payout_run_items i WHERE i.run_id = r.id AND i.status = 'paid') AS paid_count
    FROM payout_runs r WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 40
  `).all(userId);
  return rows.map((r) => ({
    id: r.id, title: r.title, status: r.status, itemCount: r.item_count, paidCount: Number(r.paid_count),
    totalNgnKobo: r.total_ngn_kobo, totalNgnText: naira.ngnText(BigInt(r.total_ngn_kobo)),
    totalUsdcMicro: r.total_usdc_micro, createdAt: r.created_at, updatedAt: r.updated_at,
  }));
}

function setRun(ctx, runId, status, detailText = null) {
  ctx.db.prepare('UPDATE payout_runs SET status = ?, detail = ?, updated_at = ? WHERE id = ?').run(status, detailText, nowMs(ctx), runId);
}

function setItem(ctx, itemId, status, { detail: detailText = null, providerRef = null, paidAt = null } = {}) {
  const cols = ['status = ?', 'detail = ?', 'updated_at = ?'];
  const args = [status, detailText, nowMs(ctx)];
  if (providerRef != null) { cols.push('provider_ref = ?'); args.push(providerRef); }
  if (paidAt != null) { cols.push('paid_at = ?'); args.push(paidAt); }
  ctx.db.prepare('UPDATE payout_run_items SET ' + cols.join(', ') + ' WHERE id = ?').run(...args, itemId);
}

async function refundItem(ctx, run, item) {
  const won = ctx.db.prepare("UPDATE payout_run_items SET status = 'refunding', updated_at = ? WHERE id = ? AND status IN ('disbursing','needs_attention')").run(nowMs(ctx), item.id);
  if (!Number(won.changes)) return null;
  const to = userAddress(ctx.db, run.user_id, 'base');
  try {
    const t = await ctx.executor.sendUsdc({ to, amountMicro: BigInt(item.usdc_micro) });
    setItem(ctx, item.id, 'refunded', { detail: item.detail || 'refunded', providerRef: t.txHash });
    ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(run.user_id, 'topup', t.txHash, 'a returned payout', item.usdc_micro, 'done', nowMs(ctx));
    return t.txHash;
  } catch (e) {
    setItem(ctx, item.id, 'needs_attention', { detail: e && e.broadcast ? 'refund_unconfirmed' : 'refund_failed' });
    return null;
  }
}

async function payItem(ctx, run, item) {
  const ref = run.id + '_' + item.position;
  if (run.rail === 'sim') {
    setItem(ctx, item.id, 'paid', { providerRef: ref, paidAt: nowMs(ctx) });
    ledger.tryBook(ctx, 'payout item', () => ledger.bookPayout(ctx, { userId: run.user_id, ref, amountMicro: item.usdc_micro }));
    return { status: 'paid' };
  }
  const provider = naira.getRailById(ctx, run.rail) || naira.payoutProvider(ctx);
  setItem(ctx, item.id, 'disbursing', { providerRef: ref });
  if (!provider) {
    const hash = await refundItem(ctx, run, { ...item, detail: item.detail || 'no_rail' });
    return { status: hash ? 'refunded' : 'needs_attention' };
  }
  try {
    await require('./rails').pay(ctx, provider, {
      reference: ref,
      amountKobo: BigInt(item.amount_ngn_kobo),
      bank: item.bank_code,
      account: item.account_number,
      name: item.account_name,
      email: (ctx.env && ctx.env.DOVI_NAIRA_EMAIL) || 'naira@dovi.finance',
      narration: 'DOVI payroll',
    });
  } catch (e) {
    if (e && e.unknown) {
      setItem(ctx, item.id, 'disbursing', { detail: 'payout_unconfirmed' });
      return { status: 'disbursing' };
    }
    await refundItem(ctx, run, item);
    return { status: 'refunded' };
  }
  try {
    const quick = await require('./rails').payoutStatus(ctx, provider, ref);
    if (quick.status === 'success') {
      const won = ctx.db.prepare("UPDATE payout_run_items SET status = 'paid', detail = NULL, paid_at = ?, updated_at = ? WHERE id = ? AND status = 'disbursing'")
        .run(nowMs(ctx), nowMs(ctx), item.id);
      if (Number(won.changes)) {
        ledger.tryBook(ctx, 'payout item', () => ledger.bookPayout(ctx, { userId: run.user_id, ref, amountMicro: item.usdc_micro }));
      }
      return { status: 'paid' };
    }
    if (quick.status === 'failed') { await refundItem(ctx, run, item); return { status: 'refunded' }; }
  } catch { /* the poll in tick settles it later */ }
  return { status: 'disbursing' };
}

async function confirmRun(ctx, { userId, runId, txHash }) {
  const run = runRow(ctx, runId, userId);
  if (DONE.has(run.status)) return detail(ctx, { runId, userId });
  if (run.status === 'processing') return detail(ctx, { runId, userId });
  const from = userAddress(ctx.db, userId, 'base');
  const target = String(run.deposit_address).toLowerCase();
  const isUsed = (h) => !!ctx.db.prepare('SELECT 1 FROM consumed_transfers WHERE tx_hash = ? AND NOT (kind = ? AND ref = ?)').get(String(h).toLowerCase(), 'payout', runId);
  let hash = txHash;
  if (hash) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(hash))) throw new PayoutError('bad_tx', 'That transaction id is not valid.');
    const t = await ctx.chain.getTransfer(hash).catch(() => null);
    if (!t || t.status !== 'success') throw new PayoutError('not_confirmed', 'The transfer is not confirmed on Base yet.', 409);
    const hit = (t.transfers || []).find((x) => x.token.toLowerCase() === ctx.cfg.base.usdc.toLowerCase() && x.to.toLowerCase() === target && BigInt(x.value) >= BigInt(run.total_usdc_micro) && x.from.toLowerCase() === String(from).toLowerCase());
    if (!hit) throw new PayoutError('mismatch', 'That transaction does not cover this run.', 409);
  } else {
    const found = await ctx.chain.findTransfer({ from, to: run.deposit_address, value: BigInt(run.total_usdc_micro), notBeforeMs: run.created_at, isUsed }).catch(() => null);
    if (!found) throw new PayoutError('not_confirmed', 'The transfer is not confirmed on Base yet.', 409);
    hash = found.txHash;
  }
  const hashLower = String(hash).toLowerCase();
  const consumed = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
  if (consumed && !(consumed.kind === 'payout' && consumed.ref === runId)) throw new PayoutError('mismatch', 'That transaction already settled another operation.', 409);
  if (ctx.db.prepare('SELECT 1 FROM payout_runs WHERE lower(tx_hash) = ? AND id <> ?').get(hashLower, runId)) throw new PayoutError('mismatch', 'That transaction already settled another run.', 409);

  let wonChanges = 0;
  const now = nowMs(ctx);
  tx(ctx.db, () => {
    const won = ctx.db.prepare("UPDATE payout_runs SET status = 'processing', tx_hash = ?, updated_at = ? WHERE id = ? AND status = 'draft'").run(hash, now, runId);
    wonChanges = Number(won.changes);
    if (!wonChanges) return;
    const ins = ctx.db.prepare('INSERT OR IGNORE INTO consumed_transfers (tx_hash, kind, ref, created_at) VALUES (?, ?, ?, ?)').run(hashLower, 'payout', runId, now);
    if (!Number(ins.changes)) {
      const existing = ctx.db.prepare('SELECT kind, ref FROM consumed_transfers WHERE tx_hash = ?').get(hashLower);
      if (!existing || existing.kind !== 'payout' || existing.ref !== runId) {
        throw new PayoutError('mismatch', 'That transaction already settled another operation.', 409);
      }
    }
  });
  if (!wonChanges) return detail(ctx, { runId, userId });
  audit(ctx.db, { actor: 'user:' + userId, action: 'payout.run_confirmed', subject: runId, data: { txHash: hash } });

  const items = itemRows(ctx, runId).filter((i) => i.status === 'pending');
  for (const item of items) await payItem(ctx, run, item);

  await settleRun(ctx, run);

  const out = detail(ctx, { runId, userId });
  if (ctx.notify) {
    try {
      const paid = out.counts.paid || 0;
      const stuck = (out.counts.needs_attention || 0) + (out.counts.refunded || 0);
      ctx.notify(userId, {
        type: 'send_confirmed', title: 'Payout run sent', privateTitle: 'Your payout run is on its way',
        body: paid + ' of ' + run.item_count + ' bank transfers started.', action: { label: 'View', href: '/app#activity' },
      });
      if (stuck) ctx.notify(userId, { type: 'send_failed', ref: runId, title: 'A payout needs attention', privateTitle: 'A payout needs attention', body: stuck + ' of ' + run.item_count + ' bank transfers did not complete.', action: { label: 'View', href: '/app#activity' } });
    } catch { /* the run is already recorded */ }
  }
  return out;
}

async function settleRun(ctx, run) {
  const items = itemRows(ctx, run.id);
  const live = items.filter((i) => ['pending', 'disbursing', 'refunding'].includes(i.status));
  const paid = items.filter((i) => i.status === 'paid').length;
  const refunded = items.filter((i) => i.status === 'refunded').length;
  if (live.length) return;
  if (paid === items.length) setRun(ctx, run.id, 'paid');
  else if (refunded > 0 && !items.some((i) => i.status === 'needs_attention')) setRun(ctx, run.id, 'partial', refunded + ' of ' + items.length + ' bank transfers were returned.');
  else setRun(ctx, run.id, 'needs_attention', refunded > 0 ? refunded + ' returned, others need attention.' : 'No bank transfer completed.');
}

async function refreshRun(ctx, run) {
  const provider = naira.getRailById(ctx, run.rail) || naira.payoutProvider(ctx);
  const items = itemRows(ctx, run.id).filter((i) => i.status === 'disbursing');
  for (const item of items) {
    if (run.rail === 'sim') { setItem(ctx, item.id, 'paid', { paidAt: nowMs(ctx) }); continue; }
    if (!provider) continue;
    let payout;
    try { payout = await require('./rails').payoutStatus(ctx, provider, item.provider_ref); } catch (e) {
      if (!e.unknown && item.detail === 'payout_unconfirmed' && nowMs(ctx) - item.updated_at > 10 * 60 * 1000) setItem(ctx, item.id, 'needs_attention', { detail: 'payout_unknown' });
      continue;
    }
    if (!payout) continue;
    if (payout.status === 'success') {
      const sess = payout.sessionId || payout.nibssSessionId || (payout.raw && (payout.raw.session_id || payout.raw.nibss_session_id)) || null;
      const won = ctx.db.prepare("UPDATE payout_run_items SET status = 'paid', paid_at = ?, nibss_session_id = COALESCE(?, nibss_session_id), updated_at = ? WHERE id = ? AND status = 'disbursing'").run(nowMs(ctx), sess ? String(sess).trim().slice(0, 80) : null, nowMs(ctx), item.id);
      if (Number(won.changes)) ledger.tryBook(ctx, 'payout item', () => ledger.bookPayout(ctx, { userId: run.user_id, ref: item.provider_ref, amountMicro: item.usdc_micro }));
    } else if (payout.status === 'failed') {
      await refundItem(ctx, run, item);
    }
  }
  await settleRun(ctx, run);
}

async function tick(ctx) {
  /* Any run still marked processing needs a look, however old it is. The old two day window meant a
     payout that got stuck on day three was never polled again and sat there holding real money.
     refreshRun sends a run to needs_attention once it has been unknown for ten minutes, so this
     cannot spin forever. Oldest first, so a backlog drains in the order it formed. */
  const runs = ctx.db.prepare("SELECT * FROM payout_runs WHERE status = 'processing' ORDER BY updated_at LIMIT 10").all();
  for (const run of runs) await refreshRun(ctx, run);
}

/* the webhook path: settle one item by the reference the rail knows, without waiting for a poll */
async function refreshByRef(ctx, reference) {
  const item = ctx.db.prepare('SELECT * FROM payout_run_items WHERE provider_ref = ?').get(String(reference || ''));
  if (!item) return null;
  const run = ctx.db.prepare('SELECT * FROM payout_runs WHERE id = ?').get(item.run_id);
  if (!run) return null;
  await refreshRun(ctx, run);
  return detail(ctx, { runId: run.id, userId: run.user_id });
}

async function cancelRun(ctx, { userId, runId }) {
  const run = runRow(ctx, runId, userId);
  if (run.status !== 'draft') throw new PayoutError('not_cancellable', 'Only a run that has not been funded can be cancelled.', 409);
  setRun(ctx, runId, 'cancelled');
  return detail(ctx, { runId, userId });
}

async function runStatus(ctx, { userId, runId }) {
  const run = runRow(ctx, runId, userId);
  if (run.status === 'processing') await refreshRun(ctx, run);
  return detail(ctx, { runId, userId });
}

module.exports = {
  PayoutError, MAX_ITEMS,
  createRun, confirmRun, detail, list, tick, refreshByRef, cancelRun, runStatus,
};
