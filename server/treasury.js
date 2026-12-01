'use strict';
/* Treasury Auto-Sweep Policy Engine: automatically converts and sweeps accumulated local fiat
   inflows into onchain USDC on Base, landing directly in the user's CDP smart wallet. */

const { randomBytes } = require('node:crypto');
const naira = require('./naira');
const ledger = require('./ledger');
const { begin, commit, rollback } = require('./db');
const { getAddress: userAddress } = require('./identity');
const { audit } = require('./audit');
const { formatUsd } = require('./money');

const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());
const newId = () => 'swp_' + randomBytes(7).toString('hex');
const newHistoryId = () => 'swh_' + randomBytes(7).toString('hex');

class TreasuryError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'TreasuryError';
    this.code = code;
    this.status = status;
  }
}

function parseThresholdKobo(val) {
  if (val == null || val === '') return 5000000n; // Default: ₦50,000
  try {
    const kobo = naira.parseNgn(val);
    if (kobo <= 0n) throw new Error();
    return kobo;
  } catch {
    throw new TreasuryError('invalid_threshold', 'Threshold amount must be a valid positive amount in naira.');
  }
}

async function configureAutoSweep(ctx, { userId, sourceCurrency = 'NGN', thresholdAmount, enabled = 1, auto = null, shield = null, shieldPct = null }) {
  if (!userId) throw new TreasuryError('unauthorized', 'User authentication required.', 401);

  const curr = String(sourceCurrency || 'NGN').toUpperCase();
  if (curr !== 'NGN') {
    throw new TreasuryError('unsupported_currency', 'Only NGN source currency is supported currently.', 400);
  }

  const baseAddr = userAddress(ctx.db, userId, 'base');
  if (!baseAddr) {
    throw new TreasuryError('no_wallet', 'User wallet is not initialized.', 409);
  }

  const thresholdKobo = parseThresholdKobo(thresholdAmount);
  const isEnabled = enabled ? 1 : 0;
  const parsedPct = shieldPct == null || shieldPct === '' ? 3 : Number(shieldPct);
  const safePct = Number.isFinite(parsedPct) ? Math.max(0, Math.min(50, parsedPct)) : 3;
  const safeAuto = auto == null ? 1 : (auto ? 1 : 0);
  const safeShield = shield == null ? 1 : (shield ? 1 : 0);
  const t = nowMs(ctx);

  const existing = ctx.db.prepare('SELECT id, last_rate_milli FROM treasury_sweeps WHERE user_id = ?').get(userId);
  let seedRateMilli = existing && existing.last_rate_milli ? Number(existing.last_rate_milli) : null;
  if (seedRateMilli == null) {
    try {
      const fx = await require('./fx').ngnQuote(ctx);
      if (fx && fx.available && fx.rate > 0) seedRateMilli = Math.round(fx.rate * 1000);
    } catch { /* live rate seeding is best effort */ }
  }
  let sweepId;

  if (existing) {
    sweepId = existing.id;
    ctx.db.prepare(`
      UPDATE treasury_sweeps
      SET threshold_amount_kobo = ?,
          enabled = ?,
          destination_address = ?,
          auto_enabled = ?,
          shield_enabled = ?,
          shield_pct = ?,
          last_rate_milli = COALESCE(last_rate_milli, ?),
          updated_at = ?
      WHERE user_id = ?
    `).run(Number(thresholdKobo), isEnabled, baseAddr, safeAuto, safeShield, safePct, seedRateMilli, t, userId);
  } else {
    sweepId = newId();
    ctx.db.prepare(`
      INSERT INTO treasury_sweeps (
        id, user_id, source_currency, threshold_amount_kobo, destination_asset,
        target_chain, destination_address, enabled, auto_enabled, shield_enabled, shield_pct,
        last_rate_milli, total_swept_kobo, total_usdc_micro, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'USDC', 'Base', ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
    `).run(sweepId, userId, curr, Number(thresholdKobo), baseAddr, isEnabled, safeAuto, safeShield, safePct, seedRateMilli, t, t);
  }

  audit(ctx.db, {
    actor: 'user:' + userId,
    action: 'treasury.sweep_configured',
    subject: sweepId,
    data: { thresholdKobo: thresholdKobo.toString(), enabled: isEnabled }
  });

  return getAutoSweep(ctx, userId);
}

