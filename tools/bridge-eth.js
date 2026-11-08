'use strict';
/* Bridges ETH from Ethereum Sepolia to Base Sepolia with the Base standard bridge, signing with the DOVI executor account.
   Quote only unless BRIDGE=1. BRIDGE_ETH sets the amount in ETH (default 1). Keeps a reserve on Ethereum Sepolia. */
try { process.loadEnvFile(process.env.DOVI_ENV_FILE || '.env'); } catch { /* env may already be set */ }
const { CdpClient } = require('@coinbase/cdp-sdk');
const { createPublicClient, http, parseAbi, encodeFunctionData, parseEther, formatEther } = require('viem');
const L1 = process.env.CCTP_SRC_RPC || 'https://ethereum-sepolia-rpc.publicnode.com'; const L2 = process.env.DOVI_BASE_RPC || 'https://sepolia.base.org';
const BRIDGE = '0xfd0Bf71F60660E2f608ed56e1659C450eB113120';
const abi = parseAbi(['function depositETH(uint32 minGasLimit, bytes extraData) payable']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const cdp = new CdpClient();
  const acct = await cdp.evm.getOrCreateAccount({ name: process.env.DOVI_EXECUTOR_ACCOUNT || 'dovi-executor' });
  const l1 = createPublicClient({ transport: http(L1) }); const l2 = createPublicClient({ transport: http(L2) });
  const amount = parseEther(process.env.BRIDGE_ETH || '1');
  const b1 = await l1.getBalance({ address: acct.address }); const b2 = await l2.getBalance({ address: acct.address });
  console.log('ethereum sepolia eth', formatEther(b1), 'base sepolia eth', formatEther(b2), 'bridging', formatEther(amount));
  if (amount <= 0n || amount + parseEther('0.05') > b1) return console.log('amount is zero or leaves too little for gas');
  if (process.env.BRIDGE !== '1') return console.log('check only, set BRIDGE=1 to bridge');
  const data = encodeFunctionData({ abi, functionName: 'depositETH', args: [200000, '0x'] });
  const r = await cdp.evm.sendTransaction({ address: acct.address, network: 'ethereum-sepolia', transaction: { to: BRIDGE, data, value: amount } });
  const rc = await l1.waitForTransactionReceipt({ hash: r.transactionHash, timeout: 180000 });
  console.log('deposit', rc.status, r.transactionHash);
  if (rc.status !== 'success') return;
  for (let i = 0; i < 40; i++) { await sleep(15000); const now = await l2.getBalance({ address: acct.address }); if (now >= b2 + amount - parseEther('0.0001')) return console.log('arrived on base sepolia, eth now', formatEther(now)); }
  console.log('deposit confirmed on ethereum sepolia, still waiting on base sepolia, check again shortly');
})().catch((e) => console.log('error', String(e.message || e).slice(0, 250)));
