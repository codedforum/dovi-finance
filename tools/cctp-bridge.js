'use strict';
/* Moves test USDC from Ethereum Sepolia to Base Sepolia with Circle CCTP V2, signing with the DOVI executor account.
   Default is a status check. Set BRIDGE=1 to burn on Ethereum Sepolia, wait for the attestation and mint on Base Sepolia. */
try { process.loadEnvFile(process.env.DOVI_ENV_FILE || '.env'); } catch { /* env may already be set */ }
const { CdpClient } = require('@coinbase/cdp-sdk');
const { createPublicClient, http, encodeFunctionData, parseAbi, pad } = require('viem');
const IRIS = 'https://iris-api-sandbox.circle.com';
const TM = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA'; const MT = '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275';
const SRC = { name: 'ethereum-sepolia', domain: 0, usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', rpc: process.env.CCTP_SRC_RPC || 'https://ethereum-sepolia-rpc.publicnode.com' };
const DST = { name: 'base-sepolia', domain: 6, usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', rpc: process.env.CCTP_DST_RPC || 'https://sepolia.base.org' };
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const tmAbi = parseAbi(['function depositForBurn(uint256 amount,uint32 destinationDomain,bytes32 mintRecipient,address burnToken,bytes32 destinationCaller,uint256 maxFee,uint32 minFinalityThreshold)']);
const mtAbi = parseAbi(['function receiveMessage(bytes message,bytes attestation) returns (bool)']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (m) => (Number(m) / 1e6).toFixed(6);
const finality = Number(process.env.CCTP_FINALITY || 1000);

async function feeFor(amount) {
  try {
    const r = await fetch(`${IRIS}/v2/burn/USDC/fees/${SRC.domain}/${DST.domain}`); const j = await r.json();
    const e = (Array.isArray(j) ? j : j.data || []).find((x) => Number(x.finalityThreshold) === finality);
    if (e && e.minimumFee != null) return (amount * BigInt(Math.round(Number(e.minimumFee) * 100)) + 999999n) / 1000000n * 2n + 100n;
  } catch { /* falls back below */ }
  return finality >= 2000 ? 0n : amount / 1000n + 100n;
}

(async () => {
  const cdp = new CdpClient();
  const acct = await cdp.evm.getOrCreateAccount({ name: process.env.DOVI_EXECUTOR_ACCOUNT || 'dovi-executor' });
  const src = createPublicClient({ transport: http(SRC.rpc) }); const dst = createPublicClient({ transport: http(DST.rpc) });
  const bal = (c, t) => c.readContract({ address: t.usdc, abi: erc20, functionName: 'balanceOf', args: [acct.address] });
  const [sUsdc, dUsdc, sEth, dEth] = await Promise.all([bal(src, SRC), bal(dst, DST), src.getBalance({ address: acct.address }), dst.getBalance({ address: acct.address })]);
  console.log('executor', acct.address);
  console.log('ethereum-sepolia usdc', fmt(sUsdc), 'eth', Number(sEth) / 1e18);
  console.log('base-sepolia usdc', fmt(dUsdc), 'eth', Number(dEth) / 1e18);
  if (process.env.BRIDGE !== '1') return console.log('status only, set BRIDGE=1 to bridge');
  const amount = process.env.CCTP_AMOUNT_MICRO ? BigInt(process.env.CCTP_AMOUNT_MICRO) : sUsdc;
  if (!process.env.CCTP_BURN_HASH && (amount <= 0n || amount > sUsdc)) return console.log('nothing to bridge');
  if (!process.env.CCTP_BURN_HASH && sEth < 200000000000000n) return console.log('needs about 0.0002 ethereum sepolia eth for gas, has', Number(sEth) / 1e18);
  const resume = process.env.CCTP_BURN_HASH || '';
  const maxFee = resume ? 0n : await feeFor(amount);
  console.log(resume ? 'resuming from burn ' + resume : 'bridging ' + fmt(amount) + ' maxFee ' + fmt(maxFee) + ' finality ' + finality);
  const send = async (network, to, data) => { const r = await cdp.evm.sendTransaction({ address: acct.address, network, transaction: { to, data, value: 0n } }); return r.transactionHash; };
  const allow = resume ? amount : await src.readContract({ address: SRC.usdc, abi: erc20, functionName: 'allowance', args: [acct.address, TM] });
  if (allow < amount) { const h = await send(SRC.name, SRC.usdc, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [TM, amount] })); await src.waitForTransactionReceipt({ hash: h, timeout: 180000 }); console.log('approved'); }
  const burn = resume || await send(SRC.name, TM, encodeFunctionData({ abi: tmAbi, functionName: 'depositForBurn', args: [amount, DST.domain, pad(acct.address, { size: 32 }), SRC.usdc, pad('0x', { size: 32 }), maxFee, finality] }));
  const rc = resume ? { status: 'success' } : await src.waitForTransactionReceipt({ hash: burn, timeout: 180000 });
  if (rc.status !== 'success') return console.log('burn reverted', burn);
  console.log('burned', burn);
  let att = null;
  for (let i = 0; i < 120 && !att; i++) {
    await sleep(15000);
    try { const j = await (await fetch(`${IRIS}/v2/messages/${SRC.domain}?transactionHash=${burn}`)).json(); const m = j.messages && j.messages[0]; if (m && m.status === 'complete') att = m; } catch { /* retry */ }
  }
  if (!att) return console.log('attestation not ready yet, rerun with CCTP_BURN_HASH=' + burn + ' BRIDGE=1');
  const mint = await send(DST.name, MT, encodeFunctionData({ abi: mtAbi, functionName: 'receiveMessage', args: [att.message, att.attestation] }));
  const mr = await dst.waitForTransactionReceipt({ hash: mint, timeout: 180000 });
  console.log(mr.status === 'success' ? 'minted on base-sepolia' : 'mint reverted', mint);
})().catch((e) => console.log('error', String(e.message || e).slice(0, 250)));