function getAutoSweep(ctx, userId) {
  if (!userId) throw new TreasuryError('unauthorized', 'User authentication required.', 401);

  const baseAddr = userAddress(ctx.db, userId, 'base') || null;
  const row = ctx.db.prepare('SELECT * FROM treasury_sweeps WHERE user_id = ?').get(userId);

  if (!row) {
    return {
      status: 'success',
      data: {
        configured: false,
        sourceCurrency: 'NGN',
        thresholdAmountKobo: 5000000,
        thresholdAmountNgn: 50000,
        destinationAsset: 'USDC',
        targetChain: 'Base',
        destinationAddress: baseAddr,
        enabled: false,
        auto: false,
        shield: { enabled: true, pct: 3, lastRateMilli: null },
        availableKobo: 0,
        totalSweptKobo: 0,
        totalUsdcMicro: 0,
        lastSweptAt: null,
        history: []
      }
    };
  }

  const history = ctx.db.prepare(`
    SELECT id, amount_kobo, usdc_micro, rate_milli, tx_hash, status, created_at
    FROM treasury_sweep_history
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 5
  `).all(userId);

  return {
    status: 'success',
    data: {
      configured: true,
      sweepId: row.id,
      sourceCurrency: row.source_currency,
      thresholdAmountKobo: row.threshold_amount_kobo,
      thresholdAmountNgn: Math.floor(row.threshold_amount_kobo / 100),
      destinationAsset: row.destination_asset,
      targetChain: row.target_chain,
      destinationAddress: row.destination_address,
      enabled: row.enabled === 1,
      auto: row.auto_enabled === 1,
      shield: { enabled: row.shield_enabled === 1, pct: row.shield_pct == null ? 3 : Number(row.shield_pct), lastRateMilli: row.last_rate_milli || null },
      availableKobo: ledger.balanceOf(ctx, userId, 'cash_ngn', 'NGN'),
      totalSweptKobo: row.total_swept_kobo,
      totalUsdcMicro: row.total_usdc_micro,
      lastSweptAt: row.last_swept_at || null,
      history
    }
  };
}

