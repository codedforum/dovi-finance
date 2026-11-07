'use strict';
/* Swaps the executor's Ethereum Sepolia ETH for Circle test USDC through Uniswap v3, keeping a gas reserve. Quote only unless SWAP=1. */
try { process.loadEnvFile(process.env.DOVI_ENV_FILE || '.env'); } catch { /* env may already be set */ }
const { CdpClient } = require('@coinbase/cdp-sdk');
const { createPublicClient, http, parseAbi, encodeFunctionData, parseEther } = require('viem');
const RPC = process.env.CCTP_SRC_RPC || 'https://ethereum-sepolia-rpc.publicnode.com';
const WETH = '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14'; const USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const QUOTER = '0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3'; const ROUTER = '0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E';
const quoteAbi = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)']);
const swapAbi = parseAbi(['function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)']);
const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)']);
(async () => {
  const cdp = new CdpClient();
  const acct = await cdp.evm.getOrCreateAccount({ name: process.env.DOVI_EXECUTOR_ACCOUNT || 'dovi-executor' });
  const pc = createPublicClient({ transport: http(RPC) });
  const eth = await pc.getBalance({ address: acct.address });
  const reserve = parseEther(process.env.KEEP_ETH || '0.1');
  const amountIn = process.env.SWAP_ETH ? parseEther(process.env.SWAP_ETH) : (eth > reserve ? eth - reserve : 0n);
  console.log('executor eth', Number(eth) / 1e18, 'swapping', Number(amountIn) / 1e18);
  if (amountIn <= 0n) return console.log('nothing to swap');
  let best = null;
  for (const fee of [500, 3000, 10000]) {
    try { const r = await pc.simulateContract({ address: QUOTER, abi: quoteAbi, functionName: 'quoteExactInputSingle', args: [{ tokenIn: WETH, tokenOut: USDC, amountIn, fee, sqrtPriceLimitX96: 0n }] }); const out = r.result[0]; console.log('fee', fee, 'out', Number(out) / 1e6); if (!best || out > best.out) best = { fee, out }; }
    catch (e) { console.log('fee', fee, 'no quote'); }
  }
  if (!best) return console.log('no pool could quote this size');
  const min = best.out * 97n / 100n;
  console.log('best fee', best.fee, 'out', Number(best.out) / 1e6, 'minimum', Number(min) / 1e6);
  if (process.env.SWAP !== '1') return console.log('quote only, set SWAP=1 to swap');
  const data = encodeFunctionData({ abi: swapAbi, functionName: 'exactInputSingle', args: [{ tokenIn: WETH, tokenOut: USDC, fee: best.fee, recipient: acct.address, amountIn, amountOutMinimum: min, sqrtPriceLimitX96: 0n }] });
  const r = await cdp.evm.sendTransaction({ address: acct.address, network: 'ethereum-sepolia', transaction: { to: ROUTER, data, value: amountIn } });
  const rc = await pc.waitForTransactionReceipt({ hash: r.transactionHash, timeout: 180000 });
  const usdc = await pc.readContract({ address: USDC, abi: erc20, functionName: 'balanceOf', args: [acct.address] });
  console.log(rc.status, r.transactionHash, 'executor usdc on ethereum sepolia', Number(usdc) / 1e6);
})().catch((e) => console.log('error', String(e.message || e).slice(0, 250)));
