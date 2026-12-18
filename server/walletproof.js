'use strict';
/* Proof that whoever is signed in really controls the wallet address on the account.

   The wallet signs an EIP-712 binding that names the DOVI user id and what it is for, so a
   signature cannot be replayed onto another account or another action. An EOA is checked with
   verifyTypedData. A Coinbase smart account validates through ERC-1271: its owner signs the
   replay-safe wrapper and the account is asked isValidSignature. */

const { hashTypedData, verifyTypedData, getAddress } = require('viem');

const DOMAIN_NAME = 'DOVI';
const DOMAIN_VERSION = '1';
const MAGIC = '0x1626ba7e';
const CLIENTS = new WeakMap();

const IS_VALID_SIGNATURE_ABI = [{
  name: 'isValidSignature',
  type: 'function',
  stateMutability: 'view',
  inputs: [{ name: 'hash', type: 'bytes32' }, { name: 'signature', type: 'bytes' }],
  outputs: [{ name: 'magicValue', type: 'bytes4' }],
}];

function bindingTypedData({ userId, chainId, purpose = 'autopay' }) {
  return {
    domain: { name: DOMAIN_NAME, version: DOMAIN_VERSION, chainId: Number(chainId) },
    types: { DoviWalletBinding: [{ name: 'userId', type: 'uint256' }, { name: 'purpose', type: 'string' }] },
    primaryType: 'DoviWalletBinding',
    message: { userId: BigInt(userId), purpose: String(purpose) },
  };
}

/* The wrapper a Coinbase smart account validates: the message hash under the account itself.
   Shared with POST /api/wallet/typed-data so the two can never disagree. */
function replaySafeFor(typedData, address, chainId) {
  return {
    domain: { name: 'Coinbase Smart Wallet', version: '1', chainId: Number(chainId), verifyingContract: getAddress(String(address)) },
    types: {
      EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }],
      CoinbaseSmartWalletMessage: [{ name: 'hash', type: 'bytes32' }],
    },
    primaryType: 'CoinbaseSmartWalletMessage',
    message: { hash: hashTypedData(typedData) },
  };
}

function publicClient(ctx) {
  let c = CLIENTS.get(ctx);
  if (c) return c;
  const { createPublicClient, http } = require('viem');
  const { base, baseSepolia } = require('viem/chains');
  c = createPublicClient({ chain: ctx.cfg.base.chainId === 84532 ? baseSepolia : base, transport: http(ctx.cfg.base.rpc) });
  CLIENTS.set(ctx, c);
  return c;
}

/* True only for a signature over THIS user and THIS purpose, made by THIS address. */
async function verifyBinding(ctx, { address, userId, purpose = 'autopay', signature, mode = null }) {
  if (!address || !userId || !signature) return false;
  const a = getAddress(String(address));
  const td = bindingTypedData({ userId, chainId: ctx.cfg.base.chainId, purpose });
  const sig = String(signature);

  /* An EOA signature is checked first because it costs no network call. */
  try {
    const ok = await verifyTypedData({ address: a, domain: td.domain, types: td.types, primaryType: td.primaryType, message: td.message, signature: sig });
    if (ok) return true;
  } catch { /* not an EOA signature, try the smart account */ }
  if (String(mode || '') === 'eoa') return false;

  const hash = hashTypedData(replaySafeFor(td, a, ctx.cfg.base.chainId));
  try {
    if (typeof ctx.chain.isValidSignature === 'function') {
      return !!(await ctx.chain.isValidSignature({ address: a, hash, signature: sig }));
    }
    const magic = await publicClient(ctx).readContract({ address: a, abi: IS_VALID_SIGNATURE_ABI, functionName: 'isValidSignature', args: [hash, sig] });
    return String(magic).toLowerCase() === MAGIC;
  } catch { return false; }
}

module.exports = { bindingTypedData, replaySafeFor, verifyBinding, MAGIC };
