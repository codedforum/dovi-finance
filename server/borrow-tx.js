'use strict';
/* Borrowing against stocks: the wallet calls, prepared but never signed here.

   Every call is built from a fresh on chain read (server/morpho.js), and the market
   parameters always come back from idToMarketParams, so the struct the wallet signs is the
   one the market id names. The caps in server/borrow.js are checked here, again, before
   anything is built, all of them read from server/borrow.js LIMITS.
   The caller's own wallet is both onBehalf and receiver, so no Morpho authorization is
   needed: msg.sender is the account the position belongs to. */
const { encodeFunctionData, getAddress, formatUnits } = require('viem');
const morpho = require('./morpho');
const { BorrowError, LIMITS, healthFactor, liquidationPrice, oracleUsdMicro, checkBorrow, pctText } = require('./borrow');
const { MORPHO_BLUE: MORPHO } = require('./chain-client');
const { recordActivity } = require('./activity');

/* The repay approval carries a little interest headroom: the debt grows between the read
   and the block, and a shares close is immune to a front run, so only the approval needs
   the margin. Half a percent (one two hundredth) plus a cent, and the batch resets it to
   zero afterwards. The wallet must cover the whole approval, because the repay can pull
   the debt as it stands at that block, which is never less than the read. */
const REPAY_MARGIN_DIVISOR = 200n;
const REPAY_MARGIN_FLOOR = 10000n;
const ERC20_ABI = [
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [{ type: 'bool' }] },
];
const MARKET_PARAMS = {
  type: 'tuple', name: 'marketParams',
  components: [{ name: 'loanToken', type: 'address' }, { name: 'collateralToken', type: 'address' }, { name: 'oracle', type: 'address' }, { name: 'irm', type: 'address' }, { name: 'lltv', type: 'uint256' }],
};
const MORPHO_ABI = [
  { type: 'function', name: 'supplyCollateral', stateMutability: 'nonpayable', inputs: [MARKET_PARAMS, { name: 'assets', type: 'uint256' }, { name: 'onBehalf', type: 'address' }, { name: 'data', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'borrow', stateMutability: 'nonpayable', inputs: [MARKET_PARAMS, { name: 'assets', type: 'uint256' }, { name: 'shares', type: 'uint256' }, { name: 'onBehalf', type: 'address' }, { name: 'receiver', type: 'address' }], outputs: [] },
  { type: 'function', name: 'repay', stateMutability: 'nonpayable', inputs: [MARKET_PARAMS, { name: 'assets', type: 'uint256' }, { name: 'shares', type: 'uint256' }, { name: 'onBehalf', type: 'address' }, { name: 'data', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'withdrawCollateral', stateMutability: 'nonpayable', inputs: [MARKET_PARAMS, { name: 'assets', type: 'uint256' }, { name: 'onBehalf', type: 'address' }, { name: 'receiver', type: 'address' }], outputs: [] },
  { type: 'function', name: 'supply', stateMutability: 'nonpayable', inputs: [MARKET_PARAMS, { name: 'assets', type: 'uint256' }, { name: 'shares', type: 'uint256' }, { name: 'onBehalf', type: 'address' }, { name: 'data', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'withdraw', stateMutability: 'nonpayable', inputs: [MARKET_PARAMS, { name: 'assets', type: 'uint256' }, { name: 'shares', type: 'uint256' }, { name: 'onBehalf', type: 'address' }, { name: 'receiver', type: 'address' }], outputs: [] },
];
const ACTIONS = new Set(['supply', 'borrow', 'repay', 'withdraw', 'lend', 'unlend']);
/* One action, one event, one activity kind. The amount always comes from the event. */
const EVENT_OF = { supply: 'SupplyCollateral', borrow: 'Borrow', repay: 'Repay', withdraw: 'WithdrawCollateral', lend: 'Supply', unlend: 'Withdraw' };
const KIND_OF = { supply: 'borrow_supply', borrow: 'borrow_take', repay: 'borrow_repay', withdraw: 'borrow_withdraw', lend: 'borrow_lend', unlend: 'borrow_unlend' };

const digits = (v) => (/^\d+$/.test(String(v == null ? '' : v).trim()) ? BigInt(String(v).trim()) : null);
const usdText = (micro) => '$' + (Number(micro) / 1e6).toFixed(2);
const paramsOf = (d) => [getAddress(d.market.loanToken), getAddress(d.market.collateralToken), getAddress(d.market.oracle), getAddress(d.market.irm), BigInt(d.market.lltvWad)];
const approveData = (spender, amount) => encodeFunctionData({ abi: ERC20_ABI, functionName: 'approve', args: [spender, amount] });

/* The numbers the sheet shows before signing, all from the same read the calls were built
   from. The liquidation price is in dollars per whole stock, from the market oracle. */
function viewAfter({ token, price, lltv, collateral, debt }) {
  const hf = debt === 0n ? null : healthFactor({ collateral, oraclePrice: price, lltv, debt });
  const liq = debt === 0n ? null : liquidationPrice({ collateral, lltv, debt });
  return {
    health: hf == null ? null : String(hf),
    liquidationUsdMicro: liq == null ? null : String(oracleUsdMicro({ oraclePrice: liq, collateralDecimals: token.decimals })),
    oracleUsdMicro: String(oracleUsdMicro({ oraclePrice: price, collateralDecimals: token.decimals })),
  };
}

async function prepare(ctx, { address, token, lltvPct: pct, action, amountMicro = null, amountUnits = null, limits = LIMITS }) {
  if (!address) throw new BorrowError('no_wallet', 'Connect a wallet first, then try again.', 409);
  const act = String(action || '');
  if (!ACTIONS.has(act)) throw new BorrowError('bad_action', 'That is not a borrow action.');
  if (!address) throw new BorrowError('no_wallet', 'Connect your wallet first.', 409);
  const owner = getAddress(String(address).toLowerCase());
  // Fresh: the debt moves every second, and a prepare must see what the contract sees.
  const d = await morpho.positionFor(ctx, { address: owner, token, lltvPct: pct, fresh: true, limits });
  const lltv = BigInt(d.market.lltvWad);
  if (lltv > limits.maxLltvWad) throw new BorrowError('lltv_too_high', 'That market lends too much against a stock. Only markets at ' + pctText(limits.maxLltvWad) + ' or less are allowed.', 409);
  const params = paramsOf(d);
  const collateral = BigInt(d.position.collateral);
  const debt = BigInt(d.position.debt);
  const shares = BigInt(d.position.borrowShares);
  const price = BigInt(d.oracle.price);
  const stock = BigInt(d.wallet.stock);
  const usdc = BigInt(d.wallet.usdc);
  const usdcToken = getAddress(String(ctx.cfg.base.usdc).toLowerCase());
  const base = { ok: true, action: act, token: d.token, market: d.market };

  if (act === 'supply') {
    const amount = digits(amountUnits);
    if (amount == null || amount === 0n) throw new BorrowError('bad_amount', 'Enter how many shares to supply.');
    if (amount > stock) throw new BorrowError('over_balance', 'You hold ' + stock + ' base units of ' + token.symbol + ' and this is ' + amount + '.', 409);
    const after = collateral + amount;
    return {
      ...base,
      calls: [
        { to: getAddress(token.address), value: '0', label: 'Approve ' + token.symbol, data: approveData(MORPHO, amount) },
        { to: MORPHO, value: '0', label: 'Supply ' + token.symbol, data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'supplyCollateral', args: [params, amount, owner, '0x'] }) },
      ],
      summary: { kind: 'supply', symbol: token.symbol, lltvPct: d.market.lltvPct, collateralBefore: String(collateral), collateral: String(after), debtBefore: String(debt), debt: String(debt), ...viewAfter({ token, price, lltv, collateral: after, debt }) },
    };
  }

  if (act === 'borrow') {
    const amount = digits(amountMicro);
    if (amount == null) throw new BorrowError('bad_amount', 'Enter an amount.');
    /* The per account cap counts every market, not just this one. A failed read throws
       rather than counting as zero, because zero would let the cap through. */
    const outstanding = await morpho.outstandingFor(ctx, owner, { fresh: true });
    checkBorrow({ lltv, amountMicro: amount, outstandingMicro: outstanding, collateral, oraclePrice: price, debt, limits });
    const liquidity = BigInt(d.liquidity);
    if (amount > liquidity) throw new BorrowError('thin_market', 'This market only has ' + usdText(liquidity) + ' of USDC to lend right now.', 409);
    const after = debt + amount;
    return {
      ...base,
      calls: [{ to: MORPHO, value: '0', label: 'Borrow USDC', data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'borrow', args: [params, amount, 0n, owner, owner] }) }],
      summary: { kind: 'borrow', symbol: token.symbol, lltvPct: d.market.lltvPct, amount: String(amount), collateralBefore: String(collateral), collateral: String(collateral), debtBefore: String(debt), debt: String(after), outstanding: String(outstanding + amount), ...viewAfter({ token, price, lltv, collateral, debt: after }) },
    };
  }

  if (act === 'repay') {
    if (shares === 0n) throw new BorrowError('nothing_owed', 'Nothing is borrowed in this market.');
    const partial = digits(amountMicro);
    if (amountMicro != null && amountMicro !== '' && (partial == null || partial === 0n)) throw new BorrowError('bad_amount', 'Enter an amount, or leave it empty to close it all.');
    if (partial != null) {
      // A fixed amount is repaid as assets: interest cannot make it revert, and the
      // approval is exactly that amount, so nothing is left behind.
      if (partial > debt) throw new BorrowError('above_debt', 'You owe ' + usdText(debt) + ' here. Enter that or less, or leave it empty to close it all.', 409);
      if (usdc < partial) throw new BorrowError('short_usdc', 'That needs ' + usdText(partial) + ' USDC and you have ' + usdText(usdc) + '.', 409);
      const left = debt - partial;
      return {
        ...base,
        calls: [
          { to: usdcToken, value: '0', label: 'Approve USDC', data: approveData(MORPHO, partial) },
          { to: MORPHO, value: '0', label: 'Repay USDC', data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'repay', args: [params, partial, 0n, owner, '0x'] }) },
        ],
        summary: { kind: 'repay', partial: true, symbol: token.symbol, lltvPct: d.market.lltvPct, amount: String(partial), approve: String(partial), collateralBefore: String(collateral), collateral: String(collateral), debtBefore: String(debt), debt: String(left), ...viewAfter({ token, price, lltv, collateral, debt: left }) },
      };
    }
    /* Shares, not assets: interest accrues between now and the block, so a fixed asset
       amount can revert or leave dust. The approval carries half a percent plus a cent for
       that interest, and the last call puts the allowance back to zero. The balance check
       is against the approval, not the debt, because the repay can pull more than the read
       said and a wallet with exactly the debt would revert. */
    const approveFor = debt + debt / REPAY_MARGIN_DIVISOR + REPAY_MARGIN_FLOOR;
    if (usdc < approveFor) throw new BorrowError('short_usdc', 'Closing this needs about ' + usdText(approveFor) + ' USDC, the debt plus a little interest headroom, and you have ' + usdText(usdc) + '. Repay part of it instead.', 409);
    return {
      ...base,
      calls: [
        { to: usdcToken, value: '0', label: 'Approve USDC', data: approveData(MORPHO, approveFor) },
        { to: MORPHO, value: '0', label: 'Repay USDC', data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'repay', args: [params, 0n, shares, owner, '0x'] }) },
        { to: usdcToken, value: '0', label: 'Reset the USDC approval', data: approveData(MORPHO, 0n) },
      ],
      summary: { kind: 'repay', partial: false, symbol: token.symbol, lltvPct: d.market.lltvPct, approve: String(approveFor), collateralBefore: String(collateral), collateral: String(collateral), debtBefore: String(debt), debt: '0', ...viewAfter({ token, price, lltv, collateral, debt: 0n }) },
    };
  }

  if (act === 'lend') {
    const amount = digits(amountMicro);
    if (amount == null || amount === 0n) throw new BorrowError('bad_amount', 'Enter an amount.');
    if (amount > usdc) throw new BorrowError('over_balance', 'You have ' + usdText(usdc) + ' USDC and this is ' + usdText(amount) + '.', 409);
    const lentBefore = BigInt(d.position.lent);
    return {
      ...base,
      calls: [
        { to: usdcToken, value: '0', label: 'Approve USDC', data: approveData(MORPHO, amount) },
        { to: MORPHO, value: '0', label: 'Supply USDC', data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'supply', args: [params, amount, 0n, owner, '0x'] }) },
      ],
      summary: { kind: 'lend', symbol: token.symbol, lltvPct: d.market.lltvPct, amount: String(amount), apyPct: d.rate ? d.rate.lendApyPct : null, lentBefore: String(lentBefore), lent: String(lentBefore + amount), debtBefore: String(debt), debt: String(debt), ...viewAfter({ token, price, lltv, collateral, debt }) },
    };
  }

  if (act === 'unlend') {
    const shares = BigInt(d.position.supplyShares);
    if (shares === 0n) throw new BorrowError('nothing_supplied', 'You have no USDC supplied in this market.');
    const expected = BigInt(d.position.lent);
    const liquidity = BigInt(d.liquidity);
    if (expected > liquidity) throw new BorrowError('thin_market', 'The market has only ' + usdText(liquidity) + ' free to withdraw right now, because borrowers are using the rest.', 409);
    return {
      ...base,
      calls: [{ to: MORPHO, value: '0', label: 'Withdraw USDC', data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'withdraw', args: [params, 0n, shares, owner, owner] }) }],
      summary: { kind: 'unlend', symbol: token.symbol, lltvPct: d.market.lltvPct, amount: String(expected), apyPct: d.rate ? d.rate.lendApyPct : null, lentBefore: String(expected), lent: '0', debtBefore: String(debt), debt: String(debt), ...viewAfter({ token, price, lltv, collateral, debt }) },
    };
  }

  const amount = digits(amountUnits);
  if (amount == null || amount === 0n) throw new BorrowError('bad_amount', 'Enter how many shares to withdraw.');
  if (amount > collateral) throw new BorrowError('over_balance', 'You have supplied less than that in this market.', 409);
  const after = collateral - amount;
  if (debt > 0n) {
    const hf = healthFactor({ collateral: after, oraclePrice: price, lltv, debt });
    if (hf == null || hf < limits.minHealthWad) throw new BorrowError('too_risky', 'That would leave you too close to liquidation. Repay some USDC first.', 409);
  }
  return {
    ...base,
    calls: [{ to: MORPHO, value: '0', label: 'Withdraw ' + token.symbol, data: encodeFunctionData({ abi: MORPHO_ABI, functionName: 'withdrawCollateral', args: [params, amount, owner, owner] }) }],
    summary: { kind: 'withdraw', symbol: token.symbol, lltvPct: d.market.lltvPct, collateralBefore: String(collateral), collateral: String(after), debtBefore: String(debt), debt: String(debt), ...viewAfter({ token, price, lltv, collateral: after, debt }) },
  };
}

