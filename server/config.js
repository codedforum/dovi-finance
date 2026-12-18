'use strict';
const path = require('node:path');

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

function int(env, name, def) {
  const v = env[name];
  if (v === undefined || v === '') return BigInt(def);
  if (!/^\d+$/.test(String(v))) throw new Error('config_bad_int:' + name);
  return BigInt(v);
}

/* Extra tokens the claim contract can escrow. Amounts are in the token's own units.

   DOVI_TOKENS_JSON is a JSON array, and it is the supported way to add an asset:
     [{"symbol":"NVDAc","name":"NVIDIA","address":"0xb2..108C","decimals":8,"min":"0.01","cap":"10"}]
   Decimals are REQUIRED and never defaulted, because Base stock tokens use 8, not 18, and a
   wrong assumption multiplies an amount by 10^10. `test` marks a token the UI calls a test
   token. The old VIBES shorthand stays, test-network only. */
function tokenUnits(text, decimals) {
  const s = String(text == null ? '' : text).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('token amount "' + s + '" is not a positive number');
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) throw new Error('token amount "' + s + '" has more than ' + decimals + ' decimals');
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

function extraTokens(env, testnet) {
  const out = [];
  const raw = String(env.DOVI_TOKENS_JSON || '').trim();
  if (raw) {
    let arr;
    try { arr = JSON.parse(raw); } catch (e) { throw new Error('DOVI_TOKENS_JSON is not valid JSON'); }
    if (!Array.isArray(arr)) throw new Error('DOVI_TOKENS_JSON must be a JSON array');
    for (const t of arr) {
      const symbol = String((t && t.symbol) || '').trim();
      const address = String((t && t.address) || '').trim();
      // 🚨 Number(null) and Number('') are 0, which passes an integer check and turns an
      // 8-decimal stock into a 0-decimal one: 1 NVDAc becomes 1 base unit.
      const rawDec = (t && t.decimals);
      const decimals = (typeof rawDec === 'number' || (typeof rawDec === 'string' && /^\d+$/.test(rawDec.trim()))) ? Number(rawDec) : NaN;
      // 🚨 Validate EVERY entry BEFORE the rail gate. The gate used to `continue` first, so a
      // typo'd stock booted clean with the rail off and crashed the app on the exact restart
      // where the operator switched stocks on.
      if (!/^[A-Za-z0-9]{2,12}$/.test(symbol)) throw new Error('DOVI_TOKENS_JSON: token symbol "' + symbol + '" must be 2 to 12 letters or digits');
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('DOVI_TOKENS_JSON: ' + (symbol || 'a token') + ' needs a valid contract address');
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
        throw new Error('DOVI_TOKENS_JSON: ' + (symbol || 'a token') + ' needs decimals between 0 and 18');
      }
      // 🚨 One boolean, used for the gate AND the label. Truthiness let "test": "false" count
      // as a test token, which put a real stock on mainnet with the rail switched off.
      const isTest = (t && t.test) === true;
      const railOn = String(env.DOVI_STOCK_RAIL || '') === '1';
      const offered = isTest || railOn;
      // 🚨 A REAL token must state all three money limits. Defaulting them put a 100-token
      // per-claim cap on an 8-decimal stock, which is a contract-wide limit nobody chose.
      // Only a REAL token has to state them. A test token keeps the small defaults, which is how
      // the VIBES path has always behaved.
      if (!isTest && offered && (t.min == null || t.cap == null || t.global == null)) {
        throw new Error('DOVI_TOKENS_JSON: ' + symbol + ' is being offered, so min, cap and global are all required');
      }
      out.push({
        symbol,
        name: String((t && t.name) || symbol).trim(),
        address,
        decimals,
        minUnits: tokenUnits(t.min == null ? '1' : t.min, decimals),
        perClaimUnits: tokenUnits(t.cap == null ? '100' : t.cap, decimals),
        globalUnits: tokenUnits(t.global == null ? '1000' : t.global, decimals),
        test: isTest,
        // A faucet is a test-token affordance only, and a stock is not the pool's swap token
        // unless it says so, or the swap card silently repoints at it.
        faucet: isTest && !!(t && t.faucet),
        swap: isTest ? !(t && t.swap === false) : (t && t.swap === true),
        offered,
      });
    }
  }
  const addr = String(env.DOVI_TOKEN_VIBES || '').trim();
  if (testnet && /^0x[0-9a-fA-F]{40}$/.test(addr)) {
    const dec = Number(env.DOVI_TOKEN_VIBES_DECIMALS || 18);
    const unit = 10n ** BigInt(dec);
    out.push({ symbol: 'VIBES', name: 'Vibes', address: addr, decimals: dec, minUnits: BigInt(env.DOVI_TOKEN_VIBES_MIN || 1) * unit, perClaimUnits: BigInt(env.DOVI_TOKEN_VIBES_CAP || 1000) * unit, test: true, faucet: env.DOVI_TOKEN_VIBES_FAUCET === '1', swap: true, offered: true });
  }
  return out;
}

