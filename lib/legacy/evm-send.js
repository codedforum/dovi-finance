"use strict";
// DOVI EVM USDC transfers for chains CDP does not natively send (Arc, Robinhood).
// Pattern with no key export: the server builds and hashes an EIP-1559 ERC20
// transfer, the client signs the 32-byte hash with its CDP embedded wallet
// (signEvmHash), the server assembles the signed tx and broadcasts it via the
// chain RPC. Base keeps CDP's native USDC send in the client.
const { createPublicClient, http, encodeFunctionData, serializeTransaction, keccak256 } = require("viem");

// Verified testnet params (chain ids, token addresses and decimals confirmed
// on-chain). Arc's stablecoin is USDC, Robinhood Chain's is USDG (Global Dollar,
// Paxos), both 6 decimals. `token` is the ERC20 to transfer.
const NETWORKS = {
  arc: { chainId: 5042002, rpc: process.env.ARC_RPC_URL || "https://rpc.testnet.arc.network", token: "0x3600000000000000000000000000000000000000", symbol: "USDC", decimals: 6, explorer: "https://testnet.arcscan.app/tx/" },
  robinhood: { chainId: 46630, rpc: process.env.ROBINHOOD_RPC_URL || "https://rpc.testnet.chain.robinhood.com", token: process.env.ROBINHOOD_USDG || "0x7E955252E15c84f5768B83c41a71F9eba181802F", symbol: "USDG", decimals: 6, explorer: "https://explorer.testnet.chain.robinhood.com/tx/" },
  base: { chainId: 8453, rpc: process.env.BASE_RPC_URL || "https://mainnet.base.org", token: process.env.BASE_USDC || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", decimals: 6, explorer: "https://basescan.org/tx/" },
};
const ERC20_TRANSFER = [{ name: "transfer", type: "function", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] }];

function net(chain) { const n = NETWORKS[chain]; if (!n) throw new Error("unknown chain " + chain); return n; }
function pub(n) { return createPublicClient({ transport: http(n.rpc) }); }
function toUnits(amount, decimals) {
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("bad amount");
  const [w, f = ""] = s.split(".");
  const frac = (f + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(w) * (10n ** BigInt(decimals)) + BigInt(frac || "0");
}
function hexToBytes(h) { h = String(h).replace(/^0x/, ""); const a = new Uint8Array(h.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }

async function buildTransfer({ chain, from, to, amount }) {
  const n = net(chain);
  if (!n.token) throw new Error(n.symbol + " is not on " + chain + " testnet yet");
  if (!from || !to) throw new Error("from and to required");
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("recipient must be a 0x address on " + chain);
  const value = toUnits(amount, n.decimals);
  if (value <= 0n) throw new Error("amount must be greater than 0");
  const data = encodeFunctionData({ abi: ERC20_TRANSFER, functionName: "transfer", args: [to, value] });
  const c = pub(n);
  const [nonce, fees] = await Promise.all([
    c.getTransactionCount({ address: from, blockTag: "pending" }),
    c.estimateFeesPerGas().catch(() => null),
  ]);
  let gas;
  try { gas = await c.estimateGas({ account: from, to: n.token, data }); } catch (e) { gas = 120000n; }
  gas = gas + gas / 5n; // 20% headroom
  // Some L2s (Robinhood) report a sub-gwei fee cap and a 0 tip; 0n is a valid
  // value, so test for null (not falsiness) and never let the tip exceed the cap.
  const maxFeePerGas = (fees && fees.maxFeePerGas != null) ? fees.maxFeePerGas : 1000000000n;
  let maxPriorityFeePerGas = (fees && fees.maxPriorityFeePerGas != null) ? fees.maxPriorityFeePerGas : maxFeePerGas / 2n;
  if (maxPriorityFeePerGas > maxFeePerGas) maxPriorityFeePerGas = maxFeePerGas;
  const tx = { type: "eip1559", chainId: n.chainId, nonce: Number(nonce), to: n.token, value: 0n, data, gas, maxFeePerGas, maxPriorityFeePerGas };
  const hash = keccak256(serializeTransaction(tx));
  const unsigned = { chainId: n.chainId, nonce: Number(nonce), to: n.token, data, gas: "0x" + gas.toString(16), maxFeePerGas: "0x" + maxFeePerGas.toString(16), maxPriorityFeePerGas: "0x" + maxPriorityFeePerGas.toString(16) };
  return { hash, unsigned, symbol: n.symbol };
}

async function submitTransfer({ chain, unsigned, signature }) {
  const n = net(chain);
  const tx = { type: "eip1559", chainId: unsigned.chainId, nonce: unsigned.nonce, to: unsigned.to, value: 0n, data: unsigned.data, gas: BigInt(unsigned.gas), maxFeePerGas: BigInt(unsigned.maxFeePerGas), maxPriorityFeePerGas: BigInt(unsigned.maxPriorityFeePerGas) };
  const b = hexToBytes(signature.startsWith("0x") ? signature : "0x" + signature);
  const r = "0x" + Buffer.from(b.slice(0, 32)).toString("hex");
  const s = "0x" + Buffer.from(b.slice(32, 64)).toString("hex");
  const v = b[64];
  const yParity = v === 27 ? 0 : v === 28 ? 1 : (v === 0 || v === 1 ? v : v % 2);
  const raw = serializeTransaction(tx, { r, s, yParity });
  const hash = await pub(n).sendRawTransaction({ serializedTransaction: raw });
  return { hash, explorer: n.explorer + hash };
}

module.exports = { buildTransfer, submitTransfer, NETWORKS };
