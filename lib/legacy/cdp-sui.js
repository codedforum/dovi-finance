"use strict";
// DOVI Sui on CDP with NO key export. Sui supports secp256k1 (flag 0x01) and the
// CDP EVM key IS secp256k1 with a native signHash, so the Sui address derives
// from the CDP EVM key and Sui txns are signed via cdp.evm.signHash. Native, no
// export. (The Solana ed25519 key serves the Solana chain separately.)
const crypto = require("crypto");
const blake = require("blakejs");
const { Secp256k1PublicKey } = require("@mysten/sui/keypairs/secp256k1");
const { recoverPublicKey, hexToBytes, hashMessage } = require("viem");
const N = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
const sha256 = (d) => new Uint8Array(crypto.createHash("sha256").update(Buffer.from(d)).digest());
const blake2b256 = (d) => blake.blake2b(d, null, 32);

// Recover the compressed secp256k1 pubkey of a CDP EVM account (one signHash).
async function evmPubkey(cdp, evmAddress) {
  const probe = "0x" + "22".repeat(32);
  const { signature } = await cdp.evm.signHash({ address: evmAddress, hash: probe });
  const ub = hexToBytes(await recoverPublicKey({ hash: probe, signature }));
  const x = ub.slice(1, 33), y = ub.slice(33, 65);
  return new Uint8Array([(y[31] & 1) ? 0x03 : 0x02, ...x]);
}
function suiAddressFromSecpPubkey(compressedPubkey) {
  return new Secp256k1PublicKey(compressedPubkey).toSuiAddress();
}
// Sign a Sui intent message with the CDP EVM key via signHash. No export.
async function signSuiViaSignHash({ cdp, evmAddress, pubkey, intentMessageBytes }) {
  const digest = "0x" + Buffer.from(sha256(blake2b256(intentMessageBytes))).toString("hex");
  const { signature } = await cdp.evm.signHash({ address: evmAddress, hash: digest });
  const bytes = hexToBytes(signature);
  const r = bytes.slice(0, 32);
  let sVal = BigInt("0x" + Buffer.from(bytes.slice(32, 64)).toString("hex"));
  if (sVal > N / 2n) sVal = N - sVal; // low-s
  const sBuf = Buffer.from(sVal.toString(16).padStart(64, "0"), "hex");
  return Buffer.concat([Buffer.from([0x01]), Buffer.from(r), Buffer.from(sBuf), Buffer.from(pubkey)]).toString("base64");
}
// Sui address from a client EVM signature (probe hash + sig) -> recover pubkey.
async function suiAddressFromEvmSig(hash, signature) {
  const ub = hexToBytes(await recoverPublicKey({ hash, signature }));
  const x = ub.slice(1, 33), y = ub.slice(33, 65);
  return suiAddressFromSecpPubkey(new Uint8Array([(y[31] & 1) ? 0x03 : 0x02, ...x]));
}
async function suiAddressFromEvmMessageSig(message, signature) {
  return suiAddressFromEvmSig(hashMessage(message), signature); // EIP-191
}
module.exports = { evmPubkey, suiAddressFromSecpPubkey, signSuiViaSignHash, suiAddressFromEvmSig, suiAddressFromEvmMessageSig };
