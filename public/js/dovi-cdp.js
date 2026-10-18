// Route CDP SDK network calls through DOVI's same-origin proxy (fixes CORS from
// a custom domain, and the DNS geo-block in regions like Nigeria). Must run
// before the SDK is imported.
(function () {
  if (typeof window === 'undefined' || window.__doviCdpShim) return;
  window.__doviCdpShim = true;
  var API = 'https://api.cdp.coinbase.com', W = 'https://secure-wallet.cdp.coinbase.com';
  function rw(u) { u = String(u); if (u.indexOf(API) === 0) return '/cdpapi' + u.slice(API.length); if (u.indexOf(W) === 0) return '/cdpwallet' + u.slice(W.length); return u; }
  var of = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try { if (typeof input === 'string') return of(rw(input), init); if (input && input.url) return of(new Request(rw(input.url), input), init); } catch (e) {}
    return of(input, init);
  };
  var oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) { var a = [].slice.call(arguments); a[1] = rw(u); return oo.apply(this, a); };
})();

// DOVI CDP embedded-wallet login (walletless, no seed phrase). Loads
// @coinbase/cdp-core on demand, custom-auth login, then resolves the user's
// multi-chain addresses: EVM (Base/Robinhood/Arc) + Solana native, Sui derived
// from the EVM secp256k1 key (backend recovers the pubkey from a signed probe).
let _mod = null, _cfg = null, _init = false, _addrs = null;

// Chain metadata for the UI. Arc uses USDC, Robinhood uses USDG; both 6 decimals.
export const CHAINS = {
  base: { label: 'Base', symbol: 'USDC', kind: 'evm' },
  arc: { label: 'Arc', symbol: 'USDC', kind: 'evm' },
  robinhood: { label: 'Robinhood', symbol: 'USDG', kind: 'evm' },
  solana: { label: 'Solana', symbol: 'USDC', kind: 'solana' },
  sui: { label: 'Sui', symbol: 'USDC', kind: 'sui' },
};

async function cfg() {
  if (_cfg) return _cfg;
  _cfg = await fetch('/api/public/cdp-config').then((r) => r.json()).catch(() => ({ enabled: false }));
  return _cfg;
}
// The DOVI JWT callback CDP calls to authenticate the embedded wallet.
async function getJwt() {
  let id;
  try { id = localStorage.getItem('dovi_id'); if (!id) { id = (crypto.randomUUID && crypto.randomUUID()) || (Date.now() + '-' + Math.random().toString(16).slice(2)); localStorage.setItem('dovi_id', id); } } catch (e) { id = 'anon-' + Date.now(); }
  const j = await fetch('/api/auth/cdp-jwt', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).then((r) => r.json());
  if (!j.jwt) throw new Error(j.error || 'could not mint token');
  return j.jwt;
}
// Which sign-in methods this deployment offers (Google needs a configured id).
export async function authConfig() { const c = await cfg(); return { googleClientId: c.googleClientId || null, emailAuth: c.emailAuth !== false }; }
async function sdk() {
  if (_mod && _init) return _mod;
  const c = await cfg();
  if (!c.enabled) throw new Error('Wallet is not configured yet');
  _mod = _mod || (await import(/* @vite-ignore */ c.sdkUrl));
  if (!_init) {
    const initCfg = {
      projectId: c.projectId,
      customAuth: { getJwt },
      ethereum: { createOnLogin: 'eoa' },   // create the EVM account on login
      solana: { createOnLogin: true },      // create the Solana account too
      disableAnalytics: true,               // CDP analytics fail in geo-blocked regions
    };
    try { if (typeof location !== 'undefined' && location.origin) initCfg.secureIframeBasePath = location.origin + '/cdpwallet'; } catch (e) {}
    await _mod.initialize(initCfg);
    _init = true;
  }
  return _mod;
}
// DOVI email one-time-code login. CDP's built-in email OTP is off under custom
// auth, so DOVI verifies the email itself and sets the session cookie, then the
// CDP wallet is issued for identity email:<address>.
export async function emailStart(email) {
  return postJson('/api/auth/email/start', { email }); // { sent, devCode? }
}
export async function emailVerify(email, code) {
  await postJson('/api/auth/email/verify', { email, code }); // sets the session cookie
  const m = await sdk();
  await m.authenticateWithJWT();  // getJwt now resolves to the email identity
  return resolveAddrs(m, null);
}

