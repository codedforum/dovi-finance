'use strict';
/* Morpho Blue markets on Base that accept DOVI's stock tokens as collateral, and the
   position read that goes with them.

   The market list comes from the public Morpho API and is cached. Everything about a
   position (oracle price, collateral, debt, health, liquidation price) comes from the
   Morpho Blue contract on Base and its market oracle, never from the API and never from
   DOVI's NAV feed. Nothing here moves money.

   The API retires on 2027-01-31, so the on chain market struct is the fallback to build
   when it goes. */
const { BorrowError, LIMITS, ALERT_HEALTH_WAD, borrowAssetsUp, positionView, oracleUsdMicro, healthFactor, liquidationPrice, headroom, checkBorrow, limitsView, accrueBorrow, ratePct, supplyRate, supplyAssetsDown, protectPlan } = require('./borrow');

const API = 'https://blue-api.morpho.org/graphql';
const CHAIN_ID = 8453;
const TTL_MS = 10 * 60 * 1000;
const POS_TTL_MS = 20 * 1000;
const MAX_TOKENS = 50;

function cacheOf(ctx) { return ctx.morphoCache || (ctx.morphoCache = { at: 0, value: null }); }
function posCacheOf(ctx) { return ctx.morphoPosCache || (ctx.morphoPosCache = new Map()); }

/* lltv is a uint256 with 18 decimals: 770000000000000000 is 77 percent. */
const lltvPct = (raw) => Math.round((Number(raw) / 1e16) * 100) / 100;

function marketQuery(addresses) {
  return 'query{ markets(first: 100, where: { chainId_in: [' + CHAIN_ID + '], collateralAssetAddress_in: ' + JSON.stringify(addresses) + ' }) { items { marketId lltv irmAddress oracle { address } collateralAsset { address symbol } loanAsset { address symbol } state { supplyAssetsUsd liquidityAssetsUsd borrowAssetsUsd } } } }';
}

async function fetchMarkets(ctx, addresses) {
  const f = ctx.fetch || fetch;
  const r = await f(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'dovi/1.0' },
    body: JSON.stringify({ query: marketQuery(addresses) }),
    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
  });
  if (!r || r.status !== 200) throw new Error('morpho api ' + (r ? r.status : 'no response'));
  const j = await r.json();
  if (j && j.errors && j.errors.length) throw new Error('morpho api: ' + String(j.errors[0].message).slice(0, 120));
  return (j && j.data && j.data.markets && j.data.markets.items) || [];
}

const usdOf = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/* The public API is the only way to DISCOVER markets, and it retires on 2027-01-31. Every
   market a good read returns is kept, so when it is gone the markets we already know keep
   working. A cache write never breaks a read. */
function upsertMarket(ctx, { id, collateral, loan, oracle, irm, lltv }) {
  if (!ctx.db || !/^0x[0-9a-fA-F]{64}$/.test(String(id || ''))) return false;
  try {
    ctx.db.prepare('INSERT INTO morpho_markets (id, collateral, loan, oracle, irm, lltv, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET collateral = excluded.collateral, loan = excluded.loan, oracle = excluded.oracle, irm = excluded.irm, lltv = excluded.lltv, seen_at = excluded.seen_at')
      .run(String(id), String(collateral || '').toLowerCase(), String(loan || '').toLowerCase(), String(oracle || '').toLowerCase(), String(irm || '').toLowerCase(), String(lltv || ''), ctx.now ? ctx.now() : Date.now());
    return true;
  } catch { return false; }
}

function remember(ctx, items) {
  for (const it of items) {
    upsertMarket(ctx, { id: it.marketId, collateral: it.collateralAsset && it.collateralAsset.address, loan: it.loanAsset && it.loanAsset.address, oracle: it.oracle && it.oracle.address, irm: it.irmAddress, lltv: it.lltv });
  }
}

const SCAN_KEY = 'morpho:scan:block';

