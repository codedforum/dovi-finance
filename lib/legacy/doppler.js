"use strict";
// One shared Doppler SDK instance and one public client for the whole server.
// Building a fresh client per request makes every launch preview re-open a
// connection to the node for no gain.
const { DopplerSDK } = require("@whetstone-research/doppler-sdk/evm");
const { createPublicClient, http } = require("viem");
const { base } = require("viem/chains");
const cfg = require("./launch-config");

let _pc = null, _sdk = null;

function publicClient() {
  if (!_pc) _pc = createPublicClient({ chain: base, transport: http(cfg.rpcUrl()) });
  return _pc;
}
function sdk() {
  if (!_sdk) _sdk = new DopplerSDK({ publicClient: publicClient(), chainId: cfg.chainId });
  return _sdk;
}

// Chainlink ETH/USD on Base. A market cap is quoted in dollars but the curve is
// built in the numeraire, so the two need a rate and a stale one misprices the launch.
const ETH_USD_FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
const FEED_ABI = [{
  name: "latestRoundData", type: "function", stateMutability: "view", inputs: [],
  outputs: [{ type: "uint80" }, { type: "int256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint80" }],
}];
let _eth = { usd: 0, at: 0 };
async function ethUsd() {
  if (_eth.usd > 0 && Date.now() - _eth.at < 300000) return _eth.usd;
  const r = await publicClient().readContract({ address: ETH_USD_FEED, abi: FEED_ABI, functionName: "latestRoundData" });
  const answer = BigInt(r[1]);
  if (answer <= 0n) throw new Error("ETH/USD feed returned a non positive price");
  _eth = { usd: Number(answer) / 1e8, at: Date.now() };
  return _eth.usd;
}

// The USD price of one unit of the asset a launch is priced in.
async function numerairePriceUsd(key) {
  return key === "USDC" ? 1 : await ethUsd();
}

module.exports = { publicClient, sdk, ethUsd, numerairePriceUsd };