// Google sign-in via Google Identity Services. The ID token is verified server
// side, which sets the session cookie, then the CDP wallet is issued for
// identity google:<sub>. Renders Google's button into `container`.
let _gisLoaded = false, _googleOnLogin = null;
function loadGIS() {
  return new Promise((res, rej) => {
    if (window.google && window.google.accounts && window.google.accounts.id) { _gisLoaded = true; return res(); }
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
    s.onload = () => { _gisLoaded = true; res(); };
    s.onerror = () => rej(new Error('could not load Google sign-in'));
    document.head.appendChild(s);
  });
}
export async function initGoogle(container, onLogin) {
  const c = await cfg();
  if (!c.googleClientId || !container) return false;
  _googleOnLogin = onLogin;
  await loadGIS();
  window.google.accounts.id.initialize({ client_id: c.googleClientId, callback: (r) => handleGoogle(r && r.credential), ux_mode: 'popup', auto_select: false });
  container.innerHTML = '';
  window.google.accounts.id.renderButton(container, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'continue_with', width: Math.min(320, container.offsetWidth || 300) });
  return true;
}
async function handleGoogle(credential) {
  try {
    await postJson('/api/auth/google', { credential }); // verifies + sets cookie
    const m = await sdk();
    await m.authenticateWithJWT();
    const addrs = await resolveAddrs(m, null);
    if (_googleOnLogin) _googleOnLogin(addrs, null);
  } catch (e) { if (_googleOnLogin) _googleOnLogin(null, e); }
}
export async function currentAddrs() {
  const m = await sdk();
  return resolveAddrs(m, null);
}
// Real stablecoin balance across all five chains. Uses this session's cached
// addresses; if none, only initializes the wallet when a persisted session
// (email/Google) exists, so anonymous home loads stay light.
export async function balances(addrs) {
  let a = addrs || _addrs;
  if (!a) {
    const me = await fetch('/api/auth/me', { credentials: 'include' }).then((r) => r.json()).catch(() => ({}));
    if (!me || !me.identity) return null; // anonymous, do not spin up CDP
    a = await currentAddrs();
  }
  if (!a || !a.evm) return null;
  return postJson('/api/wallet/balances', { evm: a.evm, solana: a.solana, sui: a.sui });
}
// Custom-auth login: a DOVI JWT (minted by our backend for a per-device id)
// authenticates the CDP embedded wallet. PREVIEW identity = a device uuid.
export async function loginCustom() {
  const m = await sdk();
  try { if (m.isSignedIn && (await m.isSignedIn())) return resolveAddrs(m, null); } catch (e) {}
  await m.authenticateWithJWT();   // no args: CDP calls the getJwt callback
  return resolveAddrs(m, null);
}
export async function signOut() {
  try { const m = await sdk(); if (m.signOut) await m.signOut(); } catch (e) {}
  try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }); } catch (e) {}
  try { if (window.google && window.google.accounts && window.google.accounts.id) window.google.accounts.id.disableAutoSelect(); } catch (e) {}
  _addrs = null;
}

// Mainnet network map for CDP-native sends (Base + Solana).
const NET = { base: 'base', solana: 'solana' };
const EXPLORER = {
  base: (h) => 'https://basescan.org/tx/' + h,
  solana: (h) => 'https://explorer.solana.com/tx/' + h,
};