/* Discovery after the API is gone: walk Morpho's CreateMarket logs forward from a cursor
   kept in kv, and keep only markets on a DOVI stock token with a USDC loan. The first run
   starts at the head because the API has already filled in everything older, and the
   public nodes refuse wide log ranges, so the walk is a few small spans per run. */
async function scanNewMarkets(ctx, { span = 200, maxChunks = 5 } = {}) {
  if (!ctx.db || !ctx.chain || typeof ctx.chain.morphoCreateMarketLogs !== 'function' || typeof ctx.chain.blockNumber !== 'function') return { added: 0, cursor: null };
  const head = Number(await ctx.chain.blockNumber());
  const row = ctx.db.prepare('SELECT v FROM kv WHERE k = ?').get(SCAN_KEY);
  let from = row ? Number(row.v) + 1 : Math.max(0, head - span);
  let added = 0;
  for (let i = 0; i < maxChunks && from <= head; i++) {
    const to = Math.min(head, from + span - 1);
    const logs = await ctx.chain.morphoCreateMarketLogs(from, to);
    for (const l of logs) {
      const p = l.params || {};
      const ours = (ctx.cfg.tokens || []).some((t) => String(t.address).toLowerCase() === String(p.collateralToken).toLowerCase());
      if (!ours || String(p.loanToken).toLowerCase() !== String(ctx.cfg.base.usdc).toLowerCase()) continue;
      if (upsertMarket(ctx, { id: l.id, collateral: p.collateralToken, loan: p.loanToken, oracle: p.oracle, irm: p.irm, lltv: p.lltv })) added++;
    }
    ctx.db.prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at').run(SCAN_KEY, String(to), ctx.now ? ctx.now() : Date.now());
    from = to + 1;
  }
  return { added, cursor: from - 1 };
}

function recall(ctx, usdc) {
  if (!ctx.db) return [];
  try {
    return ctx.db.prepare('SELECT id, collateral, loan, oracle, irm, lltv FROM morpho_markets').all()
      .filter((r) => !usdc || String(r.loan).toLowerCase() === usdc)
      .map((r) => ({ marketId: r.id, lltv: r.lltv, irmAddress: r.irm, oracle: { address: r.oracle }, collateralAsset: { address: r.collateral }, loanAsset: { address: r.loan, symbol: 'USDC' } }));
  } catch { return []; }
}
/* Read at request time, never cached: the switch can move while the market list stays. */
const borrowOn = (ctx) => !(ctx.cfg.borrow && ctx.cfg.borrow.enabled === false);

