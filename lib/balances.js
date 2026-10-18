"use strict";
// Read the user's real stablecoin balance across all five chains and sum it into
// one dollar figure. Balances are public on-chain data, so the client passes its
// addresses and the server just reads them. USDC on Base/Arc/Solana/Sui, USDG on
// Robinhood, all 6 decimals and treated as ~1 dollar each.
const { createPublicClient, http } = require("viem");
const https = require("https");
const { SuiJsonRpcClient } = require("@mysten/sui/jsonRpc");
const { NETWORKS } = require("./evm-send");

const SUI_USDC_TYPE = process.env.SUI_USDC_TYPE || "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";
const SUI_RPC = process.env.SUI_RPC_URL || "https://sui-mainnet-endpoint.blockvision.org";
const SOL_RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const SOL_USDC_MINT = process.env.SOLANA_USDC_MINT || "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const ERC20_BAL = [{ name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] }];

function withTimeout(p, ms) { return Promise.race([Promise.resolve(p), new Promise((res) => setTimeout(() => res(0), ms))]).catch(() => 0); }

async function evmBalance(chain, addr) {
  const n = NETWORKS[chain];
  if (!n || !n.token || !addr) return 0;
  const c = createPublicClient({ transport: http(n.rpc) });
  const bal = await c.readContract({ address: n.token, abi: ERC20_BAL, functionName: "balanceOf", args: [addr] });
  return Number(bal) / 10 ** n.decimals;
}
async function suiBalance(addr) {
  if (!addr) return 0;
  const c = new SuiJsonRpcClient({ url: SUI_RPC });
  const r = await c.getBalance({ owner: addr, coinType: SUI_USDC_TYPE });
  return Number(r.totalBalance) / 1e6;
}
function solBalance(addr) {
  return new Promise((resolve) => {
    if (!addr) return resolve(0);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [addr, { mint: SOL_USDC_MINT }, { encoding: "jsonParsed" }] });
    const u = new URL(SOL_RPC);
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (r) => {
      let d = ""; r.on("data", (c) => (d += c)); r.on("end", () => {
        try {
          const accs = ((JSON.parse(d).result || {}).value) || [];
          let sum = 0;
          for (const a of accs) { const ui = a.account.data.parsed.info.tokenAmount.uiAmount; if (ui) sum += ui; }
          resolve(sum);
        } catch (e) { resolve(0); }
      });
    });
    req.on("error", () => resolve(0));
    req.write(body); req.end();
  });
}

async function getBalances({ evm, solana, sui }) {
  const [base, arc, robinhood, sol, s] = await Promise.all([
    withTimeout(evmBalance("base", evm), 7000),
    withTimeout(evmBalance("arc", evm), 7000),
    withTimeout(evmBalance("robinhood", evm), 7000),
    withTimeout(solBalance(solana), 7000),
    withTimeout(suiBalance(sui), 7000),
  ]);
  const chains = { base, arc, robinhood, solana: sol, sui: s };
  const total = base + arc + robinhood + sol + s;
  return { chains, total, currency: "USD" };
}
module.exports = { getBalances };
