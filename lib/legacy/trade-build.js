"use strict";
// Build a buy or sell of a Doppler launched token as unsigned transactions for the
// caller's CDP wallet.
//
// The pool is a plain Uniswap v4 pool behind Doppler's hook, so the swap goes through
// the Doppler compatible Universal Router. DOVI has no router of its own any more.
//
// 🚨 Each Universal Router deployment is bound to one v4 PoolManager. The address is
// read from the Doppler SDK for this chain and must not be swapped for another
// same chain router, where the pool is simply not initialised.
const { encodeAbiParameters, parseAbiParameters, encodeFunctionData, getAddress, parseUnits, erc20Abi } = require("viem");
const cfg = require("./launch-config");
const { sdk, publicClient } = require("./doppler");

// Universal Router commands and v4 router actions, taken from Uniswap's own SDKs.
const CMD_WRAP_ETH = 0x0b, CMD_V4_SWAP = 0x10;
const ACT_SWAP_EXACT_IN_SINGLE = 0x06, ACT_SETTLE = 0x0b, ACT_SETTLE_ALL = 0x0c, ACT_TAKE_ALL = 0x0f;
const ROUTER_AS_RECIPIENT = "0x0000000000000000000000000000000000000002";
const DEFAULT_SLIPPAGE_BPS = 300; // 3%

const UR_ABI = [{
  name: "execute", type: "function", stateMutability: "payable",
  inputs: [{ name: "commands", type: "bytes" }, { name: "inputs", type: "bytes[]" }, { name: "deadline", type: "uint256" }],
  outputs: [],
}];
// SWAP_EXACT_IN_SINGLE decodes ONE struct, so the five fields sit inside a tuple.
// Passing them as five top level parameters encodes to different bytes and the
// router reverts inside Permit2 with a misleading AllowanceExpired.
const EXACT_IN_SINGLE = [{
  type: "tuple", components: [
    { name: "poolKey", type: "tuple", components: [
      { name: "currency0", type: "address" }, { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] },
    { name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint128" },
    { name: "amountOutMinimum", type: "uint128" }, { name: "hookData", type: "bytes" }],
}];
const PERMIT2_ABI = [{
  name: "approve", type: "function", stateMutability: "nonpayable",
  inputs: [{ name: "token", type: "address" }, { name: "spender", type: "address" },
           { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }],
  outputs: [],
}];

const sameAddr = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function buildTrade(p) {
  if (!p || !p.token || !p.side || !p.amount || !p.to) throw new Error("token, side, amount and to are all required");
  const token = getAddress(p.token);
  const to = getAddress(p.to);
  const buy = p.side === "buy";

  const s = sdk();
  const pool = await s.getMulticurvePool(token);
  const st = await pool.getState();
  const key = st.poolKey;

  const currencyIn = buy ? st.numeraire : st.asset;
  const currencyOut = buy ? st.asset : st.numeraire;
  const zeroForOne = sameAddr(currencyIn, key.currency0);
  if (!zeroForOne && !sameAddr(currencyIn, key.currency1)) throw new Error("input currency is not part of this pool");

  const inDecimals = buy
    ? (sameAddr(st.numeraire, cfg.paired.USDC.address) ? 6 : 18)
    : await publicClient().readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).catch(() => 18);
  const amountIn = parseUnits(String(p.amount), Number(inDecimals));
  if (amountIn <= 0n) throw new Error("amount must be above zero");

  let quoted;
  try {
    quoted = await s.quoter.quoteExactInputV4({ poolKey: key, zeroForOne, exactAmount: amountIn, hookData: "0x" });
  } catch (e) {
    // A one sided curve holds no numeraire until people have bought, so a sell has
    // nothing to pay out and the pool manager reverts. That is the launch working as
    // designed, not a failure of this build, and it must not read as a broken app.
    if (!buy) throw new Error("This pool cannot be sold into yet. A new launch holds no " + (cfg.paired.ETH.symbol) + " until buyers arrive, so there is nothing to pay a seller with.");
    throw new Error("No quote for this pool right now");
  }
  const slippageBps = BigInt(p.slippageBps ?? DEFAULT_SLIPPAGE_BPS);
  const minOut = (quoted.amountOut * (10000n - slippageBps)) / 10000n;

  const swapParams = encodeAbiParameters(EXACT_IN_SINGLE, [{
    poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, hookData: "0x",
  }]);
  const takeAll = encodeAbiParameters(parseAbiParameters("address currency, uint256 minAmount"), [currencyOut, minOut]);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);

  const nativeIn = buy && sameAddr(currencyIn, cfg.doppler.weth);
  let commands, inputs, value = 0n, approvals = [];

  if (nativeIn) {
    // Wrap the caller's ETH inside the router and let the router settle it. No token
    // approval and no Permit2 allowance are involved, so a buy is a single signature.
    const settle = encodeAbiParameters(
      parseAbiParameters("address currency, uint256 amount, bool payerIsUser"), [currencyIn, amountIn, false]);
    const actions = "0x" + [ACT_SWAP_EXACT_IN_SINGLE, ACT_SETTLE, ACT_TAKE_ALL].map((x) => x.toString(16).padStart(2, "0")).join("");
    const v4Input = encodeAbiParameters(parseAbiParameters("bytes actions, bytes[] params"), [actions, [swapParams, settle, takeAll]]);
    const wrapInput = encodeAbiParameters(parseAbiParameters("address recipient, uint256 amount"), [ROUTER_AS_RECIPIENT, amountIn]);
    commands = "0x" + [CMD_WRAP_ETH, CMD_V4_SWAP].map((x) => x.toString(16).padStart(2, "0")).join("");
    inputs = [wrapInput, v4Input];
    value = amountIn;
  } else {
    // An ERC-20 input is pulled by the router through Permit2, which needs the token
    // approved to Permit2 and then Permit2 approved to the router. Both are ordinary
    // transactions sized to this trade, never unlimited.
    const settleAll = encodeAbiParameters(parseAbiParameters("address currency, uint256 maxAmount"), [currencyIn, amountIn]);
    const actions = "0x" + [ACT_SWAP_EXACT_IN_SINGLE, ACT_SETTLE_ALL, ACT_TAKE_ALL].map((x) => x.toString(16).padStart(2, "0")).join("");
    const v4Input = encodeAbiParameters(parseAbiParameters("bytes actions, bytes[] params"), [actions, [swapParams, settleAll, takeAll]]);
    commands = "0x" + CMD_V4_SWAP.toString(16).padStart(2, "0");
    inputs = [v4Input];
    const expiration = Math.floor(Date.now() / 1000) + 1800;
    approvals = [
      { to: currencyIn, value: "0", label: "approve the token to Permit2",
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [cfg.permit2, amountIn] }) },
      { to: cfg.permit2, value: "0", label: "allow the router to spend it",
        data: encodeFunctionData({ abi: PERMIT2_ABI, functionName: "approve", args: [currencyIn, cfg.universalRouter, amountIn, expiration] }) },
    ];
  }

  const data = encodeFunctionData({ abi: UR_ABI, functionName: "execute", args: [commands, inputs, deadline] });
  return {
    approvals,
    swap: { to: cfg.universalRouter, data, value: value.toString() },
    side: p.side,
    amountIn: amountIn.toString(),
    expectedOut: quoted.amountOut.toString(),
    minOut: minOut.toString(),
    slippageBps: Number(slippageBps),
    poolKey: key,
    currencyIn, currencyOut,
    deliversWrapped: !buy,   // a sell pays out WETH, not native ETH
    router: cfg.universalRouter,
  };
}

module.exports = { buildTrade };