async function marketsFor(ctx) {
  const tokens = (ctx.cfg.tokens || []).filter((t) => /^0x[0-9a-fA-F]{40}$/.test(String(t.address || ''))).slice(0, MAX_TOKENS)
    .map((t) => ({ symbol: t.symbol, name: t.name || t.symbol, address: t.address, decimals: t.decimals, logo: require('./tokens').logoFor(t.symbol) }));
  const cache = cacheOf(ctx);
  const now = ctx.now ? ctx.now() : Date.now();
  const key = tokens.map((t) => String(t.address).toLowerCase()).join(',');
  if (cache.value && now - cache.at < TTL_MS && cache.value.key === key) return { ...cache.value, cached: true, borrowEnabled: borrowOn(ctx) };
  if (!tokens.length) return { tokens: [], markets: [], source: API, readAt: now, key, limits: limitsView(), borrowEnabled: borrowOn(ctx) };
  const usdc = String((ctx.cfg.base && ctx.cfg.base.usdc) || '').toLowerCase();
  let items; let source = API; let error = null;
  try { items = await fetchMarkets(ctx, tokens.map((t) => t.address)); remember(ctx, items); }
  catch (e) {
    error = e.message;
    if (cache.value) return { ...cache.value, cached: true, stale: true, error, borrowEnabled: borrowOn(ctx) };
    items = []; source = 'store';
    if (!recall(ctx, usdc).length) return { tokens, markets: [], source: API, readAt: now, key, limits: limitsView(), borrowEnabled: borrowOn(ctx), error };
  }
  /* Every market ever seen is kept, and it stays in the list even when the API stops
     returning it: a loan in a market the API forgot must still be visible, manageable,
     watched and counted against the cap. A remembered entry has no liquidity, so a live
     market at the same loan to value always wins the dedupe below. */
  items = items.concat(recall(ctx, usdc));
  /* Several markets can share a collateral and an LLTV (different oracles, different
     liquidity), and a person only cares about the distinct loan to value steps. The
     deepest market at each step wins, because that is the one that can actually fill. */
  const byCollateral = new Map();
  for (const it of items) {
    const col = String((it.collateralAsset && it.collateralAsset.address) || '').toLowerCase();
    const loan = it.loanAsset || {};
    if (usdc && String(loan.address || '').toLowerCase() !== usdc) continue;
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(it.marketId || ''))) continue;
    if (!byCollateral.has(col)) byCollateral.set(col, new Map());
    const pct = lltvPct(it.lltv);
    const depth = usdOf(it.state && (it.state.liquidityAssetsUsd != null ? it.state.liquidityAssetsUsd : it.state.supplyAssetsUsd));
    const prev = byCollateral.get(col).get(pct);
    if (prev && prev.liquidityUsd >= depth) continue;
    byCollateral.get(col).set(pct, {
      id: String(it.marketId),
      lltvPct: pct,
      lltvWad: String(it.lltv),
      oracle: it.oracle && it.oracle.address ? String(it.oracle.address) : null,
      loan: loan.symbol || 'USDC',
      liquidityUsd: Math.round(depth * 100) / 100,
    });
  }
  const markets = tokens.map((t) => ({ ...t, markets: [...(byCollateral.get(t.address.toLowerCase()) || new Map()).values()].sort((a, b) => b.lltvPct - a.lltvPct) })).filter((t) => t.markets.length);
  const value = { key, tokens, markets, source, readAt: now, limits: limitsView(), ...(error ? { error } : {}) };
  cache.at = now; cache.value = value;
  return { ...value, borrowEnabled: borrowOn(ctx) };
}

async function marketFor(ctx, { token, lltvPct: pct }) {
  const d = await marketsFor(ctx);
  const t = d.markets.find((m) => String(m.address).toLowerCase() === String(token.address).toLowerCase());
  if (!t) return { error: 'no_market', message: 'That stock has no lending market right now.' };
  const market = t.markets.find((m) => m.lltvPct === Number(pct));
  if (!market) return { error: 'no_market', message: 'That loan to value is not offered for this stock.' };
  return { token: t, market };
}

const digits = (v) => (/^\d+$/.test(String(v == null ? '' : v).trim()) ? BigInt(String(v).trim()) : null);

/* One position in one market, plus what a borrow would do to it. Every number is read
   from the chain at the market's own oracle; a failed read is reported, never guessed. */
