'use strict';
/* Treasury Auto-Sweep Policy Engine: automatically converts and sweeps accumulated local fiat
   inflows into onchain USDC on Base, landing directly in the user's CDP smart wallet. */

const { randomBytes } = require('node:crypto');
const naira = require('./naira');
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

async function configureAutoSweep(ctx, { userId, sourceCurrency = 'NGN', thresholdAmount, enabled = 1 }) {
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
  const t = nowMs(ctx);

  const existing = ctx.db.prepare('SELECT id FROM treasury_sweeps WHERE user_id = ?').get(userId);
  let sweepId;

  if (existing) {
    sweepId = existing.id;
    ctx.db.prepare(`
      UPDATE treasury_sweeps
      SET threshold_amount_kobo = ?,
          enabled = ?,
          destination_address = ?,
          updated_at = ?
      WHERE user_id = ?
    `).run(Number(thresholdKobo), isEnabled, baseAddr, t, userId);
  } else {
    sweepId = newId();
    ctx.db.prepare(`
      INSERT INTO treasury_sweeps (
        id, user_id, source_currency, threshold_amount_kobo, destination_asset,
        target_chain, destination_address, enabled, total_swept_kobo, total_usdc_micro,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'USDC', 'Base', ?, ?, 0, 0, ?, ?)
    `).run(sweepId, userId, curr, Number(thresholdKobo), baseAddr, isEnabled, t, t);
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
      totalSweptKobo: row.total_swept_kobo,
      totalUsdcMicro: row.total_usdc_micro,
      lastSweptAt: row.last_swept_at || null,
      history
    }
  };
}

async function executeSweep(ctx, { userId, amountKobo }) {
  if (!userId) throw new TreasuryError('unauthorized', 'User authentication required.', 401);
  if (!ctx.executor) throw new TreasuryError('executor_unavailable', 'Treasury executor is offline.', 503);

  const policy = ctx.db.prepare('SELECT * FROM treasury_sweeps WHERE user_id = ?').get(userId);
  if (!policy || policy.enabled !== 1) {
    return { status: 'skipped', reason: 'policy_disabled' };
  }

  const koboToSweep = BigInt(amountKobo || 0);
  if (koboToSweep < BigInt(policy.threshold_amount_kobo)) {
    return {
      status: 'skipped',
      reason: 'below_threshold',
      currentKobo: koboToSweep.toString(),
      thresholdKobo: String(policy.threshold_amount_kobo)
    };
  }

  const q = await naira.quoteFor(ctx, 'buy', koboToSweep);
  const destAddr = policy.destination_address;
  const t = nowMs(ctx);

  const tx = await ctx.executor.sendUsdc({ to: destAddr, amountMicro: q.usdcMicro });
  const historyId = newHistoryId();

  ctx.db.prepare(`
    INSERT INTO treasury_sweep_history (
      id, sweep_id, user_id, amount_kobo, usdc_micro, rate_milli, tx_hash, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?)
  `).run(
    historyId,
    policy.id,
    userId,
    Number(koboToSweep),
    Number(q.usdcMicro),
    Number(q.rateMilli),
    tx.txHash,
    t
  );

  ctx.db.prepare(`
    UPDATE treasury_sweeps
    SET total_swept_kobo = total_swept_kobo + ?,
        total_usdc_micro = total_usdc_micro + ?,
        last_swept_at = ?,
        updated_at = ?
    WHERE id = ?
  `).run(Number(koboToSweep), Number(q.usdcMicro), t, t, policy.id);

  ctx.db.prepare(`
    INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, status, created_at)
    VALUES (?, 'sweep', ?, 'Treasury Auto-Sweep', ?, 'done', ?)
  `).run(userId, tx.txHash, q.usdcMicro.toString(), t);

  if (ctx.notify) {
    ctx.notify(userId, {
      type: 'send_confirmed',
      title: 'Auto-Swept ' + formatUsd(q.usdcMicro),
      body: 'Accumulated fiat revenue was automatically swept into Base USDC in your wallet.',
      amountMicro: q.usdcMicro.toString()
    });
  }

  audit(ctx.db, {
    actor: 'system',
    action: 'treasury.sweep_completed',
    subject: historyId,
    data: {
      userId,
      amountKobo: koboToSweep.toString(),
      usdcMicro: q.usdcMicro.toString(),
      txHash: tx.txHash
    }
  });

  return {
    status: 'completed',
    historyId,
    txHash: tx.txHash,
    amountKobo: koboToSweep.toString(),
    usdcMicro: q.usdcMicro.toString(),
    destinationAddress: destAddr
  };
}

module.exports = {
  TreasuryError,
  configureAutoSweep,
  getAutoSweep,
  executeSweep
};
