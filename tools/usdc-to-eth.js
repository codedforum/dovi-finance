'use strict';
/* Swaps some of the executor's Base Sepolia test USDC for ETH through Uniswap v3 and unwraps it, to pay gas.
   Quote only unless SWAP=1. SWAP_USDC sets the amount in whole USDC (default 200). */
try { process.loadEnvFile(process.env.DOVI_ENV_FILE || '.env'); } catch { /* env may already be set */ }
const { CdpClient } = require('@coinbase/cdp-sdk');
const { createPublicClient, http, parseAbi, encodeFunctionData, formatEther } = require('viem');
const RPC = process.env.DOVI_BASE_RPC || 'https://sepolia.base.org';
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'; const WETH = '0x4200000000000000000000000000000000000006';
const QUOTER = '0xC5290058841028F1614F3A6F0F5816cAd0df5E27'; const ROUTER = '0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4';
const quoteAbi = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)']);
const swapAbi = parseAbi(['function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)']);
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const wethAbi = parseAbi(['function withdraw(uint256)']);
(async () => {
  const cdp = new CdpClient();
  const acct = await cdp.evm.getOrCreateAccount({ name: process.env.DOVI_EXECUTOR_ACCOUNT || 'dovi-executor' });
  const pc = createPublicClient({ transport: http(RPC) });
  const amountIn = BigInt(Math.round(Number(process.env.SWAP_USDC || 200) * 1e6));
  const usdcBal = await pc.readContract({ address: USDC, abi: erc20, functionName: 'balanceOf', args: [acct.address] });
  const eth0 = await pc.getBalance({ address: acct.address });
  console.log('executor usdc', Number(usdcBal) / 1e6, 'eth', formatEther(eth0), 'swapping usdc', Number(amountIn) / 1e6);
  if (amountIn <= 0n || amountIn > usdcBal) return console.log('amount is zero or above the balance');
  let best = null;
  for (const fee of [500, 3000]) {
    try { const r = await pc.simulateContract({ address: QUOTER, abi: quoteAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn: USDC, tokenOut: WETH, amountIn, fee, sqrtPriceLimitX96: 0n }] }); if (!best || r.result[0] > best.out) best = { fee, out: r.result[0] }; }
    catch { console.log('fee', fee, 'no quote'); }
  }
  if (!best) return console.log('no pool could quote this size');
  const min = best.out * 95n / 100n;
  console.log('best fee', best.fee, 'out eth', formatEther(best.out), 'minimum', formatEther(min));
  if (process.env.SWAP !== '1') return console.log('quote only, set SWAP=1 to swap');
  const send = async (to, data) => { const r = await cdp.evm.sendTransaction({ address: acct.address, network: 'base-sepolia', transaction: { to, data } }); const rc = await pc.waitForTransactionReceipt({ hash: r.transactionHash, timeout: 180000 }); if (rc.status !== 'success') throw new Error('reverted ' + r.transactionHash); return r.transactionHash; };
  const allowance = await pc.readContract({ address: USDC, abi: erc20, functionName: 'allowance', args: [acct.address, ROUTER] });
  if (allowance < amountIn) console.log('approve', await send(USDC, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [ROUTER, amountIn] })));
  console.log('swap', await send(ROUTER, encodeFunctionData({ abi: swapAbi, functionName: 'exactInputSingle', args: [{ tokenIn: USDC, tokenOut: WETH, fee: best.fee, recipient: acct.address, amountIn, amountOutMinimum: min, sqrtPriceLimitX96: 0n }] })));
  const w = await pc.readContract({ address: WETH, abi: erc20, functionName: 'balanceOf', args: [acct.address] });
  if (w > 0n) console.log('unwrap', await send(WETH, encodeFunctionData({ abi: wethAbi, functionName: 'withdraw', args: [w] })));
  console.log('executor eth now', formatEther(await pc.getBalance({ address: acct.address })));
})().catch((e) => console.log('error', String(e.message || e).slice(0, 250)));