async function positionFor(ctx, { address = null, token, lltvPct: pct, borrowMicro = null, supplyUnits = null, limits = LIMITS, fresh = false }) {
  if (!ctx.chain || typeof ctx.chain.morphoMarketParams !== 'function') throw new BorrowError('chain_off', 'The chain is not available right now.', 503);
  const found = await marketFor(ctx, { token, lltvPct: pct });
  if (found.error) throw new BorrowError(found.error, found.message, 404);
  const { market } = found;
  const borrow = borrowMicro == null || borrowMicro === '' ? 0n : digits(borrowMicro);
  if (borrow == null) throw new BorrowError('bad_amount', 'Enter a whole dollar amount.');
  const supply = supplyUnits == null || supplyUnits === '' ? null : digits(supplyUnits);
  if (supplyUnits != null && supplyUnits !== '' && supply == null) throw new BorrowError('bad_amount', 'Enter a whole number of shares.');

  const id = market.id;
  const now = ctx.now ? ctx.now() : Date.now();
  const posKey = id + ':' + String(address || '').toLowerCase();
  const cache = posCacheOf(ctx);
  const hit = cache.get(posKey);
  let chain;
  // A prepare or a wait after signing asks for fresh, because a 20 second old debt is not
  // what the contract will see.
  if (!fresh && hit && now - hit.at < POS_TTL_MS) chain = hit.v;
  else {
    /* The market id is the one value that came from outside. The contract is asked for
       its parameters, and the read is refused if they disagree with the market we meant. */
    const params = await ctx.chain.morphoMarketParams(id);
    const [mkt, pos, price, stock, usdc] = await Promise.all([
      ctx.chain.morphoMarket(id),
      address ? ctx.chain.morphoPosition(id, address) : Promise.resolve({ supplyShares: 0n, borrowShares: 0n, collateral: 0n }),
      ctx.chain.oraclePrice(params.oracle),
      address ? ctx.chain.tokenBalance(token.address, address).catch(() => 0n) : Promise.resolve(0n),
      address ? ctx.chain.usdcBalance(address).catch(() => 0n) : Promise.resolve(0n),
    ]);
    /* The interest rate model and the chain's clock, so the debt below includes the
       interest since lastUpdate instead of the totals as they were stored. A failure
       leaves the rate at zero and the stored totals are used, never a guess. */
    let rate = 0n; let head = 0;
    if (typeof ctx.chain.irmBorrowRate === 'function' && typeof ctx.chain.headTime === 'function') {
      try {
        [rate, head] = await Promise.all([
          ctx.chain.irmBorrowRate({
            irm: params.irm,
            marketParams: { loanToken: params.loanToken, collateralToken: params.collateralToken, oracle: params.oracle, irm: params.irm, lltv: params.lltv },
            market: { totalSupplyAssets: mkt.supplyAssets, totalSupplyShares: mkt.supplyShares, totalBorrowAssets: mkt.borrowAssets, totalBorrowShares: mkt.borrowShares, lastUpdate: mkt.lastUpdate, fee: mkt.fee },
          }),
          ctx.chain.headTime(),
        ]);
      } catch { rate = 0n; head = 0; }
    }
    chain = { params, mkt, pos, price: BigInt(price), stock: BigInt(stock), usdc: BigInt(usdc), rate: BigInt(rate), head: Number(head), at: now };
    cache.set(posKey, { at: now, v: chain });
    if (cache.size > 200) cache.delete(cache.keys().next().value);
  }
  const { params, mkt, pos, price } = chain;
  const loanDecimals = Number(ctx.cfg.base.usdcDecimals);
  /* A listing can outlive its market, or point at the wrong one. Both are refused rather
     than showing numbers from a market the person did not choose. */
  if (BigInt(params.lltv) === 0n || /^0x0{40}$/i.test(String(params.collateralToken))) {
    throw new BorrowError('market_missing', 'That market is not live on the chain right now.', 409);
  }
  if (String(params.collateralToken).toLowerCase() !== String(token.address).toLowerCase() || BigInt(params.lltv) !== BigInt(market.lltvWad)) {
    throw new BorrowError('market_mismatch', 'That market does not match the stock and loan to value shown. Nothing was read.', 409);
  }

  const elapsed = chain.head > mkt.lastUpdate ? BigInt(chain.head - mkt.lastUpdate) : 0n;
  const accrued = accrueBorrow({ totalBorrowAssets: mkt.borrowAssets, totalBorrowShares: mkt.borrowShares, rateWad: chain.rate, elapsed });
  /* The borrow side and the lend side come from the same rate: what a borrower pays is
     what a supplier earns, spread over the supply and after the market fee. */
  const rates = chain.rate > 0n ? ratePct(chain.rate) : null;
  const lend = chain.rate > 0n ? supplyRate({ borrowRateWad: chain.rate, totalBorrowAssets: accrued.borrowAssets, totalSupplyAssets: mkt.supplyAssets, feeWad: mkt.fee }) : null;
  const lendRates = lend ? ratePct(lend.rateWad) : null;
  const debt = borrowAssetsUp({ shares: pos.borrowShares, totalAssets: accrued.borrowAssets, totalShares: accrued.borrowShares });
  const lent = supplyAssetsDown({ shares: pos.supplyShares, totalAssets: mkt.supplyAssets, totalShares: mkt.supplyShares });
  const view = positionView({ collateral: pos.collateral, oraclePrice: price, lltv: params.lltv, debt });
  const stock = chain.stock;
  const supplied = supply == null ? stock : (supply > stock ? stock : supply);
  const collateralAfter = pos.collateral + supplied;
  /* Above DOVI's loan to value limit nothing is ever offered, however much room the
     market has. The cap is the smaller of that room and the per borrow limit. */
  /* What the market can actually lend right now: supplied USDC that is not already
     borrowed out. A borrow above it would revert, so it caps the offer too. */
  const liquidity = mkt.supplyAssets > mkt.borrowAssets ? mkt.supplyAssets - mkt.borrowAssets : 0n;
  const capOf = (collateral) => {
    if (BigInt(params.lltv) > limits.maxLltvWad) return 0n;
    const room = headroom({ collateral, oraclePrice: price, lltv: params.lltv, debt });
    const capped = room > limits.perBorrowMicro ? limits.perBorrowMicro : room;
    return capped > liquidity ? liquidity : capped;
  };
  const maxBorrow = capOf(pos.collateral);
  const maxBorrowWithSupply = capOf(collateralAfter);
  /* The way back to safety, if the position is under the floor: how much USDC to repay
     or how many shares to supply, each capped by the wallet, with the health it lands on. */
  const plan = protectPlan({ collateral: pos.collateral, oraclePrice: price, lltv: params.lltv, debt, stock, usdc: chain.usdc, floor: limits.minHealthWad });

  let whatIf = null;
  if (borrow > 0n) {
    /* The preview is what the borrow action would really do, so it is measured on the
       collateral already supplied, never on stock that is still in the wallet. The
       with supply figures are a separate answer, clearly labelled. */
    let reason = null;
    try { checkBorrow({ lltv: params.lltv, amountMicro: borrow, outstandingMicro: debt, collateral: pos.collateral, oraclePrice: price, debt, limits }); }
    catch (e) { reason = e.message; }
    const afterDebt = debt + borrow;
    const withSupply = supplied > 0n ? {
      collateral: String(collateralAfter),
      health: String(healthFactor({ collateral: collateralAfter, oraclePrice: price, lltv: params.lltv, debt: afterDebt }) || 0n),
      liquidationPrice: String(liquidationPrice({ collateral: collateralAfter, lltv: params.lltv, debt: afterDebt }) || 0n),
      maxBorrow: String(maxBorrowWithSupply),
    } : null;
    whatIf = {
      borrow: String(borrow),
      maxBorrow: String(maxBorrow),
      health: String(healthFactor({ collateral: pos.collateral, oraclePrice: price, lltv: params.lltv, debt: afterDebt }) || 0n),
      liquidationPrice: String(liquidationPrice({ collateral: pos.collateral, lltv: params.lltv, debt: afterDebt }) || 0n),
      allowed: !reason,
      reason,
      withSupply,
    };
  }

  const liqUsd = (raw) => (raw == null || BigInt(raw) === 0n ? null : String(oracleUsdMicro({ oraclePrice: BigInt(raw), collateralDecimals: token.decimals, loanDecimals })));
  /* A second opinion on the same stock. It is never used for health, only shown next to
     the oracle so a big disagreement is visible. Injected in tests, so no network there. */
  let nav = null;
  try {
    const np = await (ctx.stocknav || require('./stocknav')).prices(ctx, [token.symbol]);
    const x = np && np[token.symbol];
    if (x && Number(x.priceUsd) > 0) nav = { priceUsd: Number(x.priceUsd), updatedAt: x.updatedAt || null, stale: !!x.stale };
  } catch { /* the chart price is optional */ }
  return {
    token: { symbol: token.symbol, address: token.address, decimals: token.decimals },
    market: {
      id, lltvPct: market.lltvPct, lltvWad: String(params.lltv), liquidityUsd: market.liquidityUsd,
      oracle: params.oracle, loanToken: params.loanToken, collateralToken: params.collateralToken, irm: params.irm,
    },
    oracle: { price: String(price), usdMicro: String(oracleUsdMicro({ oraclePrice: price, collateralDecimals: token.decimals, loanDecimals })) },
    nav,
    rate: rates ? { ...rates, lendAprPct: lendRates.aprPct, lendApyPct: lendRates.apyPct, utilizationPct: Number((lend.utilizationWad * 10000n) / 10n ** 18n) / 100 } : null,
    wallet: { address: address || null, stock: String(stock), usdc: String(chain.usdc) },
    position: {
      collateral: String(pos.collateral),
      borrowShares: String(pos.borrowShares),
      supplyShares: String(pos.supplyShares),
      lent: String(lent),
      debt: String(debt),
      value: String(view.collateralValue),
      health: view.healthWad == null ? null : String(view.healthWad),
      ltv: view.ltvWad == null ? null : String(view.ltvWad),
      liquidationPrice: view.liquidationPrice == null ? null : String(view.liquidationPrice),
      liquidationUsdMicro: liqUsd(view.liquidationPrice),
    },
    whatIf: whatIf ? { ...whatIf, liquidationUsdMicro: liqUsd(whatIf.liquidationPrice), supply: String(supplied), withSupply: whatIf.withSupply ? { ...whatIf.withSupply, liquidationUsdMicro: liqUsd(whatIf.withSupply.liquidationPrice) } : null } : null,
    supplied: String(supplied),
    protect: plan ? {
      floor: Number(limits.minHealthWad) / 1e18,
      alert: Number(ALERT_HEALTH_WAD) / 1e18,
      repayNeedMicro: String(plan.repayNeed),
      repayMicro: String(plan.repay),
      repayHealth: plan.repayHealth == null ? null : String(plan.repayHealth),
      canRepay: plan.canRepay,
      supplyNeedUnits: String(plan.supplyNeed),
      supplyUnits: String(plan.supply),
      supplyHealth: plan.supplyHealth == null ? null : String(plan.supplyHealth),
      canSupply: plan.canSupply,
    } : null,
    maxBorrow: String(maxBorrow),
    liquidity: String(liquidity),
    maxBorrowWithSupply: String(maxBorrowWithSupply),
    limits: limitsView(limits),
    borrowEnabled: borrowOn(ctx),
    readAt: now,
  };
}