async function executeSweep(ctx, { userId, allowBelowThreshold = false } = {}) {
  if (!userId) throw new TreasuryError('unauthorized', 'User authentication required.', 401);
  if (!ctx.executor) throw new TreasuryError('executor_unavailable', 'Treasury executor is offline.', 503);

  /* Caller-supplied amountKobo is ignored. The amount is the live cash_ngn balance,
     debit is booked first, and the whole unit rolls back if the USDC send fails. */
  begin(ctx.db);
  let committed = false;
  try {
    const policy = ctx.db.prepare('SELECT * FROM treasury_sweeps WHERE user_id = ?').get(userId);
    if (!policy || policy.enabled !== 1) {
      rollback(ctx.db);
      return { status: 'skipped', reason: 'policy_disabled' };
    }

    const availableRaw = ledger.balanceOf(ctx, userId, 'cash_ngn', 'NGN');
    const available = BigInt(Math.max(0, Math.trunc(Number(availableRaw) || 0)));
    const threshold = BigInt(policy.threshold_amount_kobo);
    if (available <= 0n) {
      rollback(ctx.db);
      return { status: 'skipped', reason: 'insufficient_balance', currentKobo: '0', thresholdKobo: String(threshold) };
    }
    if (!allowBelowThreshold && available < threshold) {
      rollback(ctx.db);
      return {
        status: 'skipped',
        reason: 'below_threshold',
        currentKobo: available.toString(),
        thresholdKobo: String(threshold)
      };
    }

    const koboToSweep = available;
    const q = await naira.quoteFor(ctx, 'buy', koboToSweep);
    const destAddr = policy.destination_address;
    const t = nowMs(ctx);
    const historyId = newHistoryId();

    ctx.db.prepare(`
      INSERT INTO treasury_sweep_history (
        id, sweep_id, user_id, amount_kobo, usdc_micro, rate_milli, tx_hash, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(
      historyId,
      policy.id,
      userId,
      Number(koboToSweep),
      Number(q.usdcMicro),
      Number(q.rateMilli),
      null,
      t
    );

    ledger.bookSweep(ctx, { userId, ref: historyId, ngnKobo: Number(koboToSweep), usdcMicro: Number(q.usdcMicro) });

    const sent = await ctx.executor.sendUsdc({ to: destAddr, amountMicro: q.usdcMicro });
    if (!sent || !sent.txHash) throw new TreasuryError('sweep_unconfirmed', 'The USDC transfer did not return a transaction id.', 503);

    ctx.db.prepare(`
      UPDATE treasury_sweep_history SET tx_hash = ?, status = 'completed' WHERE id = ?
    `).run(sent.txHash, historyId);

    ctx.db.prepare(`
      UPDATE treasury_sweeps
      SET total_swept_kobo = total_swept_kobo + ?,
          total_usdc_micro = total_usdc_micro + ?,
          last_swept_at = ?,
          last_rate_milli = ?,
          updated_at = ?
      WHERE id = ?
    `).run(Number(koboToSweep), Number(q.usdcMicro), t, Number(q.rateMilli), t, policy.id);

    ctx.db.prepare(`
      INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at)
      VALUES (?, 'sweep', ?, 'Treasury Auto-Sweep', ?, 'done', ?)
    `).run(userId, sent.txHash, q.usdcMicro.toString(), t);

    audit(ctx.db, {
      actor: 'system',
      action: 'treasury.sweep_completed',
      subject: historyId,
      data: {
        userId,
        amountKobo: koboToSweep.toString(),
        usdcMicro: q.usdcMicro.toString(),
        txHash: sent.txHash
      }
    });

    commit(ctx.db);
    committed = true;

    if (ctx.notify) {
      ctx.notify(userId, {
        type: 'send_confirmed',
        title: 'Auto-Swept ' + formatUsd(q.usdcMicro),
        body: 'Accumulated fiat revenue was automatically swept into Base USDC in your wallet.',
        amountMicro: q.usdcMicro.toString()
      });
    }

    return {
      status: 'completed',
      historyId,
      txHash: sent.txHash,
      amountKobo: koboToSweep.toString(),
      usdcMicro: q.usdcMicro.toString(),
      destinationAddress: destAddr
    };
  } catch (e) {
    if (!committed) {
      try { rollback(ctx.db); } catch { /* already rolled back */ }
    }
    if (e instanceof TreasuryError) throw e;
    throw new TreasuryError('sweep_failed', (e && e.message) || 'The sweep could not be completed.', e && e.status || 502);
  }
}

/* the automatic sweep worker runs on a timer. It sweeps confirmed naira above the threshold,
   and it also sweeps early when the naira has weakened past the shield percentage. */
async function tick(ctx) {
  if (!ctx.executor) return [];
  const polices = ctx.db.prepare('SELECT * FROM treasury_sweeps WHERE enabled = 1 AND auto_enabled = 1').all();
  const out = [];
  for (const policy of polices) {
    const available = ledger.balanceOf(ctx, policy.user_id, 'cash_ngn', 'NGN');
    if (available <= 0) continue;
    let why = null;
    if (available >= Number(policy.threshold_amount_kobo)) why = 'threshold';
    else if (policy.shield_enabled === 1 && policy.last_rate_milli) {
      const fx = await require('./fx').ngnQuote(ctx);
      if (fx.available) {
        const nowMilli = Math.round(fx.rate * 1000);
        const trigger = Number(policy.last_rate_milli) * (1 + Number(policy.shield_pct || 3) / 100);
        if (nowMilli >= trigger) why = 'shield';
      }
    }
    if (!why) continue;
    try {
      const r = await executeSweep(ctx, { userId: policy.user_id, allowBelowThreshold: why === 'shield' });
      out.push({ userId: policy.user_id, why, ...r });
    } catch (e) {
      console.error('[dovi] treasury tick', policy.user_id, e && e.message);
    }
  }
  return out;
}

module.exports = {
  TreasuryError,
  configureAutoSweep,
  getAutoSweep,
  executeSweep,
  tick
};
