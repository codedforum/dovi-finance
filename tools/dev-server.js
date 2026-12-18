'use strict';
// Local development and browser testing only. Uses an in-memory database, a fake chain and a mock wallet.
// It is never imported by server/index.js and refuses to run unless DOVI_ENV=dev.
if (process.env.DOVI_ENV !== 'dev') { console.error('Set DOVI_ENV=dev to run the dev server.'); process.exit(1); }
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');
const { decodeFunctionData } = require('viem');
const { makeCtx, fakeChain } = require('../test/helpers');
const { createApp } = require('../server/app');
const { makeHub, makeNotifier } = require('../server/notifications');
const { userFromSession } = require('../server/auth/login');
const { cookieFor } = require('../server/auth/session');
const abi = require('../server/abi/DoviClaim.json');
const { feeFor } = require('../server/money');

const PORT = Number(process.env.PORT || 3399);
// The shell environment is passed through underneath the dev overrides, so a rail can be switched
// on for one run (DOVI_TOKENS_JSON, DOVI_STOCK_RAIL) without editing this file.
const ctx = makeCtx({ env: {
  ...process.env,
  DOVI_ENV: 'dev', DOVI_URL: 'http://localhost:' + PORT, X_CLIENT_ID: 'dev', X_REDIRECT_URI: 'http://localhost:' + PORT + '/api/auth/x/callback',
} });
// dev only: make one dev identity an admin so the announcement screen can be checked locally
if (process.env.DOVI_ENV === 'dev' && process.env.DOVI_ADMINS) ctx.cfg.admins = String(process.env.DOVI_ADMINS).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
ctx.devMock = true; ctx.cfg.claim.lockEnabled = true;
ctx.cfg.giveaway = true; ctx.cfg.payBaseUrl = 'http://localhost:' + PORT;
ctx.engagement = { async tweet(id) { return { id, authorId: '555', authorHandle: 'bob', isReply: false }; }, async retweeters() { return ['amara', 'kofi', 'lena', 'tunde', 'zed', 'ola', 'ife'].map((h, i) => ({ id: String(100 + i), handle: h })); }, async replies() { return ['amara', 'kofi', 'lena', 'tunde', 'zed', 'ola', 'bob'].map((h, i) => ({ id: h === 'bob' ? '555' : String(100 + i), handle: h })); }, async quotes() { return []; } }; // The market venue is keyed, and testing it locally needs the key (and its URL) to survive the
// wipe of production-only switches above.
ctx.env = {};
for (const k of ['DOVI_FLASH_KEY', 'DOVI_FLASH_URL', 'FLASH_API_KEY']) if (process.env[k]) ctx.env[k] = process.env[k];
ctx.cfg.publicDir = path.join(__dirname, '..', 'public');
ctx.now = () => Date.now(); ctx.clock = null;
ctx.hub = makeHub();
// local push testing only: keys come from the shell env, never from a file in the repo
if (process.env.DOVI_VAPID_PUBLIC_KEY) ctx.push = require('../server/push').makePush(process.env, ctx.db, { now: ctx.now });
ctx.notify = makeNotifier(ctx.db, ctx.hub, ctx.now, ctx.push || null);
const secret = crypto.randomBytes(16).toString('hex');
ctx.sessions = { mint: (id, jti) => { const p = Buffer.from(JSON.stringify({ id, jti: jti || null, iat: Date.now() })).toString('base64url'); return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex'); }, read: (t) => { const i = String(t).lastIndexOf('.'); const p = t.slice(0, i); if (t.slice(i + 1) !== crypto.createHmac('sha256', secret).update(p).digest('hex')) return null; try { const j = JSON.parse(Buffer.from(p, 'base64url').toString()); return { identity: j.id, jti: j.jti, iatMs: j.iat }; } catch { return null; } }, verify: (t) => { const r = ctx.sessions.read(t); return r ? r.identity : null; } };
ctx.cdpAuth = { mintFor: (id) => 'dev-jwt-' + id, jwks: () => ({ keys: [] }) };
ctx.cdpProxy = (req, res) => { res.writeHead(404); res.end(); };
ctx.emailOtp = { start: async () => ({ sent: true, devCode: '123456' }), verify: (email, code) => { if (code !== '123456') throw new Error('That code did not work.'); return { email: String(email).toLowerCase(), identity: 'email:' + String(email).toLowerCase() }; } };
ctx.googleAuth = { verifyGoogleIdToken: async () => { throw new Error('no google in dev'); } };
ctx.onramp = { onrampUrl: async ({ address }) => ({ url: 'about:blank#' + address }), providers: () => [{ id: 'coinbase' }] };
const XUSERS = { amara: '42', bob: '555', kofi: '43', carol: '777' };
ctx.fetch = async (url, o) => { const h = String(url).split('/').pop().toLowerCase(); return XUSERS[h] ? { status: 200, json: async () => ({ user: { id: XUSERS[h], screen_name: h, protected: false, name: h[0].toUpperCase() + h.slice(1) + ' Obi', followers: 12400, verification: { verified: h === 'amara' }, description: 'Builder, runner, coffee person. Lagos.' } }) } : fetch(url, o); };
ctx.chain.usdcBalance = async () => 7000000n;
// The fake pool quotes by side, so it has to know which of the two is USDC even without the test
// token rail switched on.
ctx.chain.usdcAddr = ctx.cfg.base.usdc;
ctx.executor = { async createClaimFor({ payer, id, recipientHash, amountMicro, expiry }) { ctx.chain.onchainCreate(id, { sender: payer, amount: BigInt(amountMicro), fee: feeFor(BigInt(amountMicro), ctx.cfg.claim), expiry, recipientHash }); return { txHash: '0x' + crypto.randomBytes(32).toString('hex') }; } };
ctx.chain.readAutoPay = async (payer) => ctx.chain.autoPays.get(String(payer).toLowerCase()) || { perPayment: 0n, perDay: 0n };
if (process.env.DOVI_DEV_TOKENS === '1') ctx.cfg.tokens = [{ symbol: 'VIBES', name: 'Vibes', address: '0x2222222222222222222222222222222222222222', decimals: 18, minUnits: 10n ** 18n, perClaimUnits: 1000n * 10n ** 18n, test: true }];
if (process.env.DOVI_DEV_TOKENS === '1') { ctx.cfg.pool = { address: '0x3333333333333333333333333333333333333333' }; ctx.chain.usdcAddr = ctx.cfg.base.usdc; ctx.cfg.tokens[0].faucet = true; }
// Balance is what the dev trades have actually left, per token, so a position only exists once it
// was bought and a sale really does empty it. The shared fake answer is 18-decimal sized, which
// reads as billions once a stock's 8 decimals are applied.
ctx.chain.tokenBalance = async (token) => {
  if (String(token).toLowerCase() === String(ctx.cfg.base.usdc).toLowerCase()) return 7000000n;
  let bal = 0n;
  for (const f of ctx.chain.tokenFills) {
    if (String(f.token).toLowerCase() !== String(token).toLowerCase()) continue;
    bal += f.direction === 'sell' ? -BigInt(f.value) : BigInt(f.value);
  }
  return bal > 0n ? bal : 0n;
};
// Local borrow screen with real numbers: a fixed market listing for one stock, a standing
// position and a stock balance. Only the listing read is faked; the market read, the math
// and the rendering are the same code production runs.
if (process.env.DOVI_DEV_MORPHO === '1' && ctx.cfg.tokens.length) {
  const stock = ctx.cfg.tokens.find((t) => t.symbol === 'NVDAc') || ctx.cfg.tokens[0];
  const id = '0x' + 'ab'.repeat(32);
  const oracle = '0x00000000000000000000000000000000000000a1';
  const plainFetch = ctx.fetch;
  const listing = (mid, lltv, supplyUsd, liquidityUsd) => ({ marketId: mid, lltv, oracle: { address: oracle }, collateralAsset: { address: stock.address, symbol: stock.symbol }, loanAsset: { address: ctx.cfg.base.usdc, symbol: 'USDC' }, state: { supplyAssetsUsd: supplyUsd, liquidityAssetsUsd: liquidityUsd } });
  ctx.fetch = async (url, o) => (String(url).includes('blue-api.morpho.org')
    ? { status: 200, json: async () => ({ data: { markets: { items: [listing(id, '770000000000000000', 1000, 500), listing('0x' + 'cd'.repeat(32), '625000000000000000', 2000, 1500)] } } }) }
    : plainFetch(url, o));
  ctx.chain.morpho.params.set(id, { loanToken: ctx.cfg.base.usdc, collateralToken: stock.address, oracle, irm: '0x46415998764C29aB2a25CbeA6254146D50D22687', lltv: 770000000000000000n });
  // 100 USDC borrowed against 1e14 shares, and the demo position holds half of them: 50 USDC.
  // DOVI_DEV_RISK=1 holds 70 instead, which puts health under the 1.50 floor so the
  // protect block can be checked in a browser.
  const risk = process.env.DOVI_DEV_RISK === '1';
  ctx.chain.morpho.markets.set(id, { supplyAssets: 1000n * 10n ** 6n, supplyShares: 1000n * 10n ** 12n, borrowAssets: 100n * 10n ** 6n, borrowShares: 100n * 10n ** 12n, lastUpdate: Math.floor(Date.now() / 1000) - 3600, fee: 0n });
  ctx.chain.morpho.prices.set(oracle, 128n * 10n ** 34n); // one 8-decimal NVDAc is $128
  ctx.chain.irmRates.set('0x46415998764c29ab2a25cbea6254146d50d22687', 10n ** 10n); // about 31.5% a year
  ctx.chain.headTimestamp = Math.floor(Date.now() / 1000);
  const demoPos = { supplyShares: 0n, borrowShares: (risk ? 70n : 50n) * 10n ** 12n, collateral: 100000000n };
  const noPos = { supplyShares: 0n, borrowShares: 0n, collateral: 0n };
  ctx.chain.morphoPosition = async (mid) => (mid === id ? demoPos : noPos);
  ctx.chain.morphoPositions = async (ids) => ids.map((mid) => (mid === id ? demoPos : noPos));
  const devBalance = ctx.chain.tokenBalance;
  ctx.chain.tokenBalance = async (token, owner) => (String(token).toLowerCase() === String(stock.address).toLowerCase() ? 200000000n : devBalance(token, owner));
}
if (process.env.DOVI_DEV_NAIRA === '1') {
  ctx.env = { ...(ctx.env || {}), DOVI_NAIRA: '1' }; ctx.cfg.base.testnet = true;
  ctx.executor.address = async () => '0x00000000000000000000000000000000000e0ec1';
  ctx.executor.sendUsdc = async () => ({ txHash: '0x' + crypto.randomBytes(32).toString('hex') });
  const plainFetch = ctx.fetch;
  ctx.fetch = async (url, o) => (String(url).includes('er-api') ? { ok: true, status: 200, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: Math.floor(Date.now() / 1000) }) } : plainFetch(url, o));
  if (process.env.DOVI_DEV_KORA === '1') {
    const { KoraError } = require('../lib/kora');
    ctx.kora = { test: true,
      async resolve({ account }) { if (String(account).startsWith('000')) return { accountName: 'ADA OBI' }; throw new KoraError('rejected', 'no account'); },
      async initCharge({ amountKobo }) { return { amountExpectedKobo: String(BigInt(amountKobo) + 5000n), account: { bankName: 'Wema Bank', accountNumber: '8012345678', accountName: 'DOVI', expiresAt: Date.now() + 1800000 } }; },
      async getCharge() { return { status: 'success', amountPaidKobo: '99999999999' }; },
      async disburse() { return { status: 'pending' }; }, async getPayout() { return { status: 'success' }; } };
  }
  if (process.env.DOVI_DEV_AGENT === '1') ctx.agentLLM = { async ask({ handle }) { return { action: 'chat', reply: 'Yes, you are signed in as @' + (handle || 'you') + '. I only know your DOVI account, nothing else about you. I can check your balance, send or request money, or help you cash out to naira.' }; } };
  setInterval(() => require('../server/naira').tick(ctx).catch(() => {}), 5000).unref();
}
const { handler } = createApp(ctx);

