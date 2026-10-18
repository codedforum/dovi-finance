"use strict";
// Chain and address configuration for DOVI token launches and trades.
//
// DOVI no longer runs a launchpad, a token factory, a swap router or a Uniswap v4
// hook of its own. Launches go through Doppler's Airlock and trades go through the
// Doppler-compatible Universal Router, so every address below is read from the
// Doppler SDK rather than pinned here. An address list that is maintained by hand
// is an address list that drifts from the protocol it points at.
const { getAddresses } = require("@whetstone-research/doppler-sdk/evm");

const CHAIN_ID = 8453; // Base. Doppler is also live on Ethereum, Arbitrum, Monad and Robinhood.

// The Coinbase node is used when it is configured, because a public endpoint
// rejects the wider eth_call and log queries these builders depend on.
function rpcUrl() {
  return process.env.CDP_NODE_RPC || process.env.BASE_RPC || "https://mainnet.base.org";
}

const doppler = getAddresses(CHAIN_ID);

// The assets a launch can be priced in. numerairePrice is the USD value of one
// unit, which is what turns a market cap into a tick range.
const paired = {
  ETH: { address: doppler.weth, symbol: "WETH", decimals: 18, usdFeed: "chainlink-eth" },
  USDC: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", decimals: 6, usdFeed: "one" },
};

module.exports = {
  chainId: CHAIN_ID,
  rpcUrl,
  paired,
  // Exposed for the client so it can link to the right explorer entries.
  airlock: doppler.airlock,
  universalRouter: doppler.universalRouter,
  permit2: doppler.permit2,
  poolManager: doppler.poolManager,
  doppler,
};
