'use strict';
/* Dynamic Accounts Session Engine: generates 30-minute ephemeral virtual bank accounts
   for on-demand wallet topups and invoice settlements with zero recurring maintenance fees. */

const naira = require('./naira');
const { getAddress: userAddress } = require('./identity');

const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

class DynamicAccountError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'DynamicAccountError';
    this.code = code;
    this.status = status;
  }
}

async function createDynamicSession(ctx, { userId, amount, currency = 'NGN', expiresInMinutes = 30, metadata = {} }) {
  if (!userId) {
    throw new DynamicAccountError('unauthorized', 'User authentication required.', 401);
  }
  const curr = String(currency || 'NGN').toUpperCase();
  if (curr !== 'NGN') {
    throw new DynamicAccountError('unsupported_currency', 'Only NGN dynamic sessions are supported currently.', 400);
  }

  const baseAddr = userAddress(ctx.db, userId, 'base');
  if (!baseAddr) {
    throw new DynamicAccountError('no_wallet', 'User wallet is not initialized.', 409);
  }

  const order = await naira.buyStart(ctx, { userId, amountNgn: amount });
  const tNow = nowMs(ctx);
  const expiresAt = (order.pay && order.pay.expiresAt) || (tNow + expiresInMinutes * 60 * 1000);
  const expiresInSeconds = Math.max(0, Math.floor((expiresAt - tNow) / 1000));

  return {
    status: 'success',
    data: {
      sessionId: order.id,
      currency: curr,
      amountKobo: order.ngnKobo,
      usdcMicro: order.usdcMicro,
      rateMilli: order.rateMilli,
      status: order.status,
      expiresAt,
      expiresInSeconds,
      bankDetails: {
        bankName: order.pay ? order.pay.bankName : 'DOVI Virtual Bank',
        accountNumber: order.pay ? order.pay.accountNumber : '',
        accountName: order.pay ? order.pay.accountName : 'DOVI SETTLEMENT'
      },
      masterSettlementAccount: '_cash_NGN_master',
      destinationAsset: 'USDC',
      targetChain: 'Base',
      destinationAddress: baseAddr,
      metadata: metadata || {}
    }
  };
}

async function getDynamicSession(ctx, { userId, sessionId }) {
  const order = await naira.get(ctx, { userId, id: sessionId });
  if (!order) {
    throw new DynamicAccountError('not_found', 'Dynamic account session not found.', 404);
  }
  const baseAddr = userAddress(ctx.db, userId, 'base');
  const tNow = nowMs(ctx);
  const expiresAt = (order.pay && order.pay.expiresAt) || tNow;
  const expiresInSeconds = Math.max(0, Math.floor((expiresAt - tNow) / 1000));

  return {
    status: 'success',
    data: {
      sessionId: order.id,
      currency: 'NGN',
      amountKobo: order.ngnKobo,
      usdcMicro: order.usdcMicro,
      status: order.status,
      detail: order.detail || null,
      expiresAt,
      expiresInSeconds,
      bankDetails: {
        bankName: order.pay ? order.pay.bankName : '',
        accountNumber: order.pay ? order.pay.accountNumber : '',
        accountName: order.pay ? order.pay.accountName : ''
      },
      destinationAsset: 'USDC',
      targetChain: 'Base',
      destinationAddress: baseAddr
    }
  };
}

async function simulateDeposit(ctx, { userId, sessionId }) {
  const order = await naira.buyTestPaid(ctx, { userId, id: sessionId });
  return {
    status: 'success',
    data: {
      sessionId: order.id,
      status: order.status,
      usdcMicro: order.usdcMicro
    }
  };
}

module.exports = {
  DynamicAccountError,
  createDynamicSession,
  getDynamicSession,
  simulateDeposit
};