async function readBody(req) { const c = []; for await (const x of req) c.push(x); return c.length ? JSON.parse(Buffer.concat(c).toString()) : {}; }
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o, (_, v) => (typeof v === 'bigint' ? v.toString() : v))); };
/* A dev login with a malformed identity (no "kind:" prefix) used to throw out of the request handler
   and kill the dev server mid-test. Answer instead. */
function devUserOrNull(ctx, res, identity, opts) {
  try { return userFromSession(ctx, identity, opts); } catch (e) {
    if (e && e.code === 'bad_session_identity') { json(res, 400, { error: 'bad_session_identity', message: 'Use an identity like email:you@example.com or x:yourhandle.' }); return null; }
    throw e;
  }
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && u.pathname === '/api/dev/login') {
    const identity = u.searchParams.get('identity') || 'email:alice@mail.com';
    const label = u.searchParams.get('label') || null;
    const user = devUserOrNull(ctx, res, identity, { label }); if (!user) return;
    // Two borrow receipts so the Activity view has real rows to draw in dev.
    if (process.env.DOVI_DEV_MORPHO === '1' && !ctx.db.prepare('SELECT 1 FROM activity WHERE user_id = ? AND kind = ?').get(user.id, 'borrow_take')) {
      const ins = ctx.db.prepare('INSERT INTO activity (user_id, kind, ref, counterparty, amount_micro, amount_text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const h = '0x' + 'ab'.repeat(32); const now = Date.now();
      ins.run(user.id, 'borrow_take', h, 'NVDAc', '25000000', null, 'done', now - 3600000);
      ins.run(user.id, 'borrow_supply', h, 'NVDAc', null, '1 NVDAc', 'done', now - 3500000);
    }
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': cookieFor(ctx.sessions.mint(identity), { secure: false }) });
    res.end('<p>signed in as ' + identity + ' user ' + user.id + '</p>');
    return;
  }
  if (u.pathname === '/api/dev/login' && req.method === 'POST') {
    const { identity, label } = await readBody(req);
    const user = devUserOrNull(ctx, res, identity, { label }); if (!user) return;
    if (label) ctx.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(label, user.id);
    if (label && /^x:/.test(identity)) ctx.db.prepare("UPDATE identities SET label = ? WHERE user_id = ? AND kind = 'x'").run(label, user.id);
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': cookieFor(ctx.sessions.mint(identity), { secure: false }) });
    return res.end(JSON.stringify({ ok: true, userId: user.id }));
  }
  // dev only: drop a notification on a dev user so the drawer can be checked in a browser
  if (u.pathname === '/api/dev/notify' && req.method === 'POST') {
    const { identity, evt } = await readBody(req);
    const user = devUserOrNull(ctx, res, identity); if (!user) return;
    const v = ctx.notify(user.id, evt);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, view: v }));
  }
  // dev only: put a row in the X reply outbox so the admin queue can be checked in a browser
  if (u.pathname === '/api/dev/x-outbox' && req.method === 'POST') {
    const { text, replyTo, status } = await readBody(req);
    ctx.db.prepare('INSERT INTO x_outbox (reply_to, text, status, created_at) VALUES (?, ?, ?, ?)').run(String(replyTo || '2131447018119987484'), String(text || 'dev reply'), String(status || 'queued'), Date.now());
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (u.pathname === '/api/dev/draw' && req.method === 'POST') {
    ctx.cfg.giveaway = true;
    ctx.db.prepare("UPDATE giveaways SET ends_at = 1 WHERE status = 'open'").run();
    const r = await require('../server/giveaway').drawDue(ctx);
    return json(res, 200, r);
  }
  if (u.pathname === '/api/dev/mention' && req.method === 'POST') {
    const m = await readBody(req);
    const r = await require('../server/xpay').processMention(ctx, m);
    const out = ctx.db.prepare('SELECT text FROM x_outbox ORDER BY id DESC LIMIT 1').get();
    return json(res, 200, { result: r, reply: out && out.text });
  }
  if (u.pathname === '/api/dev/execute' && req.method === 'POST') {
    const { from, calls } = await readBody(req);
    for (const c of calls) {
      if (ctx.cfg.pool && c.to.toLowerCase() === ctx.cfg.pool.address.toLowerCase()) {
        const d = decodeFunctionData({ abi: require('../server/chain-client').POOL_ABI, data: c.data });
        const usdcIn = String(d.args[0]).toLowerCase() === ctx.cfg.base.usdc.toLowerCase();
        const out = await ctx.chain.poolQuote(c.to, d.args[0], d.args[1]);
        ctx.chain.swaps.push({ trader: from, tokenIn: d.args[0], amountIn: d.args[1], amountOut: out, txHash: '0x' + crypto.randomBytes(32).toString('hex') });
        if (usdcIn) { ctx.chain.pool.a += d.args[1]; ctx.chain.pool.b -= out; } else { ctx.chain.pool.b += d.args[1]; ctx.chain.pool.a -= out; }
      } else if (c.to.toLowerCase() === ctx.cfg.claim.contract.toLowerCase()) {
        let d; try { d = decodeFunctionData({ abi, data: c.data }); } catch { d = decodeFunctionData({ abi: require('../server/abi/DoviClaimV4.json'), data: c.data }); }
        if (d.functionName === 'createTokenClaim') { const [token, id, hash, amount, expiry] = d.args; ctx.chain.onchainTokenCreate(id, { sender: from, token, amount, expiry, recipientHash: hash }); }
        if (d.functionName === 'claimToken') ctx.chain.onchainTokenClaim(d.args[0]);
        if (d.functionName === 'reclaimToken') ctx.chain.onchainTokenReclaim(d.args[0]);
        if (d.functionName === 'createClaim') { const [id, hash, amount, expiry] = d.args; ctx.chain.onchainCreate(id, { sender: from, amount, fee: feeFor(amount, ctx.cfg.claim), expiry, recipientHash: hash }); }
        if (d.functionName === 'createBatch') { const [ids, hashes, amounts, expiry] = d.args; ids.forEach((id, i) => ctx.chain.onchainCreate(id, { sender: from, amount: amounts[i], fee: feeFor(amounts[i], ctx.cfg.claim), expiry, recipientHash: hashes[i] })); }
        if (d.functionName === 'createClaimLocked') { const [id, hash, amount, expiry, lock] = d.args; ctx.chain.onchainCreate(id, { sender: from, amount, fee: feeFor(amount, ctx.cfg.claim), expiry, recipientHash: hash, lock }); }
        if (d.functionName === 'createBatchLocked') { const [ids, hashes, amounts, expiry, lock] = d.args; ids.forEach((id, i) => ctx.chain.onchainCreate(id, { sender: from, amount: amounts[i], fee: feeFor(amounts[i], ctx.cfg.claim), expiry, recipientHash: hashes[i], lock })); }
        if (d.functionName === 'setAutoPay') ctx.chain.onchainSetAutoPay(from, d.args[0], d.args[1]);
        if (d.functionName === 'claim') ctx.chain.onchainClaim(d.args[0]);
        if (d.functionName === 'reclaim') ctx.chain.onchainReclaim(d.args[0]);
      } else if (c.to.toLowerCase() === require('../server/uniswapv3').ROUTER.toLowerCase()) {
        // A stock trade is the SwapRouter02 call. Nothing settles here, so the fill is invented from
        // the pool reserves and written the same shape a sync reads back: a Transfer log plus a
        // successful receipt. Without this no dev trade is ever booked.
        const { decodeFunctionData: dec, parseAbi } = require('viem');
        const d = dec({ abi: parseAbi(['function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)']), data: c.data });
        const p = d.args[0];
        const usdc = String(ctx.cfg.base.usdc).toLowerCase();
        const buy = String(p.tokenIn).toLowerCase() === usdc;
        const token = buy ? p.tokenOut : p.tokenIn;
        // The output size comes from the live quote, which is priced at the token's own decimals, so a
        // dev fill reads like a real one instead of the fake pool's 18-decimal reserve.
        let out = null;
        try { const q = await require('../server/uniswapv3').quote(ctx.cfg, { token, amountInMicro: p.amountIn, direction: buy ? 'buy' : 'sell' }); out = q && q.ok !== false && q.amountOut ? BigInt(q.amountOut) : null; } catch { out = null; }
        if (out == null) out = await ctx.chain.poolQuote((ctx.cfg.pool && ctx.cfg.pool.address) || '0x3333333333333333333333333333333333333333', buy ? ctx.cfg.base.usdc : p.tokenIn, p.amountIn);
        const h = '0x' + crypto.randomBytes(32).toString('hex');
        ctx.chain.tokenFills.push({ txHash: h, token, from, to: p.recipient, value: String(buy ? out : p.amountIn), blockNumber: 1, direction: buy ? 'buy' : 'sell' });
        ctx.chain.transfers.set(h, { status: 'success', transfers: [buy
          ? { token, from, to: p.recipient, value: out.toString() }
          : { token: ctx.cfg.base.usdc, from: p.recipient, to: from, value: out.toString() }] });
      } else if (c.data.startsWith('0xa9059cbb')) {
        const to = '0x' + c.data.slice(34, 74); const value = BigInt('0x' + c.data.slice(74, 138));
        const h = '0x' + crypto.randomBytes(32).toString('hex');
        ctx.chain.found = { txHash: h };
        ctx.chain.transfers.set(h, { status: 'success', transfers: [{ token: ctx.cfg.base.usdc, from, to, value: value.toString() }] });
      } else if (c.data.startsWith('0x095ea7b3')) { ctx.chain.onchainApprove(from, BigInt('0x' + c.data.slice(74, 138))); }
    }
    return json(res, 200, { hash: '0x' + crypto.randomBytes(32).toString('hex') });
  }
  return handler(req, res);
}).listen(PORT, '127.0.0.1', () => console.log('DOVI dev server on http://localhost:' + PORT));