// Sign a 32-byte hash with the user's CDP EVM key. Same key backs EVM and Sui.
async function signEvm(m, evmAccount, hash) {
  const r = await m.signEvmHash({ evmAccount, hash });
  return (r && (r.signature || r.signatureHex)) || r;
}
async function postJson(path, body) {
  const r = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.json());
  if (r && r.error) throw new Error(r.error);
  return r;
}

// Send a stablecoin transfer. Base + Solana are CDP-native sign+broadcast; Arc +
// Robinhood build server-side, sign the hash here, broadcast server-side; Sui
// builds a PTB server-side, signs the hash here, broadcasts server-side. Amount
// is a decimal string. Returns { hash, explorer, symbol, chain }.
export async function sendUsdc({ chain, to, amount }) {
  const m = await sdk();
  const u = await m.getCurrentUser();
  if (!u) throw new Error('sign in first');
  const meta = CHAINS[chain] || { symbol: 'USDC' };
  const wrap = (hash, explorer) => ({ hash, explorer: explorer || null, symbol: meta.symbol, chain });

  if (chain === 'solana') {
    const from = firstSol(u);
    if (!from) throw new Error('no Solana account');
    const r = await m.sendSolanaUsdc({ solanaAccount: from, to, amount: String(amount), network: NET.solana });
    const h = (r && (r.signature || r.transactionSignature)) || r;
    return wrap(h, EXPLORER.solana(h));
  }
  if (chain === 'base') {
    const from = firstEvm(u);
    if (!from) throw new Error('no EVM account');
    const r = await m.sendEvmEoaUsdc({ evmAccount: from, to, amount: String(amount), network: NET.base });
    const h = (r && (r.transactionHash || r.hash)) || r;
    return wrap(h, EXPLORER.base(h));
  }
  if (chain === 'sui') {
    const from = _addrs && _addrs.sui ? _addrs.sui : (await currentAddrs() || {}).sui;
    if (!from) throw new Error('Sui address unavailable, reopen your wallet');
    const evm = firstEvm(u);
    const b = await postJson('/api/sui/build-transfer', { from, to, amount: String(amount) });
    const signature = await signEvm(m, evm, b.hash);
    const s = await postJson('/api/sui/submit-transfer', { txBytes: b.txBytes, signature, hash: b.hash });
    return wrap(s.hash, s.explorer);
  }
  // arc, robinhood -> generic EVM raw-send (server build -> sign here -> broadcast)
  const evm = firstEvm(u);
  if (!evm) throw new Error('no EVM account');
  const b = await postJson('/api/evm/build-transfer', { chain, from: evm, to, amount: String(amount) });
  const signature = await signEvm(m, evm, b.hash);
  const s = await postJson('/api/evm/submit-transfer', { chain, unsigned: b.unsigned, signature });
  return wrap(s.hash, s.explorer);
}