/* '1' and '0' are explicit. Otherwise a test network, or a global cap at or below 10000 USDC, stays in beta. */
function claimsBeta(env, testnet, globalCapMicro) {
  const flag = env && env.DOVI_CLAIMS_BETA != null ? String(env.DOVI_CLAIMS_BETA) : '';
  if (flag === '1') return true;
  if (flag === '0') return false;
  if (testnet) return true;
  try {
    const cap = typeof globalCapMicro === 'bigint' ? globalCapMicro : BigInt(globalCapMicro);
    return cap <= 10000000000n;
  } catch {
    return true;
  }
}

function rpcList(primary, fallbackEnv, def) {
  const raw = [primary, fallbackEnv].filter(Boolean).join(',');
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) list.push(def);
  if (!list.includes(def)) list.push(def);
  return [...new Set(list)];
}

function loadConfig(env = process.env) {
  const root = path.join(__dirname, '..');
  const sepolia = env.DOVI_NETWORK === 'sepolia';
  const rpcs = rpcList(env.BASE_RPC_URL, env.BASE_RPC_FALLBACK_URLS, sepolia ? 'https://sepolia.base.org' : 'https://mainnet.base.org');
  const cfg = {
    root,
    port: Number(env.PORT || 3225),
    host: env.HOST || '127.0.0.1',
    publicUrl: (env.DOVI_URL || 'http://localhost:3225').replace(/\/+$/, ''),
    doviEnv: env.DOVI_ENV || 'preview',
    dbPath: env.DOVI_DB_PATH || path.join(root, 'data', 'dovi.db'),
    publicDir: path.join(root, 'public'),
    indexable: env.DOVI_INDEXABLE === '1' || env.DOVI_INDEXABLE === 'true',
    network: sepolia ? 'sepolia' : 'mainnet',
    base: sepolia ? {
      chainId: 84532,
      rpc: rpcs[0],
      rpcs,
      usdc: env.BASE_USDC || '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      usdcDecimals: 6,
      cdpNetwork: 'base-sepolia',
      testnet: true,
    } : {
      chainId: 8453,
      rpc: rpcs[0],
      rpcs,
      usdc: env.BASE_USDC || BASE_USDC,
      usdcDecimals: 6,
      cdpNetwork: 'base',
      testnet: false,
    },
    claim: {
      contract: env.DOVI_CLAIM_CONTRACT || '',
      feeBps: int(env, 'DOVI_FEE_BPS', 100),
      // The fee floor was 0.10, which on a 0.20 send is HALF the money. At 0.01 the 1 percent
      // rate applies above 1.00 and small sends stay sane.
      feeMinMicro: int(env, 'DOVI_FEE_MIN_MICRO', 10000),
      maxFeeBps: 150n,
      lockEnabled: env.DOVI_CLAIM_V3 === '1',
      // 0.20 USDC is the floor as of 2026-12-09. It was 1.00.
      minAmountMicro: int(env, 'DOVI_MIN_AMOUNT_MICRO', 200000),
      perClaimCapMicro: int(env, 'DOVI_CAP_PER_CLAIM_MICRO', 10000000),
      perUserDayCapMicro: int(env, 'DOVI_CAP_PER_USER_DAY_MICRO', 50000000),
      globalCapMicro: int(env, 'DOVI_CAP_GLOBAL_MICRO', 500000000),
      expirySeconds: Number(int(env, 'DOVI_CLAIM_EXPIRY_SECONDS', 604800)),
      beta: claimsBeta(env, env.DOVI_NETWORK === 'sepolia', int(env, 'DOVI_CAP_GLOBAL_MICRO', 500000000)),
    },
    recovery: { enabled: env.DOVI_RECOVERY === '1', delayMs: Number(env.DOVI_RECOVERY_DELAY_MS || (Math.max(1, Number(env.DOVI_RECOVERY_DELAY_HOURS || 72)) * 3600000)) },
    /* Gifting a stock. Off unless switched on: it moves real stock to a handle, and the country
       rules, the issuer terms and the disclaimer are not settled yet. One gate, like every other
       feature flag here, and the server cap is a courtesy limit, the contract's per token cap is
       the real one. */
    gift: { enabled: env.DOVI_GIFT_STOCK === '1', perGiftCapMicro: int(env, 'DOVI_GIFT_CAP_MICRO', 50000000) },
    // tokensAll keeps every VALIDATED token, offered or not, so a funded claim stays readable
    // after the operator drops a token from config. tokens is what the UI is allowed to offer.
    tokensAll: extraTokens(env, env.DOVI_NETWORK === 'sepolia'),
    // Bills: the treasury receives USDC on Base, VTPass delivers the airtime, data, TV or power.
    // All three must exist or the feature reports itself off instead of failing at payment time.
    // Naira in, USDC out. Switch issues a one-time bank account per order and delivers USDC to
    // the person's own Base address, so DOVI never holds the naira or the dollar.
    // Tokenized stocks: whether an order is gated on the US session (see server/market.js), and
    // the book those orders quote against.
    stocks: { allHours: String(env.DOVI_STOCK_24H == null ? '1' : env.DOVI_STOCK_24H) },
    // Which partner opens the one-time account, when more than one is configured.
    onramp: { rail: String(env.DOVI_ONRAMP_RAIL || '') },
    switch: {
      apiKey: String(env.SWITCH_API_KEY || '').trim(),
      base: String(env.SWITCH_BASE || '').trim(),
      asset: String(env.SWITCH_ASSET || 'base:usdc').trim(),
      holderName: String(env.SWITCH_HOLDER_NAME || '').trim(),
    },
    bills: {
      apiKey: String(env.VTPASS_API_KEY || '').trim(),
      secretKey: String(env.VTPASS_SECRET_KEY || '').trim(),
      publicKey: String(env.VTPASS_PUBLIC_KEY || '').trim(),
      // Leave blank for live, or point at https://sandbox.vtpass.com/api while testing.
      base: String(env.DOVI_BILLS_BASE || '').trim(),
      treasury: String(env.DOVI_BILLS_TREASURY || '').trim(),
    },
    pool: env.DOVI_NETWORK === 'sepolia' && /^0x[0-9a-fA-F]{40}$/.test(String(env.DOVI_POOL || '').trim()) ? { address: String(env.DOVI_POOL).trim() } : null,
    attester: { mode: env.DOVI_ATTESTER_MODE || 'local', keyEnv: 'DOVI_ATTESTER_KEY' },
    admins: String(env.DOVI_ADMINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    payBaseUrl: (env.DOVI_PAY_URL || env.DOVI_URL || 'http://localhost:3225').replace(/\/+$/, ''),
    ogImage: env.DOVI_OG_IMAGE || '',
    giveaway: env.DOVI_GIVEAWAY === '1',
    // Borrowing can be paused from .env alone (DOVI_BORROW=0) without touching the release.
    borrow: { enabled: String(env.DOVI_BORROW == null ? '1' : env.DOVI_BORROW) !== '0' },
    inviteOnly: env.DOVI_INVITE_ONLY === '1',
    business: {
      name: (env.DOVI_LEGAL_NAME || '').trim(),
      address: (env.DOVI_LEGAL_ADDRESS || '').trim(),
      email: (env.DOVI_CONTACT_EMAIL || '').trim(),
      country: (env.DOVI_LEGAL_COUNTRY || '').trim(),
      regNumber: (env.DOVI_LEGAL_REG || env.DOVI_LEGAL_RC || '').trim(),
      taxId: (env.DOVI_LEGAL_TIN || env.DOVI_LEGAL_VAT || '').trim(),
      terms: (env.DOVI_INVOICE_TERMS || '').trim(),
    },
    askDailyFree: Math.max(1, Number(env.DOVI_ASK_DAILY || 100)),
    x: { clientId: env.X_CLIENT_ID || '', clientSecret: env.X_CLIENT_SECRET || '', redirectUri: env.X_REDIRECT_URI || '' },
    analytics: {
      posthogKey: String(env.POSTHOG_KEY || '').trim(),
      posthogHost: String(env.POSTHOG_HOST || 'https://us.i.posthog.com').trim().replace(/\/+$/, ''),
    },
  };
  cfg.tokenRegistry = require('./token-registry').makeRegistry(cfg.tokensAll, { usdcAddress: cfg.base.usdc });
  cfg.tokens = cfg.tokenRegistry.list().filter((t) => t.offered !== false);
  if (cfg.claim.feeBps > cfg.claim.maxFeeBps) throw new Error('config_fee_above_max');
  if (cfg.claim.perClaimCapMicro < cfg.claim.minAmountMicro) throw new Error('config_cap_below_min');
  return cfg;
}

module.exports = { loadConfig, BASE_USDC };
