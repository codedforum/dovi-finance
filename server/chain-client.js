'use strict';
const abi = require('./abi/DoviClaim.json');

const ERC20_ABI = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
];

function makeChainClient(cfg) {
  const { createPublicClient, http, parseAbiItem } = require('viem');
  const { base } = require('viem/chains');
  const pc = createPublicClient({ chain: base, transport: http(cfg.base.rpc) });
  const address = cfg.claim.contract;
  return {
    async readClaim(id) {
      const r = await pc.readContract({ address, abi, functionName: 'claims', args: [id] });
      return { sender: r[0], amount: BigInt(r[1]), fee: BigInt(r[2]), expiry: Number(r[3]), status: Number(r[4]), recipientHash: r[5] };
    },
    async usdcBalance(owner) { return pc.readContract({ address: cfg.base.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] }); },
    async blockNumber() { return pc.getBlockNumber(); },
    async getEvents(fromBlock, toBlock) {
      const logs = await pc.getLogs({ address, fromBlock, toBlock, events: [
        parseAbiItem('event ClaimCreated(bytes32 indexed id,address indexed sender,bytes32 recipientHash,uint96 amount,uint96 fee,uint64 expiry)'),
        parseAbiItem('event ClaimClaimed(bytes32 indexed id,address indexed recipient,uint96 amount,uint96 fee)'),
        parseAbiItem('event ClaimReclaimed(bytes32 indexed id,address indexed sender,uint96 returned)'),
      ] });
      return logs.map((l) => ({ name: l.eventName, args: l.args, txHash: l.transactionHash, logIndex: l.logIndex, blockNumber: Number(l.blockNumber) }));
    },
    async blockTime(n) { const b = await pc.getBlock({ blockNumber: BigInt(n) }); return Number(b.timestamp); },
  };
}

module.exports = { makeChainClient, ERC20_ABI, abi };
