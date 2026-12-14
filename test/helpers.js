'use strict';
const { openDb } = require('../server/db');
const { loadConfig } = require('../server/config');
const { makeRegistry } = require('../server/chains');
const rows = require('../server/chains.json');
const { privateKeyToAccount, generatePrivateKey } = require('viem/accounts');
const { makeLocalAttester } = require('../server/attester');
const { upsertUser, linkIdentity } = require('../server/identity');

const CONTRACT = '0x1111111111111111111111111111111111111111';

function fakeChain() {
  const claims = new Map();
  return {
    claims,
    async readClaim(id) {
      return claims.get(id) || { sender: '0x0000000000000000000000000000000000000000', amount: 0n, fee: 0n, expiry: 0, status: 0, recipientHash: '0x' + '00'.repeat(32) };
    },
    transfers: new Map(),
    async getTransfer(h) { return this.transfers.get(h) || null; },
    found: null,
    async findTransfer({ notBeforeMs = null, isUsed = null } = {}) {
      if (!this.found) return null;
      const nbMs = notBeforeMs != null ? Number(notBeforeMs) : null;
      if (Array.isArray(this.found)) {
        for (let i = this.found.length - 1; i >= 0; i--) {
          const item = this.found[i];
          if (!item) continue;
          if (nbMs != null && item.timestamp != null && Number(item.timestamp) * 1000 < nbMs) continue;
          if (typeof isUsed === 'function' && await isUsed(item.txHash)) continue;
          return { txHash: item.txHash };
        }
        return null;
      }
      if (nbMs != null && this.found.timestamp != null && Number(this.found.timestamp) * 1000 < nbMs) return null;
      return this.found;
    },
    async blockNumber() { return 100; },
    events: [],
    async getEvents() { const e = this.events; this.events = []; return e; },
    async usdcBalance() { return 7000000n; },
    // Morpho Blue reads. Tests fill these maps, and anything unset reads as an empty
    // market or an empty position, never as an invented number.
    morpho: { params: new Map(), markets: new Map(), positions: new Map(), prices: new Map() },
    async morphoMarketParams(id) { return this.morpho.params.get(id) || { loanToken: '0x0000000000000000000000000000000000000000', collateralToken: '0x0000000000000000000000000000000000000000', oracle: '0x0000000000000000000000000000000000000000', irm: '0x0000000000000000000000000000000000000000', lltv: 0n }; },
    async morphoMarket(id) { return this.morpho.markets.get(id) || { supplyAssets: 0n, supplyShares: 0n, borrowAssets: 0n, borrowShares: 0n, lastUpdate: 0, fee: 0n }; },
    async morphoPosition(id, user) { return this.morpho.positions.get(id + ':' + String(user).toLowerCase()) || { supplyShares: 0n, borrowShares: 0n, collateral: 0n }; },
    async oraclePrice(oracle) { return this.morpho.prices.get(String(oracle).toLowerCase()) || 0n; },
    async morphoPositions(ids, user) { return ids.map((id) => this.morpho.positions.get(id + ':' + String(user).toLowerCase()) || { supplyShares: 0n, borrowShares: 0n, collateral: 0n }); },
    async morphoMarkets(ids) { return ids.map((id) => this.morpho.markets.get(id) || { supplyAssets: 0n, supplyShares: 0n, borrowAssets: 0n, borrowShares: 0n, lastUpdate: 0, fee: 0n }); },
    async oraclePrices(oracles) { return oracles.map((o) => this.morpho.prices.get(String(o).toLowerCase()) || 0n); },
    irmRates: new Map(), headTimestamp: null, createMarketLogs: [],
    async morphoCreateMarketLogs(from, to) { return this.createMarketLogs.filter((l) => l.blockNumber >= Number(from) && l.blockNumber <= Number(to)); },
    async irmBorrowRate({ irm }) { return this.irmRates.get(String(irm).toLowerCase()) || 0n; },
    async headTime() { return this.headTimestamp == null ? 0 : this.headTimestamp; },
    morphoEventLogs: new Map(),
    async morphoEvents(h) { return this.morphoEventLogs.get(String(h).toLowerCase()) || null; },
    pool: { a: 5000000000n, b: 50000n * 10n ** 18n },
    async poolReserves() { return this.pool; },
    swaps: [],
    async poolFindSwap({ trader, tokenIn, amountIn }) { return this.swaps.find((x) => x.trader.toLowerCase() === String(trader).toLowerCase() && x.tokenIn.toLowerCase() === String(tokenIn).toLowerCase() && x.amountIn === amountIn) || null; },
    async poolQuote(_p, tokenIn, amountIn) { const usdcIn = String(tokenIn).toLowerCase() === String(this.usdcAddr || '').toLowerCase(); const [rIn, rOut] = usdcIn ? [this.pool.a, this.pool.b] : [this.pool.b, this.pool.a]; const f = amountIn * 9970n; return (f * rOut) / (rIn * 10000n + f); },
    // Stock fills: newest matching log first, skipping the transaction hashes already booked, so a
    // sync that runs twice books a fill once.
    tokenFills: [],
    async findTokenIn({ to, token, isUsed } = {}) {
      for (let i = this.tokenFills.length - 1; i >= 0; i--) {
        const f = this.tokenFills[i];
        if (f.direction === 'sell') continue;
        if (String(f.to).toLowerCase() !== String(to).toLowerCase()) continue;
        if (String(f.token).toLowerCase() !== String(token).toLowerCase()) continue;
        if (typeof isUsed === 'function' && await isUsed(f.txHash)) continue;
        return f;
      }
      return null;
    },
    async findTokenOut({ from, token, isUsed } = {}) {
      for (let i = this.tokenFills.length - 1; i >= 0; i--) {
        const f = this.tokenFills[i];
        if (f.direction !== 'sell') continue;
        if (String(f.from).toLowerCase() !== String(from).toLowerCase()) continue;
        if (String(f.token).toLowerCase() !== String(token).toLowerCase()) continue;
        if (typeof isUsed === 'function' && await isUsed(f.txHash)) continue;
        return f;
      }
      return null;
    },
    usdcIn: [],
    async findUsdcIn({ to, fromBlock, toBlock, isUsed, max = 50 } = {}) {
      const out = [];
      const lo = fromBlock == null ? -1n : BigInt(fromBlock);
      const hi = toBlock == null ? null : BigInt(toBlock);
      for (let i = this.usdcIn.length - 1; i >= 0 && out.length < max; i--) {
        const f = this.usdcIn[i];
        if (String(f.to).toLowerCase() !== String(to).toLowerCase()) continue;
        if (hi != null && BigInt(f.blockNumber) > hi) continue;
        if (lo >= 0n && BigInt(f.blockNumber) < lo) continue;
        if (typeof isUsed === 'function' && await isUsed(f.txHash)) continue;
        out.push(f);
      }
      return out;
    },
    tokenClaims: new Map(),
    async readTokenClaim(id) { return this.tokenClaims.get(id) || { sender: '0x0000000000000000000000000000000000000000', token: '0x0000000000000000000000000000000000000000', amount: 0n, expiry: 0, status: 0, recipientHash: '0x' + '00'.repeat(32) }; },
    async tokenBalance() { return 12500000000000000000n; },
    onchainTokenCreate(id, c) { this.tokenClaims.set(id, { sender: c.sender, token: c.token, amount: BigInt(c.amount), expiry: Number(c.expiry), status: 1, recipientHash: c.recipientHash }); },
    onchainTokenClaim(id) { this.tokenClaims.set(id, { ...this.tokenClaims.get(id), status: 2 }); },
    onchainTokenReclaim(id) { this.tokenClaims.set(id, { ...this.tokenClaims.get(id), status: 3 }); },
    locks: new Map(),
    async readLock(id) { return this.locks.get(id) || 0; },
    onchainCreate(id, { sender, amount, fee, expiry, recipientHash, lock }) { claims.set(id, { sender, amount: BigInt(amount), fee: BigInt(fee), expiry: Number(expiry), status: 1, recipientHash }); if (lock) this.locks.set(id, Number(lock)); },
    autoPays: new Map(),
    allowances: new Map(),
    async readAutoPay(payer) { return this.autoPays.get(String(payer).toLowerCase()) || { perPayment: 0n, perDay: 0n }; },
    async readAllowance(owner) { return this.allowances.get(String(owner).toLowerCase()) || 0n; },
    onchainSetAutoPay(payer, perPayment, perDay) { this.autoPays.set(String(payer).toLowerCase(), { perPayment: BigInt(perPayment), perDay: BigInt(perDay) }); },
    onchainApprove(owner, amount) { this.allowances.set(String(owner).toLowerCase(), BigInt(amount)); },
    async tokenAllowance(token, owner, spender) { return this.allowances.get(String(owner).toLowerCase()) || 0n; },
    onchainClaim(id) { const c = claims.get(id); claims.set(id, { ...c, status: 2 }); },
    onchainReclaim(id) { const c = claims.get(id); claims.set(id, { ...c, status: 3 }); },
  };
}

