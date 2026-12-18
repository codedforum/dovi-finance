'use strict';
const abi = require('./abi/DoviClaim.json');
const abi4 = require('./abi/DoviClaimV4.json');

const POOL_ABI = [
  { type: 'function', name: 'reserveA', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'reserveB', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'quote', stateMutability: 'view', inputs: [{ name: 'tokenIn', type: 'address' }, { name: 'amountIn', type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'swap', stateMutability: 'nonpayable', inputs: [{ name: 'tokenIn', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'minOut', type: 'uint256' }, { name: 'to', type: 'address' }], outputs: [{ type: 'uint256' }] },
];
const ERC20_ABI = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ name: 'o', type: 'address' }, { name: 's', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
];
/* Morpho Blue is one immutable contract at the same address on every chain. Only the
   read side is here: market parameters, totals, one position, and the market oracle. */
const MORPHO_BLUE = '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb';
const MORPHO_ABI = [
  {
    type: 'function', name: 'idToMarketParams', stateMutability: 'view', inputs: [{ name: 'id', type: 'bytes32' }],
    outputs: [{ name: 'loanToken', type: 'address' }, { name: 'collateralToken', type: 'address' }, { name: 'oracle', type: 'address' }, { name: 'irm', type: 'address' }, { name: 'lltv', type: 'uint256' }],
  },
  {
    type: 'function', name: 'market', stateMutability: 'view', inputs: [{ name: 'id', type: 'bytes32' }],
    outputs: [{ name: 'totalSupplyAssets', type: 'uint128' }, { name: 'totalSupplyShares', type: 'uint128' }, { name: 'totalBorrowAssets', type: 'uint128' }, { name: 'totalBorrowShares', type: 'uint128' }, { name: 'lastUpdate', type: 'uint128' }, { name: 'fee', type: 'uint128' }],
  },
  {
    type: 'function', name: 'position', stateMutability: 'view', inputs: [{ name: 'id', type: 'bytes32' }, { name: 'user', type: 'address' }],
    outputs: [{ name: 'supplyShares', type: 'uint256' }, { name: 'borrowShares', type: 'uint128' }, { name: 'collateral', type: 'uint128' }],
  },
];
const ORACLE_ABI = [{ type: 'function', name: 'price', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }];
/* The four events a position changes on, used to turn a signed transaction into a
   receipt the app can trust: the amount comes from the chain, never from the client. */
const IRM_ABI = [{
  type: 'function', name: 'borrowRateView', stateMutability: 'view',
  inputs: [
    { name: 'marketParams', type: 'tuple', components: [{ name: 'loanToken', type: 'address' }, { name: 'collateralToken', type: 'address' }, { name: 'oracle', type: 'address' }, { name: 'irm', type: 'address' }, { name: 'lltv', type: 'uint256' }] },
    { name: 'market', type: 'tuple', components: [{ name: 'totalSupplyAssets', type: 'uint128' }, { name: 'totalSupplyShares', type: 'uint128' }, { name: 'totalBorrowAssets', type: 'uint128' }, { name: 'totalBorrowShares', type: 'uint128' }, { name: 'lastUpdate', type: 'uint128' }, { name: 'fee', type: 'uint128' }] },
  ],
  outputs: [{ type: 'uint256' }],
}];
const CREATE_MARKET_EVENT = {
  type: 'event', name: 'CreateMarket',
  inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'marketParams', type: 'tuple', indexed: false, components: [{ name: 'loanToken', type: 'address' }, { name: 'collateralToken', type: 'address' }, { name: 'oracle', type: 'address' }, { name: 'irm', type: 'address' }, { name: 'lltv', type: 'uint256' }] }],
};
const MORPHO_EVENTS_ABI = [
  { type: 'event', name: 'SupplyCollateral', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'caller', type: 'address', indexed: true }, { name: 'onBehalf', type: 'address', indexed: true }, { name: 'assets', type: 'uint256', indexed: false }] },
  { type: 'event', name: 'WithdrawCollateral', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'caller', type: 'address', indexed: false }, { name: 'onBehalf', type: 'address', indexed: true }, { name: 'receiver', type: 'address', indexed: true }, { name: 'assets', type: 'uint256', indexed: false }] },
  { type: 'event', name: 'Borrow', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'caller', type: 'address', indexed: false }, { name: 'onBehalf', type: 'address', indexed: true }, { name: 'receiver', type: 'address', indexed: true }, { name: 'assets', type: 'uint256', indexed: false }, { name: 'shares', type: 'uint256', indexed: false }] },
  { type: 'event', name: 'Supply', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'caller', type: 'address', indexed: true }, { name: 'onBehalf', type: 'address', indexed: true }, { name: 'assets', type: 'uint256', indexed: false }, { name: 'shares', type: 'uint256', indexed: false }] },
  { type: 'event', name: 'Withdraw', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'caller', type: 'address', indexed: false }, { name: 'onBehalf', type: 'address', indexed: true }, { name: 'receiver', type: 'address', indexed: true }, { name: 'assets', type: 'uint256', indexed: false }, { name: 'shares', type: 'uint256', indexed: false }] },
  { type: 'event', name: 'Repay', inputs: [{ name: 'id', type: 'bytes32', indexed: true }, { name: 'caller', type: 'address', indexed: true }, { name: 'onBehalf', type: 'address', indexed: true }, { name: 'assets', type: 'uint256', indexed: false }, { name: 'shares', type: 'uint256', indexed: false }] },
];