/* The receipt for a signed borrow. The transaction is read back from the chain and the
   amount is taken from the Morpho event, never from what the client says it did, so a
   forged or mistaken body can only fail to match. Recording is idempotent per tx. */
async function confirm(ctx, { userId, address, marketId, action, txHash }) {
  if (!userId) throw new BorrowError('no_user', 'Sign in first.', 401);
  const act = String(action || '');
  if (!ACTIONS.has(act)) throw new BorrowError('bad_action', 'That is not a borrow action.');
  if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash || ''))) throw new BorrowError('bad_tx', 'That is not a transaction hash.');
  if (!ctx.chain || typeof ctx.chain.morphoEvents !== 'function') throw new BorrowError('chain_off', 'The chain is not available right now.', 503);
  const id = String(marketId || '').toLowerCase();
  const d = await morpho.marketsFor(ctx);
  const market = d.markets.flatMap((t) => t.markets.map((m) => ({ ...m, token: t }))).find((m) => String(m.id).toLowerCase() === id);
  if (!market) throw new BorrowError('no_market', 'That market is not one DOVI lists.', 404);
  const r = await ctx.chain.morphoEvents(txHash);
  if (!r) throw new BorrowError('tx_pending', 'That transaction is not on the chain yet. Try again in a moment.', 409);
  if (r.status !== 'success') throw new BorrowError('tx_failed', 'That transaction failed on the chain, so nothing moved.', 409);
  const ev = r.events.find((e) => e.name === EVENT_OF[act] && String(e.args.id).toLowerCase() === id);
  if (!ev) throw new BorrowError('no_event', 'That transaction did not do that in this market.', 409);
  if (!address) throw new BorrowError('no_wallet', 'Connect your wallet first.', 409);
  const owner = getAddress(String(address).toLowerCase());
  const holder = String((act === 'withdraw' ? ev.args.receiver : ev.args.onBehalf) || '').toLowerCase();
  if (holder !== owner.toLowerCase()) throw new BorrowError('not_yours', 'That transaction was for another account.', 403);
  const ref = String(txHash).toLowerCase();
  const kind = KIND_OF[act];
  const seen = ctx.db.prepare('SELECT id FROM activity WHERE user_id = ? AND ref = ? AND kind = ?').get(userId, ref, kind);
  if (seen) return { ok: true, already: true, kind };
  const assets = BigInt(ev.args.assets || 0n);
  const inStock = act === 'supply' || act === 'withdraw';
  recordActivity(ctx.db, {
    userId, kind, ref, counterparty: market.token.symbol,
    amountMicro: inStock ? null : assets,
    amountText: inStock ? formatUnits(assets, Number(market.token.decimals)) + ' ' + market.token.symbol : null,
    status: 'done',
    now: ctx.now ? ctx.now() : Date.now(),
  });
  // From here on the position is watched for a health alert until it is closed.
  require('./borrowwatch').watch(ctx.db, { userId, marketId: id, now: ctx.now ? ctx.now() : Date.now() });
  return { ok: true, kind, assets: String(assets) };
}

module.exports = { prepare, confirm, MORPHO, MORPHO_ABI, ERC20_ABI, ACTIONS, KIND_OF };
