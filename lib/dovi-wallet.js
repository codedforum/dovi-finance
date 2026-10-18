"use strict";
// DOVI multi-chain wallet on Coinbase CDP, ONE identity per user, no key export.
//   EVM key (secp256k1) -> Base, Robinhood, Arc (native) AND Sui (via signHash).
//   ed25519 key         -> Solana (native).
const { CdpClient } = require("@coinbase/cdp-sdk");
const { evmPubkey, suiAddressFromSecpPubkey } = require("./cdp-sui");
const EVM_CHAINS = ["base", "robinhood", "arc"];
function cdp() { return new CdpClient(); }
async function getWallet(userId) {
  const c = cdp();
  const name = "dovi-" + String(userId).replace(/[^a-zA-Z0-9-]/g, "").slice(0, 32);
  const [evm, sol] = await Promise.all([
    c.evm.getOrCreateAccount({ name }),
    c.solana.getOrCreateAccount({ name }),
  ]);
  const pubkey = await evmPubkey(c, evm.address);
  return {
    userId, name,
    evmAddress: evm.address,
    solanaAddress: sol.address,
    suiAddress: suiAddressFromSecpPubkey(pubkey),
    chains: { evm: EVM_CHAINS, solana: "solana", sui: "sui" },
  };
}
module.exports = { getWallet, cdp, EVM_CHAINS };
