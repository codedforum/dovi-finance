"use strict";
// DOVI Sui USDC transfer with NO key export. The server builds a programmable
// transaction, hashes it (sha256(blake2b256(intentMessage))), the client signs
// that 32-byte hash with its CDP EVM secp256k1 key (signEvmHash), and the server
// assembles the Sui secp256k1 signature (flag 0x01 || r||low-s || pubkey) and
// broadcasts. Public fullnode JSON-RPC is deprecated, so point at a provider
// that still serves it.
const crypto = require("crypto");
const blake = require("blakejs");
// @mysten/sui v2 renamed the JSON-RPC client to SuiJsonRpcClient under /jsonRpc.
const { SuiJsonRpcClient } = require("@mysten/sui/jsonRpc");
const { Transaction } = require("@mysten/sui/transactions");
const { recoverPublicKey, hexToBytes } = require("viem");

const RPC = process.env.SUI_RPC_URL || "https://sui-mainnet-endpoint.blockvision.org";
const USDC_TYPE = process.env.SUI_USDC_TYPE || "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";
const DECIMALS = 6;
const N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
const client = new SuiJsonRpcClient({ url: RPC });
const sha256 = (d) => crypto.createHash("sha256").update(Buffer.from(d)).digest();
const blake2b256 = (d) => Buffer.from(blake.blake2b(d, null, 32));

function toUnits(amount) {
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("bad amount");
  const [w, f = ""] = s.split(".");
  const frac = (f + "000000").slice(0, DECIMALS);
  return BigInt(w) * 1000000n + BigInt(frac || "0");
}

async function buildTransfer({ from, to, amount }) {
  if (!from || !to) throw new Error("from and to required");
  if (!/^0x[0-9a-fA-F]{64}$/.test(to)) throw new Error("recipient must be a Sui 0x address");
  const micro = toUnits(amount);
  if (micro <= 0n) throw new Error("amount must be greater than 0");
  // gather the sender's USDC coins (paginated)
  const coins = [];
  let cursor = null;
  do {
    const page = await client.getCoins({ owner: from, coinType: USDC_TYPE, cursor });
    coins.push(...page.data);
    cursor = page.hasNextPage ? page.nextPageCursor : null;
  } while (cursor);
  const total = coins.reduce((a, c) => a + BigInt(c.balance), 0n);
  if (total < micro) throw new Error("insufficient USDC on Sui (have " + (Number(total) / 1e6) + ", need " + amount + ")");
  const tx = new Transaction();
  tx.setSender(from);
  const primary = tx.object(coins[0].coinObjectId);
  if (coins.length > 1) tx.mergeCoins(primary, coins.slice(1).map((c) => tx.object(c.coinObjectId)));
  const [out] = tx.splitCoins(primary, [micro]);
  tx.transferObjects([out], to);
  const txBytes = await tx.build({ client }); // selects SUI gas coins on `from`
  const intent = new Uint8Array([0, 0, 0, ...txBytes]); // TransactionData intent
  const hash = "0x" + sha256(blake2b256(intent)).toString("hex");
  return { txBytes: Buffer.from(txBytes).toString("base64"), hash };
}

async function assembleSig(hashHex, signature) {
  const pubHex = await recoverPublicKey({ hash: hashHex, signature });
  const ub = hexToBytes(pubHex);
  const x = ub.slice(1, 33), y = ub.slice(33, 65);
  const pub = new Uint8Array([(y[31] & 1) ? 0x03 : 0x02, ...x]);
  const sig = hexToBytes(signature.startsWith("0x") ? signature : "0x" + signature);
  const r = sig.slice(0, 32);
  let sVal = BigInt("0x" + Buffer.from(sig.slice(32, 64)).toString("hex"));
  if (sVal > N / 2n) sVal = N - sVal; // low-s
  const sBuf = Buffer.from(sVal.toString(16).padStart(64, "0"), "hex");
  return Buffer.concat([Buffer.from([0x01]), Buffer.from(r), sBuf, Buffer.from(pub)]).toString("base64");
}

async function submitTransfer({ txBytes, signature, hash }) {
  const suiSig = await assembleSig(hash, signature);
  const r = await client.executeTransactionBlock({
    transactionBlock: txBytes,
    signature: suiSig,
    options: { showEffects: true },
  });
  const st = r.effects && r.effects.status && r.effects.status.status;
  if (st && st !== "success") throw new Error("sui tx failed: " + JSON.stringify(r.effects.status));
  return { hash: r.digest, explorer: "https://suiscan.xyz/mainnet/tx/" + r.digest };
}

module.exports = { buildTransfer, submitTransfer, USDC_TYPE, RPC };
