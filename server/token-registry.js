'use strict';
/* Token registry: the one validated list of what the claim contract may escrow.

   The config builds this at boot, so a bad address, a duplicate symbol or a decimals typo
   fails the START rather than a customer's payment. Stock tokens on Base carry 8 decimals,
   not 18, which is the single most likely way an amount gets multiplied by 10^10 by accident,
   so decimals are required explicitly and are never defaulted. */

class RegistryError extends Error {
  constructor(code, message) { super(message || code); this.name = 'RegistryError'; this.code = code; }
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const ZERO = '0x0000000000000000000000000000000000000000';
const U96 = (1n << 96n) - 1n;
const SYMBOL = /^[A-Z0-9]{2,12}$/;

function fail(code, message) { throw new RegistryError(code, message); }

function makeRegistry(tokens, opts = {}) {
  const src = Array.isArray(tokens) ? tokens : [];
  const usdc = String(opts.usdcAddress || '').trim();
  const bySymbol = new Map();
  const byAddr = new Map();
  const list = [];

  for (const raw of src) {
    const t = raw || {};
    // Display case is preserved: Base stock tickers are "NVDAc", not "NVDAC". Lookups key on
    // the upper-case form so a caller can be sloppy without missing the token.
    const symbol = String(t.symbol || '').trim();
    const key = symbol.toUpperCase();
    const name = String(t.name || symbol).trim();
    const address = String(t.address || '').trim();

    if (!SYMBOL.test(key)) fail('bad_symbol', 'Token symbol "' + String(t.symbol || '') + '" must be 2 to 12 letters or digits.');
    if (!ADDR.test(address)) fail('bad_address', symbol + ' has no valid contract address.');
    if (usdc && address.toLowerCase() === usdc.toLowerCase()) fail('address_is_usdc', symbol + ' points at the USDC contract.');
    if (address.toLowerCase() === ZERO) fail('zero_address', symbol + ' points at the zero address.');
    if (bySymbol.has(key)) fail('duplicate_symbol', symbol + ' is configured twice.');
    if (byAddr.has(address.toLowerCase())) fail('duplicate_address', address + ' is configured twice.');

    const decimals = Number(t.decimals);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
      fail('bad_decimals', symbol + ' needs decimals between 0 and 18 (Base stock tokens use 8, not 18).');
    }
    const minUnits = t.minUnits;
    const perClaimUnits = t.perClaimUnits;
    if (typeof minUnits !== 'bigint' || minUnits <= 0n) fail('bad_min', symbol + ' needs a positive minimum in base units.');
    if (typeof perClaimUnits !== 'bigint' || perClaimUnits <= 0n) fail('bad_cap', symbol + ' needs a positive per-claim cap in base units.');
    if (minUnits > perClaimUnits) fail('min_above_cap', symbol + ' has a minimum above its per-claim cap.');
    // The contract takes uint96. A bigger number passes every off-chain check and then makes
    // encodeFunctionData throw, so every draft 500s and leaves a dangling row.
    if (minUnits > U96 || perClaimUnits > U96) fail('cap_too_big', symbol + ' has a min or per-claim cap above uint96.');
    // A contract-wide cap is a real money limit, so when one is configured it must be sane.
    const globalUnits = t.globalUnits;
    if (globalUnits != null) {
      if (typeof globalUnits !== 'bigint' || globalUnits <= 0n) fail('bad_global', symbol + ' needs a positive contract-wide cap in base units.');
      if (globalUnits > U96) fail('cap_too_big', symbol + ' has a contract-wide cap above uint96.');
      if (globalUnits < perClaimUnits) fail('global_below_cap', symbol + ' has a contract-wide cap below its per-claim cap.');
    }

    const entry = {
      symbol, name, address,
      decimals,
      minUnits, perClaimUnits,
      globalUnits: globalUnits == null ? null : globalUnits,
      test: !!t.test,
      faucet: !!t.faucet,
      swap: t.swap !== false,
      // asked for by config but not switched on: still valid, still resolvable, not offered
      offered: t.offered !== false,
    };
    bySymbol.set(key, entry);
    byAddr.set(address.toLowerCase(), entry);
    list.push(entry);
  }

  return {
    list: () => list.slice(),
    symbols: () => list.map((t) => t.symbol),
    get: (symbol) => bySymbol.get(String(symbol || '').trim().toUpperCase()) || null,
    has: (symbol) => bySymbol.has(String(symbol || '').trim().toUpperCase()),
    byAddress: (address) => byAddr.get(String(address || '').trim().toLowerCase()) || null,
    decimalsOf: (symbol) => { const t = bySymbol.get(String(symbol || '').trim().toUpperCase()); return t ? t.decimals : null; },
    // True when every configured token is a test token, so the UI says "Test tokens".
    allTest: () => list.length > 0 && list.every((t) => t.test),
    usdc: usdc || null,
    size: list.length,
  };
}

module.exports = { makeRegistry, RegistryError };