function makeChainClient(cfg, client = null) {
  const { createPublicClient, http, fallback, parseAbiItem, getAddress } = require('viem');
  const { base, baseSepolia } = require('viem/chains');
  const rpcs = Array.isArray(cfg.base.rpcs) && cfg.base.rpcs.length ? cfg.base.rpcs : [cfg.base.rpc];
  const transport = rpcs.length > 1
    ? fallback(rpcs.map((u) => http(u, { timeout: 10000 })), { rank: false })
    : http(rpcs[0], { timeout: 10000 });
  const pc = client || createPublicClient({ chain: cfg.base.chainId === 84532 ? baseSepolia : base, transport });
  const address = cfg.claim.contract;
  return {
    async readClaim(id) {
      const r = await pc.readContract({ address, abi, functionName: 'claims', args: [id] });
      return { sender: r[0], amount: BigInt(r[1]), fee: BigInt(r[2]), expiry: Number(r[3]), status: Number(r[4]), recipientHash: r[5] };
    },
    async readConfig() {
      const rd = (functionName) => pc.readContract({ address, abi, functionName });
      const [feeBps, minFee, minAmount, perClaimCap] = await Promise.all([rd('feeBps'), rd('minFee'), rd('minAmount'), rd('perClaimCap')]);
      return { feeBps: BigInt(feeBps), minFee: BigInt(minFee), minAmount: BigInt(minAmount), perClaimCap: BigInt(perClaimCap) };
    },
    async readTokenClaim(id) {
      const r = await pc.readContract({ address, abi: abi4, functionName: 'tokenClaims', args: [id] });
      return { sender: r[0], token: r[1], amount: BigInt(r[2]), expiry: Number(r[3]), status: Number(r[4]), recipientHash: r[5] };
    },
    async readTokenConfig(token) {
      const r = await pc.readContract({ address, abi: abi4, functionName: 'tokens', args: [token] });
      return { enabled: !!r[0], minAmount: BigInt(r[1]), perClaimCap: BigInt(r[2]), globalCap: BigInt(r[3]), locked: BigInt(r[4]) };
    },
    async tokenBalance(token, owner) { return BigInt(await pc.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] })); },
    async poolReserves(pool) {
      const [a, b] = await Promise.all(['reserveA', 'reserveB'].map((functionName) => pc.readContract({ address: pool, abi: POOL_ABI, functionName })));
      return { a: BigInt(a), b: BigInt(b) };
    },
    async poolFindSwap({ pool, trader, tokenIn, amountIn, lookback = 1200n, step = 190n }) {
      const head = await pc.getBlockNumber();
      const floor = head > lookback ? head - lookback : 0n;
      const event = parseAbiItem('event Swap(address indexed trader,address indexed tokenIn,uint256 amountIn,uint256 amountOut)');
      let hi = head;
      while (hi >= floor) {
        const lo = hi - step + 1n > floor ? hi - step + 1n : floor;
        const logs = await pc.getLogs({ address: pool, event, args: { trader, tokenIn }, fromBlock: lo, toBlock: hi });
        const hit = logs.filter((l) => l.args.amountIn === BigInt(amountIn)).pop();
        if (hit) return { txHash: hit.transactionHash, amountOut: BigInt(hit.args.amountOut) };
        if (lo <= floor) break;
        hi = lo - 1n;
      }
      return null;
    },
    async poolQuote(pool, tokenIn, amountIn) { return BigInt(await pc.readContract({ address: pool, abi: POOL_ABI, functionName: 'quote', args: [tokenIn, amountIn] })); },
    async readLock(id) { try { return Number(await pc.readContract({ address, abi, functionName: 'reclaimAfter', args: [id] })); } catch { return 0; } },
    async usdcBalance(owner) { return pc.readContract({ address: cfg.base.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] }); },
    async readAutoPay(payer) { const r = await pc.readContract({ address, abi, functionName: 'autoPay', args: [payer] }); return { perPayment: BigInt(r[0]), perDay: BigInt(r[1]) }; },
    async readAllowance(owner) { return BigInt(await pc.readContract({ address: cfg.base.usdc, abi: ERC20_ABI, functionName: 'allowance', args: [owner, address] })); },
    /* Any token, any spender: a trade approval goes to a router, not to DOVI. */
    async tokenAllowance(token, owner, spender) {
      // Lowercase first: getAddress validates the checksum of a mixed-case address and throws on
      // one that was lowercased somewhere upstream, which made this read look like an RPC failure.
      const { getAddress } = require('viem');
      const at = (x) => getAddress(String(x).toLowerCase());
      return BigInt(await pc.readContract({ address: at(token), abi: ERC20_ABI, functionName: 'allowance', args: [at(owner), at(spender)] }));
    },
    /* Morpho Blue reads. The market id is the only thing trusted from outside: every
       parameter, price and balance below comes back from the contract itself. */
    async morphoMarketParams(id) {
      const r = await pc.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: 'idToMarketParams', args: [id] });
      return { loanToken: r[0], collateralToken: r[1], oracle: r[2], irm: r[3], lltv: BigInt(r[4]) };
    },
    async morphoMarket(id) {
      const r = await pc.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: 'market', args: [id] });
      return { supplyAssets: BigInt(r[0]), supplyShares: BigInt(r[1]), borrowAssets: BigInt(r[2]), borrowShares: BigInt(r[3]), lastUpdate: Number(r[4]), fee: BigInt(r[5]) };
    },
    async morphoPosition(id, user) {
      const r = await pc.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: 'position', args: [id, getAddress(String(user).toLowerCase())] });
      return { supplyShares: BigInt(r[0]), borrowShares: BigInt(r[1]), collateral: BigInt(r[2]) };
    },
    async oraclePrice(oracle) {
      return BigInt(await pc.readContract({ address: getAddress(String(oracle).toLowerCase()), abi: ORACLE_ABI, functionName: 'price' }));
    },
    /* Every market at once, through Multicall3: one round trip for positions and one for
       totals, instead of two calls per market for the account wide debt cap. */
    async morphoPositions(ids, user) {
      const u = getAddress(String(user).toLowerCase());
      const rs = await pc.multicall({ contracts: ids.map((id) => ({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: 'position', args: [id, u] })) });
      return rs.map((r) => (r.status === 'success' ? { supplyShares: BigInt(r.result[0]), borrowShares: BigInt(r.result[1]), collateral: BigInt(r.result[2]) } : null));
    },
    async morphoMarkets(ids) {
      const rs = await pc.multicall({ contracts: ids.map((id) => ({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: 'market', args: [id] })) });
      return rs.map((r) => (r.status === 'success' ? { supplyAssets: BigInt(r.result[0]), supplyShares: BigInt(r.result[1]), borrowAssets: BigInt(r.result[2]), borrowShares: BigInt(r.result[3]), lastUpdate: Number(r.result[4]), fee: BigInt(r.result[5]) } : null));
    },
    async oraclePrices(oracles) {
      const rs = await pc.multicall({ contracts: oracles.map((o) => ({ address: getAddress(String(o).toLowerCase()), abi: ORACLE_ABI, functionName: 'price' })) });
      return rs.map((r) => (r.status === 'success' ? BigInt(r.result) : null));
    },
    /* What a signed transaction actually did in Morpho, decoded from its logs. Null when
       the node has no receipt for the hash yet, so a caller retries instead of guessing. */
    /* New markets in a block range. The public nodes refuse very wide log queries, so the
       caller walks forward in small spans and keeps its cursor in the database. */
    async morphoCreateMarketLogs(fromBlock, toBlock) {
      const logs = await pc.getLogs({ address: MORPHO_BLUE, event: CREATE_MARKET_EVENT, fromBlock: BigInt(fromBlock), toBlock: BigInt(toBlock) });
      return logs.map((l) => ({ id: l.args.id, params: l.args.marketParams, blockNumber: Number(l.blockNumber) }));
    },
    /* The interest rate model's answer for this market right now, per second in WAD. It
       must be borrowRateView: borrowRate is restricted to the Morpho contract itself. */
    async irmBorrowRate({ irm, marketParams, market }) {
      return BigInt(await pc.readContract({ address: getAddress(String(irm).toLowerCase()), abi: IRM_ABI, functionName: 'borrowRateView', args: [marketParams, market] }));
    },
    /* The latest block's timestamp: interest is measured against the chain's clock, not ours. */
    async headTime() { const b = await pc.getBlock({ blockTag: 'latest' }); return Number(b.timestamp); },
    async morphoEvents(txHash) {
      const { decodeEventLog } = require('viem');
      if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash || ''))) return null;
      const r = await pc.getTransactionReceipt({ hash: txHash }).catch(() => null);
      if (!r) return null;
      const events = [];
      for (const l of r.logs) {
        if (String(l.address).toLowerCase() !== MORPHO_BLUE.toLowerCase()) continue;
        try { const d = decodeEventLog({ abi: MORPHO_EVENTS_ABI, data: l.data, topics: l.topics }); events.push({ name: d.eventName, args: d.args }); } catch { /* another contract's log */ }
      }
      return { status: r.status, from: r.from, events };
    },
    async blockNumber() { return pc.getBlockNumber(); },
    async getEvents(fromBlock, toBlock) {
      const logs = await pc.getLogs({ address, fromBlock, toBlock, events: [
        parseAbiItem('event ClaimCreated(bytes32 indexed id,address indexed sender,bytes32 recipientHash,uint96 amount,uint96 fee,uint64 expiry)'),
        parseAbiItem('event ClaimClaimed(bytes32 indexed id,address indexed recipient,uint96 amount,uint96 fee)'),
        parseAbiItem('event ClaimReclaimed(bytes32 indexed id,address indexed sender,uint96 returned)'),
      ] });
      return logs.map((l) => ({ name: l.eventName, args: l.args, txHash: l.transactionHash, logIndex: l.logIndex, blockNumber: Number(l.blockNumber) }));
    },
    async getTransfer(txHash) {
      const { parseAbiItem, decodeEventLog } = require('viem');
      const r = await pc.getTransactionReceipt({ hash: txHash }).catch(() => null);
      if (!r) return null;
      const item = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
      const transfers = [];
      for (const l of r.logs) {
        try { const d = decodeEventLog({ abi: [item], data: l.data, topics: l.topics }); transfers.push({ token: l.address, from: d.args.from, to: d.args.to, value: d.args.value.toString() }); } catch { /* not a Transfer */ }
      }
      return { status: r.status, transfers };
    },
    /* USDC that arrived at an address. Plain transfers to a DOVI address come from outside the app:
       another wallet, an exchange withdrawal, a payroll run. Nothing else looks for them, so this is
       the only thing that can turn one into an Activity row and a notice. */
    async findUsdcIn({ to, fromBlock, toBlock, isUsed = null, max = 50 }) {
      const event = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
      const lo = BigInt(fromBlock); const hi = BigInt(toBlock);
      if (hi < lo) return [];
      const logs = await pc.getLogs({ address: cfg.base.usdc, event, args: { to }, fromBlock: lo, toBlock: hi });
      const out = [];
      for (let i = logs.length - 1; i >= 0 && out.length < max; i--) {
        const hit = logs[i];
        if (!hit.args || hit.args.value === 0n) continue;
        if (typeof isUsed === 'function' && await isUsed(hit.transactionHash)) continue;
        out.push({ txHash: hit.transactionHash, from: hit.args.from, value: hit.args.value, blockNumber: hit.blockNumber });
      }
      return out;
    },
    /* the public nodes refuse log queries over about 200 blocks, so the search walks back in chunks, newest first */
    async findTransfer({ from, to, value, lookback = 1200n, step = 190n, notBeforeMs = null, isUsed = null }) {
      const head = await pc.getBlockNumber();
      const floor = head > lookback ? head - lookback : 0n;
      const event = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
      const targetVal = BigInt(value);
      const nbMs = notBeforeMs != null ? Number(notBeforeMs) : null;
      if (nbMs != null && !Number.isFinite(nbMs)) return null;
      const blockTsCache = new Map();
      let hi = head;
      while (hi >= floor) {
        const lo = hi - step + 1n > floor ? hi - step + 1n : floor;
        const logs = await pc.getLogs({ address: cfg.base.usdc, event, args: { from, to }, fromBlock: lo, toBlock: hi });
        const matches = logs.filter((l) => l.args.value === targetVal);
        for (let i = matches.length - 1; i >= 0; i--) {
          const hit = matches[i];
          if (typeof isUsed === 'function' && await isUsed(hit.transactionHash)) continue;
          if (nbMs != null) {
            if (hit.blockNumber == null) continue;
            const key = String(hit.blockNumber);
            let tsMs = blockTsCache.get(key);
            if (tsMs === undefined) {
              const blk = await pc.getBlock({ blockNumber: BigInt(hit.blockNumber) }).catch(() => null);
              tsMs = blk && blk.timestamp != null ? Number(blk.timestamp) * 1000 : null;
              blockTsCache.set(key, tsMs);
            }
            if (tsMs == null || tsMs < nbMs) continue;
          }
          return { txHash: hit.transactionHash };
        }
        if (lo <= floor) break;
        hi = lo - 1n;
      }
      return null;
    },
    /* Stock fills have no exact expected amount (slippage), so this searches by token and
       recipient instead of by value: newest log first, skipping the tx hashes already recorded. */
    async findTokenIn({ to, token, lookback = 1200n, step = 190n, notBeforeMs = null, isUsed = null }) {
      const head = await pc.getBlockNumber();
      const floor = head > lookback ? head - lookback : 0n;
      const event = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
      let hi = head;
      while (hi >= floor) {
        const lo = hi - step + 1n > floor ? hi - step + 1n : floor;
        const logs = await pc.getLogs({ address: token, event, args: { to }, fromBlock: lo, toBlock: hi });
        for (let i = logs.length - 1; i >= 0; i--) {
          const hit = logs[i];
          if (typeof isUsed === 'function' && await isUsed(hit.transactionHash)) continue;
          if (notBeforeMs != null) {
            const blk = await pc.getBlock({ blockNumber: BigInt(hit.blockNumber) }).catch(() => null);
            if (!blk || Number(blk.timestamp) * 1000 < Number(notBeforeMs)) continue;
          }
          return { txHash: hit.transactionHash, value: hit.args.value.toString(), blockNumber: Number(hit.blockNumber) };
        }
        if (lo <= floor) break;
        hi = lo - 1n;
      }
      return null;
    },
    /* A sale is the same search the other way round: the token leaves the person, so the transfer
       is found by sender. The pool or router is the counterparty, never a second hop of ours. */
    async findTokenOut({ from, token, lookback = 1200n, step = 190n, notBeforeMs = null, isUsed = null }) {
      const head = await pc.getBlockNumber();
      const floor = head > lookback ? head - lookback : 0n;
      const event = parseAbiItem('event Transfer(address indexed from,address indexed to,uint256 value)');
      let hi = head;
      while (hi >= floor) {
        const lo = hi - step + 1n > floor ? hi - step + 1n : floor;
        const logs = await pc.getLogs({ address: token, event, args: { from }, fromBlock: lo, toBlock: hi });
        for (let i = logs.length - 1; i >= 0; i--) {
          const hit = logs[i];
          if (typeof isUsed === 'function' && await isUsed(hit.transactionHash)) continue;
          if (notBeforeMs != null) {
            const blk = await pc.getBlock({ blockNumber: BigInt(hit.blockNumber) }).catch(() => null);
            if (!blk || Number(blk.timestamp) * 1000 < Number(notBeforeMs)) continue;
          }
          return { txHash: hit.transactionHash, value: hit.args.value.toString(), blockNumber: Number(hit.blockNumber) };
        }
        if (lo <= floor) break;
        hi = lo - 1n;
      }
      return null;
    },
    async blockTime(n) { const b = await pc.getBlock({ blockNumber: BigInt(n) }); return Number(b.timestamp); },
  };
}

function makeReader(cfg) {
  const { createPublicClient, http } = require('viem');
  const { base, baseSepolia } = require('viem/chains');
  const pc = createPublicClient({ chain: cfg.base.chainId === 84532 ? baseSepolia : base, transport: http(cfg.base.rpc) });
  return { async usdcBalance(owner) { return pc.readContract({ address: cfg.base.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] }); } };
}

module.exports = { POOL_ABI, makeReader, makeChainClient, ERC20_ABI, abi, MORPHO_BLUE, MORPHO_ABI, ORACLE_ABI, MORPHO_EVENTS_ABI, IRM_ABI };
