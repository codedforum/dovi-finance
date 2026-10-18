"use strict";
// Build a DOVI token launch as an unsigned transaction for the caller's CDP wallet.
//
// The launch runs through Doppler's Airlock: Doppler deploys the token, initialises
// the Uniswap v4 pool behind its own hook, and holds the liquidity curve. DOVI
// supplies the parameters and hands the caller calldata to sign. There is no DOVI
// factory, no DOVI hook and no DOVI token bytecode in this path any more.
const { parseUnits, getAddress } = require("viem");
const { WAD } = require("@whetstone-research/doppler-sdk/evm");
const cfg = require("./launch-config");
const { sdk, numerairePriceUsd } = require("./doppler");

// Share of supply that goes onto the curve. The remainder stays with the creator.
const DEFAULT_SALE_BPS = 9000;

// The curve ladder. The first entry's start is the launch price, the entries must
// be contiguous, the shares must total 1e18, and the last one runs to 'max' so the
// price stays continuous once the bonding curve is exhausted.
function buildCurves(startMcap) {
  const mid = startMcap * 10;
  return [
    { marketCap: { start: startMcap, end: mid }, numPositions: 10, shares: (WAD * 60n) / 100n },
    { marketCap: { start: mid, end: "max" }, numPositions: 1, shares: (WAD * 40n) / 100n },
  ];
}

async function buildLaunch(p) {
  if (!p || !p.name || !p.symbol || !p.supply || !p.fdv || !p.founder) {
    throw new Error("name, symbol, supply, fdv and founder are all required");
  }
  const founder = getAddress(p.founder);
  const pairKey = cfg.paired[p.paired] ? p.paired : "ETH";
  const pi = cfg.paired[pairKey];

  const initialSupply = parseUnits(String(p.supply), 18);
  if (initialSupply <= 0n) throw new Error("supply must be above zero");
  const saleBps = BigInt(p.liquidityBps ?? DEFAULT_SALE_BPS);
  if (saleBps <= 0n || saleBps > 10000n) throw new Error("liquidityBps must be between 1 and 10000");
  const numTokensToSell = (initialSupply * saleBps) / 10000n;

  const startMcap = Math.round(Number(p.fdv));
  if (!isFinite(startMcap) || startMcap <= 0) throw new Error("fdv must be above zero");

  const s = sdk();
  const builder = s.buildMulticurveAuction()
    .tokenConfig({
      name: p.name,
      symbol: p.symbol,
      tokenURI: p.tokenURI || "https://dovi.corvoedge.xyz/token/" + encodeURIComponent(p.symbol) + ".json",
    })
    .saleConfig({ initialSupply, numTokensToSell, numeraire: getAddress(pi.address) })
    .withCurves({ numerairePrice: await numerairePriceUsd(pairKey), curves: buildCurves(startMcap) })
    .withGovernance({ type: "noOp" })
    .withMigration({ type: "uniswapV2" })
    .withUserAddress(founder);

  // A dev buy rides in the same transaction, so the creator is not front run by
  // whoever is watching the mempool for a new pool.
  const devBuy = p.devBuyAmount ? parseUnits(String(p.devBuyAmount), pi.decimals) : 0n;
  if (devBuy > 0n) builder.withDevBuy({ exactAmountIn: devBuy });

  const params = builder.build();
  const prepared = await s.factory.prepareCreateMulticurve(params, { account: founder });
  const pred = prepared.prediction;

  return {
    to: prepared.transaction.to,
    data: prepared.transaction.data,
    value: prepared.transaction.value.toString(),
    approve: prepared.approvalTransaction
      ? { to: prepared.approvalTransaction.to, data: prepared.approvalTransaction.data, value: prepared.approvalTransaction.value.toString() }
      : null,
    tokenAddr: pred.tokenAddress,
    poolId: pred.poolId,
    poolKey: pred.poolKey,
    tokenIsCurrency0: pred.tokenIsCurrency0,
    governance: pred.governanceAddress,
    paired: getAddress(pi.address),
    pairedSymbol: pi.symbol,
    airlock: prepared.airlock,
    supply: initialSupply.toString(),
    onCurve: numTokensToSell.toString(),
    startMarketCapUsd: startMcap,
    gas: prepared.gasEstimate && prepared.gasEstimate.gas ? prepared.gasEstimate.gas.toString() : null,
    gasStatus: prepared.gasEstimate ? prepared.gasEstimate.status : null,
  };
}

module.exports = { buildLaunch };
