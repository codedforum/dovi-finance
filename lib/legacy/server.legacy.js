'use strict';

require('dotenv').config();

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const port = Number(process.env.PORT || 3225);
const host = process.env.HOST || '127.0.0.1';
const publicDir = path.join(__dirname, 'public');

const types = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8'
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname.indexOf('/cdpapi') === 0 || url.pathname.indexOf('/cdpwallet') === 0) {
    return require('./lib/cdp-proxy').cdpProxy(req, res, url);
  }

  if (url.pathname === '/.well-known/jwks.json') {
    return send(res, 200, require('./lib/cdp-auth').jwks(), { 'Cache-Control': 'public, max-age=300' });
  }

  if (url.pathname === '/api/auth/cdp-jwt') {
    // Mint the CDP custom-auth JWT. A verified session cookie (Google or email)
    // is the identity when present; otherwise the client-supplied preview id.
    try {
      let body=''; if (req.method==='POST') { await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);}); }
      const ms = /(?:^|;\s*)dovi_sess=([^;]+)/.exec(req.headers.cookie||'');
      let identity = ms ? require('./lib/cdp-auth').verifySession(decodeURIComponent(ms[1])) : null;
      if (!identity) identity = (body && JSON.parse(body).id) || url.searchParams.get('id');
      if (!identity) return send(res, 400, { error: 'id required' });
      return send(res, 200, { jwt: require('./lib/cdp-auth').mintFor(String(identity)) });
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/evm/build-transfer' && req.method === 'POST') {
    // Build+hash an EIP-1559 USDC/USDG transfer for a chain CDP does not send
    // natively (Arc, Robinhood). The client signs the returned hash, then calls
    // /api/evm/submit-transfer.
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { chain, from, to, amount } = JSON.parse(body||'{}');
      const r = await require('./lib/evm-send').buildTransfer({ chain, from, to, amount });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/evm/submit-transfer' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { chain, unsigned, signature } = JSON.parse(body||'{}');
      const r = await require('./lib/evm-send').submitTransfer({ chain, unsigned, signature });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/sui/build-transfer' && req.method === 'POST') {
    // Build a Sui USDC transfer PTB and return the 32-byte hash for the client
    // to sign with its CDP EVM key (signHash, no export).
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { from, to, amount } = JSON.parse(body||'{}');
      const r = await require('./lib/sui-send').buildTransfer({ from, to, amount });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/sui/submit-transfer' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { txBytes, signature, hash } = JSON.parse(body||'{}');
      const r = await require('./lib/sui-send').submitTransfer({ txBytes, signature, hash });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/auth/google' && req.method === 'POST') {
    // Verify a Google ID token, then set the DOVI session (identity google:<sub>).
    try {
      const clientId = process.env.GOOGLE_CLIENT_ID;
      if (!clientId) return send(res, 400, { error: 'Google sign-in is not configured' });
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { credential } = JSON.parse(body||'{}');
      const g = await require('./lib/google-auth').verifyGoogleIdToken(credential, clientId);
      const sess = require('./lib/cdp-auth').mintSession('google:' + g.sub);
      return send(res, 200, { ok: true, email: g.email, name: g.name }, { 'Set-Cookie': 'dovi_sess=' + sess + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000' });
    } catch (e) { return send(res, 401, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/auth/email/start' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { email } = JSON.parse(body||'{}');
      const r = await require('./lib/email-otp').start(email);
      return send(res, 200, { ok: true, sent: r.sent, devCode: r.devCode });
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/auth/email/verify' && req.method === 'POST') {
    // Verify the code, then set the DOVI session (identity email:<address>).
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { email, code } = JSON.parse(body||'{}');
      const v = require('./lib/email-otp').verify(email, code);
      const sess = require('./lib/cdp-auth').mintSession(v.identity);
      return send(res, 200, { ok: true, email: v.email }, { 'Set-Cookie': 'dovi_sess=' + sess + '; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000' });
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/auth/me') {
    const ms = /(?:^|;\s*)dovi_sess=([^;]+)/.exec(req.headers.cookie||'');
    const identity = ms ? require('./lib/cdp-auth').verifySession(decodeURIComponent(ms[1])) : null;
    return send(res, 200, { identity });
  }

  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'dovi_sess=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' });
  }

  if (url.pathname === '/api/wallet/balances' && req.method === 'POST') {
    // Real stablecoin balance per chain (client passes its addresses; balances
    // are public on-chain data).
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { evm, solana, sui } = JSON.parse(body||'{}');
      return send(res, 200, await require('./lib/balances').getBalances({ evm, solana, sui }));
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/onramp/url' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { chain, address, provider } = JSON.parse(body||'{}');
      return send(res, 200, await require('./lib/onramp').onrampUrl({ chain, address, provider }));
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/onramp/providers') {
    try { return send(res, 200, { providers: require('./lib/onramp').providers() }); } catch (e) { return send(res, 200, { providers: [] }); }
  }

  if (url.pathname === '/api/launch/config') {
    const c = require('./lib/launch-config');
    // DOVI launches through Doppler's Airlock and trades through the Doppler
    // compatible Universal Router, so the client is told those, not a DOVI factory.
    return send(res, 200, { chainId: c.chainId, paired: c.paired, airlock: c.airlock,
      universalRouter: c.universalRouter, permit2: c.permit2, protocol: 'doppler' });
  }

  if (url.pathname === '/api/launch/build' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',cc=>body+=cc);req.on('end',rs);});
      return send(res, 200, await require('./lib/launch-build').buildLaunch(JSON.parse(body||'{}')));
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/launch/tokens') {
    try { const f = path.join(__dirname,'data','launches.json'); const arr = fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):[]; return send(res,200,{tokens:arr.slice().reverse()}); } catch(e){ return send(res,200,{tokens:[]}); }
  }

  if (url.pathname === '/api/launch/record' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const r = JSON.parse(body||'{}'); if (!r.token) return send(res,400,{error:'token required'});
      const dir = path.join(__dirname,'data'); if (!fs.existsSync(dir)) fs.mkdirSync(dir,{recursive:true});
      const f = path.join(dir,'launches.json'); const arr = fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8')):[];
      if (!arr.find(x=>x.token && x.token.toLowerCase()===String(r.token).toLowerCase())) {
        arr.push({token:r.token,symbol:r.symbol,name:r.name,paired:r.paired,fee:r.fee,tickSpacing:r.tickSpacing,founder:r.founder});
        fs.writeFileSync(f, JSON.stringify(arr));
      }
      return send(res,200,{ok:true});
    } catch(e){ return send(res,400,{error:String(e.message||e)}); }
  }

  if (url.pathname === '/api/trade/build' && req.method === 'POST') {
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const r = JSON.parse(body||'{}');
      // The pool is discovered on chain from the token address, so any Doppler
      // launched token trades here, not only the ones DOVI itself recorded.
      // 🚨 buildTrade is async: the previous version passed the Promise straight to
      // send(), which serialised as {} and the client saw an empty build.
      return send(res,200, await require('./lib/trade-build').buildTrade(
        { token: r.token, side: r.side, amount: r.amount, to: r.to, slippageBps: r.slippageBps }));
    } catch(e){ return send(res,400,{error:String(e.message||e)}); }
  }

  if (url.pathname === '/healthz') {
    return send(res, 200, { ok: true, service: 'dovi', version: '0.1.0' });
  }

  if (url.pathname === '/api/status') {
    return send(res, 200, {
      environment: process.env.DOVI_ENV || 'preview',
      wallet: 'coinbase-cdp',
      walletless: true,
      chains: ['base', 'robinhood', 'arc', 'solana', 'sui'],
      signing: { evm: 'cdp-native', solana: 'cdp-native', sui: 'cdp-signHash-secp256k1-no-export' },
      raise: ['escrow', 'launchpad-uniswap-v4-hooks'],
      transfers: 'live-mainnet'
    });
  }

  if (url.pathname === '/api/public/cdp-config') {
    // Public config for the client CDP SDK. projectId is a public identifier.
    return send(res, 200, { enabled: Boolean(process.env.CDP_PROJECT_ID), projectId: process.env.DOVI_CDP_PROJECT_ID || process.env.CDP_PROJECT_ID || null, sdkUrl: 'https://esm.sh/@coinbase/cdp-core', chains: ['base','robinhood','arc','solana','sui'], googleClientId: process.env.GOOGLE_CLIENT_ID || null, emailAuth: true });
  }

  if (url.pathname === '/api/sui/from-evm-sig' && req.method === 'POST') {
    // Client signs a probe with its CDP wallet; we recover the pubkey -> Sui addr.
    try {
      let body=''; await new Promise((rs)=>{req.on('data',c=>body+=c);req.on('end',rs);});
      const { hash, signature } = JSON.parse(body||'{}');
      if (!hash || !signature) return send(res, 400, { error: 'hash and signature required' });
      const { suiAddressFromEvmSig, suiAddressFromEvmMessageSig } = require('./lib/cdp-sui');
      const message = JSON.parse(body||'{}').message;
      const sui = message ? await suiAddressFromEvmMessageSig(message, signature) : await suiAddressFromEvmSig(hash, signature);
      return send(res, 200, { sui });
    } catch (e) { return send(res, 400, { error: String(e.message||e) }); }
  }

  if (url.pathname === '/api/wallet/addresses') {
    // One CDP walletless identity -> every chain's address, no key export. The
    // EVM secp256k1 key serves Base/Robinhood/Arc AND Sui (via signHash); the
    // ed25519 key serves Solana. Fixed 'preview' account for the demo; per-user
    // accounts arrive with login.
    try {
      const { getWallet } = require('./lib/dovi-wallet');
      const w = await getWallet('preview');
      return send(res, 200, { walletless: 'coinbase-cdp', evm: w.evmAddress, evmChains: w.chains.evm, solana: w.solanaAddress, sui: w.suiAddress });
    } catch (e) { return send(res, 500, { error: String(e.message || e) }); }
  }

  if (url.pathname === '/api/wallet/config') {
    return send(res, 200, {
      provider: 'enoki-zklogin',
      network: process.env.SUI_NETWORK || 'mainnet',
      googleEnabled: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.ENOKI_PUBLIC_API_KEY),
      appleEnabled: Boolean(process.env.APPLE_CLIENT_ID && process.env.ENOKI_PUBLIC_API_KEY),
      sponsorshipEnabled: Boolean(process.env.ENOKI_PRIVATE_API_KEY),
      mode: process.env.ENOKI_PUBLIC_API_KEY ? 'configured' : 'credential-gated'
    });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' });
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/app' || pathname === '/app/') pathname = '/app.html';
  const requested = path.resolve(publicDir, `.${pathname}`);
  const safePath = requested.startsWith(`${publicDir}${path.sep}`) ? requested : null;
  const filePath = safePath && fs.existsSync(safePath) && fs.statSync(safePath).isFile()
    ? safePath
    : path.join(publicDir, 'index.html');

  fs.readFile(filePath, (error, data) => {
    if (error) return send(res, 500, { error: 'Unable to load DOVI' });
    const ext = path.extname(filePath);
    const immutable = /\.[a-f0-9]{8}\./.test(path.basename(filePath));
    res.writeHead(200, {
      'Content-Type': types[ext] || 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    res.end(data);
  });
});

server.listen(port, host, () => {
  console.log(`DOVI listening on http://${host}:${port}`);
});

function shutdown(signal) {
  console.log(`${signal} received; closing DOVI`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
