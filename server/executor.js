'use strict';
const { encodeFunctionData } = require('viem');
const abi = require('./abi/DoviClaim.json');

function makeCdpExecutor(cfg, env = process.env) {
  const { CdpClient } = require('@coinbase/cdp-sdk');
  const name = env.DOVI_EXECUTOR_ACCOUNT || 'dovi-executor';
  const cdp = new CdpClient();
  let acct = null;
  const account = async () => { if (!acct) acct = await cdp.evm.getOrCreateAccount({ name }); return acct; };
  return {
    mode: 'cdp',
    async address() { return (await account()).address; },
    async createClaimFor({ payer, id, recipientHash, amountMicro, expiry }) {
      const a = await account();
      const data = encodeFunctionData({ abi, functionName: 'createClaimFor', args: [payer, id, recipientHash, BigInt(amountMicro), BigInt(expiry)] });
      const r = await cdp.evm.sendTransaction({ address: a.address, network: cfg.base.cdpNetwork, transaction: { to: cfg.claim.contract, data, value: 0n } });
      return { txHash: r.transactionHash };
    },
  };
}

module.exports = { makeCdpExecutor };