function makeCtx(over = {}) {
  const db = openDb(':memory:');
  const cfg = loadConfig({ DOVI_CLAIM_CONTRACT: CONTRACT, DOVI_URL: 'https://dovi.test', ...(over.env || {}) });
  const key = generatePrivateKey();
  const attester = makeLocalAttester(cfg, { [cfg.attester.keyEnv]: key });
  const events = [];
  const clock = { t: Date.UTC(2026, 9, 20, 12) };
  const ctx = {
    db, cfg, registry: makeRegistry(rows), chain: fakeChain(), attester, attesterKey: key,
    events, clock, now: () => clock.t,
    // Injected so a borrow read never reaches Chainlink in a test, stocknav is optional there.
    stocknav: { prices: async () => ({}) },
    notify: (userId, evt) => events.push({ userId, ...evt }),
    ...over.ctx,
  };
  return ctx;
}

function user(ctx, sub, identities = []) {
  const u = upsertUser(ctx.db, { cdpSub: sub, displayName: sub.split(':')[1] || sub });
  for (const [kind, providerId, label] of identities) linkIdentity(ctx.db, { userId: u.id, kind, providerId, label });
  return u;
}

const ADDR = { alice: '0x00000000000000000000000000000000000a11ce', bob: '0x0000000000000000000000000000000000000b0b', carol: '0x000000000000000000000000000000000000ca01' };

module.exports = { makeCtx, user, ADDR, CONTRACT, fakeChain, privateKeyToAccount };