// Launch a token through Doppler's Airlock on Base. The server builds the calldata
// and predicts the token address and pool id; the CDP wallet signs the approval,
// when the paired asset needs one, and then the launch itself.
export async function launchToken(form) {
  const m = await sdk();
  const u = await m.getCurrentUser();
  if (!u) throw new Error('sign in first');
  const evm = firstEvm(u);
  if (!evm) throw new Error('no EVM account');
  const b = await postJson('/api/launch/build', form);
  if (b && b.error) throw new Error(b.error);
  if (b.approve) {
    await m.sendEvmTransaction({ evmAccount: evm, transaction: { to: b.approve.to, data: b.approve.data, value: 0n }, network: 'base' });
  }
  const r = await m.sendEvmTransaction({ evmAccount: evm, transaction: { to: b.to, data: b.data, value: BigInt(b.value || '0') }, network: 'base' });
  const hash = (r && (r.transactionHash || r.hash)) || r;
  try {
    await postJson('/api/launch/record', { token: b.tokenAddr, symbol: form.symbol, name: form.name, paired: b.paired, fee: b.fee, tickSpacing: b.tickSpacing, founder: form.founder });
  } catch (e) { /* discovery record is best-effort */ }
  return { tokenAddr: b.tokenAddr, hash, explorer: 'https://basescan.org/token/' + b.tokenAddr, mode: b.mode, pairedSymbol: b.pairedSymbol, founderBps: b.founderBps, liquidityBps: b.liquidityBps };
}
// Trade (buy/sell) any Doppler launched token through the Universal Router on Base.
export async function tradeToken({ token, side, amount, slippageBps }) {
  const m = await sdk();
  const u = await m.getCurrentUser();
  if (!u) throw new Error('sign in first');
  const evm = firstEvm(u);
  const b = await postJson('/api/trade/build', { token, side, amount, to: evm, slippageBps });
  if (b && b.error) throw new Error(b.error);
  // A buy wraps the caller's own ETH inside the router, so it needs no approval and
  // is a single signature. A sell is pulled through Permit2, which is two approvals,
  // each sized to this trade rather than unlimited.
  for (const ap of (b.approvals || [])) {
    await m.sendEvmTransaction({ evmAccount: evm, transaction: { to: ap.to, data: ap.data, value: 0n }, network: 'base' });
  }
  const r = await m.sendEvmTransaction({ evmAccount: evm, transaction: { to: b.swap.to, data: b.swap.data, value: BigInt(b.swap.value || '0') }, network: 'base' });
  const hash = (r && (r.transactionHash || r.hash)) || r;
  return { hash, explorer: 'https://basescan.org/tx/' + hash, side: b.side,
    expectedOut: b.expectedOut, minOut: b.minOut, deliversWrapped: b.deliversWrapped };
}
export async function launchedTokens() {
  return fetch('/api/launch/tokens').then((r) => r.json()).then((d) => (d && d.tokens) || []).catch(() => []);
}
// Preview the launch (build only, no signing) so the UI can show the d0e address.
export async function previewLaunch(form) {
  return postJson('/api/launch/build', form);
}
export async function launchConfig() {
  return fetch('/api/launch/config').then((r) => r.json()).catch(() => null);
}

async function resolveAddrs(m, user) {
  user = user || (await m.getCurrentUser().catch(() => null));
  if (!user) return null;
  const evm = firstEvm(user);
  let sol = firstSol(user);
  if (!sol && m.createSolanaAccount) {
    try { await m.createSolanaAccount(); sol = firstSol(await m.getCurrentUser()); } catch (e) {}
  }
  let sui = null;
  try {
    if (evm && m.signEvmHash) {
      const probe = '0x' + '22'.repeat(32); // Sui addr derives from the EVM secp256k1 key
      const r = await m.signEvmHash({ evmAccount: evm, hash: probe });
      const signature = (r && (r.signature || r.signatureHex)) || r;
      sui = await fetch('/api/sui/from-evm-sig', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ hash: probe, signature }),
      }).then((rr) => rr.json()).then((x) => x.sui || null);
    }
  } catch (e) { /* Sui is optional at this step */ }
  _addrs = { evm, solana: sol, sui };
  return _addrs;
}
function firstEvm(u) { return (u && (u.evmAccounts && u.evmAccounts[0])) || (u && u.evmAccountObjects && u.evmAccountObjects[0] && u.evmAccountObjects[0].address) || null; }
function firstSol(u) { return (u && (u.solanaAccounts && u.solanaAccounts[0])) || (u && u.solanaAccountObjects && u.solanaAccountObjects[0] && u.solanaAccountObjects[0].address) || null; }

// Coinbase Onramp: buy USDC with card or bank, delivered to the user's address.
export async function onrampProviders() {
  return fetch('/api/onramp/providers').then((r) => r.json()).then((d) => (d && d.providers) || []).catch(() => []);
}
export async function onrampUrl({ provider, chain, address }) {
  const r = await postJson('/api/onramp/url', { provider, chain, address });
  return r.url;
}