/* Every USDC owed by one address across every market DOVI knows, listed now or
   remembered from an earlier read, which is what the per account cap counts. One
   multicall for positions and one for the market totals. */
async function outstandingFor(ctx, address, { fresh = false } = {}) {
  if (!address) return 0n;
  if (!ctx.chain || typeof ctx.chain.morphoPositions !== 'function' || typeof ctx.chain.morphoMarkets !== 'function') return 0n;
  const d = await marketsFor(ctx);
  const ids = [...new Set(d.markets.flatMap((t) => t.markets.map((m) => m.id)))];
  if (!ids.length) return 0n;
  const key = String(address).toLowerCase();
  const cache = ctx.morphoDebtCache || (ctx.morphoDebtCache = new Map());
  const now = ctx.now ? ctx.now() : Date.now();
  const hit = cache.get(key);
  if (!fresh && hit && now - hit.at < POS_TTL_MS) return hit.v;
  const [positions, markets] = await Promise.all([ctx.chain.morphoPositions(ids, address), ctx.chain.morphoMarkets(ids)]);
  let total = 0n;
  positions.forEach((p, i) => {
    const m = markets[i];
    if (p && m && p.borrowShares > 0n) total += borrowAssetsUp({ shares: p.borrowShares, totalAssets: m.borrowAssets, totalShares: m.borrowShares });
  });
  cache.set(key, { at: now, v: total });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return total;
}

/* Everything one address has open across every market DOVI lists, for the Borrow home:
   the USDC owed in total, what the collateral is worth at each market's own oracle, and
   the lowest health of any one position, which is the one that liquidates first. */
async function portfolioFor(ctx, address) {
  const empty = { address: address || null, debt: '0', value: '0', lent: '0', health: null, markets: [], limits: limitsView() };
  if (!address || !ctx.chain || typeof ctx.chain.morphoPositions !== 'function' || typeof ctx.chain.oraclePrices !== 'function') return empty;
  const d = await marketsFor(ctx);
  const all = [];
  for (const t of d.markets) for (const m of t.markets) all.push({ ...m, token: t });
  if (!all.length) return empty;
  const now = ctx.now ? ctx.now() : Date.now();
  const key = String(address).toLowerCase();
  const cache = ctx.morphoPortCache || (ctx.morphoPortCache = new Map());
  const hit = cache.get(key);
  if (hit && now - hit.at < POS_TTL_MS) return hit.v;
  const [positions, markets, prices] = await Promise.all([
    ctx.chain.morphoPositions(all.map((m) => m.id), address),
    ctx.chain.morphoMarkets(all.map((m) => m.id)),
    ctx.chain.oraclePrices(all.map((m) => m.oracle)),
  ]);
  let debt = 0n; let value = 0n; let lentTotal = 0n; let lowest = null;
  const open = [];
  all.forEach((m, i) => {
    const p = positions[i]; const mk = markets[i]; const px = prices[i];
    if (!p || !mk || px == null) return;
    const owed = borrowAssetsUp({ shares: p.borrowShares, totalAssets: mk.borrowAssets, totalShares: mk.borrowShares });
    const lent = supplyAssetsDown({ shares: p.supplyShares, totalAssets: mk.supplyAssets, totalShares: mk.supplyShares });
    const worth = (p.collateral * BigInt(px)) / 10n ** 36n;
    if (p.collateral === 0n && owed === 0n && lent === 0n) return;
    debt += owed; value += worth; lentTotal += lent;
    const hf = owed === 0n ? null : (worth * BigInt(m.lltvWad)) / owed;
    if (hf != null && (lowest == null || hf < lowest)) lowest = hf;
    const liq = liquidationPrice({ collateral: p.collateral, lltv: BigInt(m.lltvWad), debt: owed });
    open.push({
      symbol: m.token.symbol, marketId: m.id, lltvPct: m.lltvPct, decimals: m.token.decimals,
      collateral: String(p.collateral), debt: String(owed), value: String(worth), lent: String(lent),
      health: hf == null ? null : String(hf),
      liquidationUsdMicro: liq == null ? null : String(oracleUsdMicro({ oraclePrice: liq, collateralDecimals: m.token.decimals, loanDecimals: Number(ctx.cfg.base.usdcDecimals) })),
      oracleUsdMicro: String(oracleUsdMicro({ oraclePrice: BigInt(px), collateralDecimals: m.token.decimals, loanDecimals: Number(ctx.cfg.base.usdcDecimals) })),
    });
  });
  open.sort((a, b) => (BigInt(b.debt) > BigInt(a.debt) ? 1 : BigInt(b.debt) < BigInt(a.debt) ? -1 : 0));
  const v = { ...empty, address, debt: String(debt), value: String(value), lent: String(lentTotal), health: lowest == null ? null : String(lowest), markets: open, limits: limitsView(), readAt: now };
  cache.set(key, { at: now, v });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return v;
}

const SCAN_FIRST_MS = 2 * 60 * 1000;
const SCAN_EVERY_MS = 30 * 60 * 1000;

module.exports = { marketsFor, marketFor, positionFor, portfolioFor, outstandingFor, scanNewMarkets, lltvPct, API, SCAN_FIRST_MS, SCAN_EVERY_MS };
