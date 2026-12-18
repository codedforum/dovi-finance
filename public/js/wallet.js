import { api } from './api.js?v=8be0a82316';

let sdk = null; let cfg = null; let ready = null; let mock = false;

async function config() { if (!cfg) cfg = await api('/api/public/cdp-config'); return cfg; }

async function getJwt() {
  const j = await api('/api/auth/cdp-jwt', { method: 'POST', body: {} });
  if (!j.jwt) throw new Error('Could not start your wallet. Please sign in again.');
  return j.jwt;
}

async function init() {
  if (ready) return ready;
  ready = (async () => {
    const c = await config();
    if (c.mock) { mock = true; return; }
    if (!c.enabled) throw new Error('The wallet is not switched on yet.');
    await import('./cdp-shim.js?v=8be0a82316');
    sdk = await import(/* @vite-ignore */ c.sdkUrl);
    await sdk.initialize({
      projectId: c.projectId,
      customAuth: { getJwt },
      ethereum: { createOnLogin: 'smart' },
      disableAnalytics: true,
      secureIframeBasePath: location.origin + '/cdpwallet',
    });
  })();
  try { await ready; } catch (e) { ready = null; throw e; }
  return ready;
}

const BOUND = 'dovi.wallet.user';

export async function start() {
  await init();
  if (mock) return;
  let uid = null;
  try { const me = await api('/api/me'); uid = me && me.user ? String(me.user.id) : null; } catch { /* the caller handles a missing session */ }
  let signed = false;
  try { signed = !!(sdk.isSignedIn && (await sdk.isSignedIn())); } catch { /* continue */ }
  let bound = null;
  try { bound = localStorage.getItem(BOUND); } catch { /* storage blocked */ }
  if (signed && uid && bound === uid) return;
  if (signed) { try { await sdk.signOut(); } catch { /* start over below */ } }
  await sdk.authenticateWithJWT();
  try { if (uid) localStorage.setItem(BOUND, uid); } catch { /* storage blocked */ }
}

async function account() {
  await init();
  if (mock) { const me = await api('/api/me'); return { mock: true, address: me.user.address || mockAddress(me.user.id) }; }
  let u = null;
  try { u = await sdk.getCurrentUser(); } catch { /* retried below */ }
  // A cold SDK load or a dropped handshake leaves no signed-in user, and the trade sheet then has
  // nothing to sign with. One silent re-authentication is cheap and saves the person the round trip.
  if (!u) {
    try { await start(); u = await sdk.getCurrentUser(); } catch { /* the message below covers it */ }
  }
  if (!u) throw new Error('Your wallet is not connected yet. Wait a moment and try again, or reload the app if it stays like this.');
  const smart = (u.evmSmartAccounts || [])[0];
  const eoa = (u.evmAccounts || [])[0];
  if (smart) return { smart, eoa, address: typeof smart === 'string' ? smart : smart.address };
  if (eoa) return { eoa, address: typeof eoa === 'string' ? eoa : eoa.address };
  throw new Error('Your wallet is still being created. Please try again in a moment.');
}

function mockAddress(id) { return '0x' + String(id).padStart(40, '0'); }

export async function address() { return (await account()).address; }

export async function sendCalls(calls) {
  const a = await account();
  const pc = await api('/api/public/cdp-config');
  const network = pc.network || 'base'; const chainId = pc.chainId || 8453;
  if (a.mock) {
    const r = await api('/api/dev/execute', { method: 'POST', body: { from: a.address, calls: calls.map((c) => ({ to: c.to, data: c.data })) } });
    return { hash: r.hash };
  }
  if (a.smart) {
    const r = await sdk.sendUserOperation({ evmSmartAccount: a.smart, network, calls: calls.map((c) => ({ to: c.to, value: 0n, data: c.data })), useCdpPaymaster: true });
    const hash = r.userOperationHash || null;
    // Accepted is not executed: a user operation can be taken by the bundler and then never land,
    // or revert, and the sheet would go on to claim a trade that never happened. Wait for the
    // outcome and raise the wallet's own reason when it fails.
    return { hash: hash ? await waitUserOperation(a.smart, hash, network) : null };
  }
  let last = null;
  for (const c of calls) {
    const r = await sdk.sendEvmTransaction({ evmAccount: a.eoa, network, transaction: { to: c.to, value: 0n, data: c.data, chainId, type: 'eip1559' } });
    last = r && (r.transactionHash || r.hash);
  }
  return { hash: last };
}

/* A Coinbase smart wallet validates EIP-712 through ERC-1271, so a signature is not just the
   owner's: the message is wrapped in a replay-safe hash (chain id plus the account) and the
   signature is wrapped with the owner index. The server builds the replay-safe typed data because
   it has the EIP-712 hasher; the signing and the wrapper happen here, with the owner key.
   Mirrors @coinbase/cdp-sdk signAndWrapTypedDataForSmartAccount, which is not exported to browsers. */
function wrapSmartSignature(sig, ownerIndex) {
  const hex = String(sig || '').replace(/^0x/, '');
  if (hex.length < 130) throw new Error('The wallet returned an unreadable signature.');
  const data = hex.slice(0, 130); // r (32) + s (32) + v (1)
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const padded = data.padEnd(Math.ceil(data.length / 64) * 64, '0');
  // abi.encode of one tuple: the tuple is dynamic (it holds bytes), so it sits behind an offset.
  return '0x' + word(0x20) + word(ownerIndex) + word(0x40) + word(data.length / 2) + padded;
}

export async function signTypedData(typedData) {
  const a = await account();
  if (a.mock) throw new Error('The demo wallet cannot sign this.');
  if (!a.smart) throw new Error('Your wallet cannot sign this yet.');
  // The smart account is validated by its owner, which is the EOA made with it. The smart
  // account is an address string here, so the owner comes from the account's own EOA, at the
  // index the CDP SDK uses by default.
  const owner = typeof a.eoa === 'string' ? a.eoa : (a.eoa && a.eoa.address);
  if (!owner) throw new Error('Your wallet has no owner to sign with.');
  const prep = await api('/api/wallet/typed-data', { method: 'POST', body: { typedData } });
  // The browser build exports the action, not the client method: signEvmTypedData.
  const r = await sdk.signEvmTypedData({ evmAccount: String(owner), typedData: prep.replaySafe });
  const signature = r && (r.signature || r);
  return wrapSmartSignature(signature, 0);
}

/* A binding proof for an action the server must not trust from an unproven address: the wallet
   signs the server-built message, so a stolen address string is not enough. A smart account is
   validated through ERC-1271 over the replay-safe wrapper, an EOA signs the message itself. */
export async function signBinding(typedData) {
  const a = await account();
  if (a.mock) return null;
  if (a.smart) {
    const owner = typeof a.eoa === 'string' ? a.eoa : (a.eoa && a.eoa.address);
    if (!owner) throw new Error('Your wallet has no owner to sign with.');
    const prep = await api('/api/wallet/typed-data', { method: 'POST', body: { typedData } });
    const r = await sdk.signEvmTypedData({ evmAccount: String(owner), typedData: prep.replaySafe });
    return { mode: 'smart', signature: wrapSmartSignature(r && (r.signature || r), 0) };
  }
  const eoa = typeof a.eoa === 'string' ? a.eoa : (a.eoa && a.eoa.address);
  if (!eoa) throw new Error('Your wallet cannot sign this yet.');
  const r = await sdk.signEvmTypedData({ evmAccount: String(eoa), typedData });
  return { mode: 'eoa', signature: r && (r.signature || r) };
}

async function waitUserOperation(smart, userOperationHash, network) {
  // A poll that hangs must not hang the trade: each ask gives up after eight seconds.
  const ask = () => Promise.race([
    sdk.getUserOperation({ evmSmartAccount: smart, userOperationHash, network }),
    new Promise((r) => setTimeout(() => r(null), 8000)),
  ]).catch(() => null);
  for (let i = 0; i < 24; i++) {
    const op = await ask();
    if (op) {
      const st = String(op.status || '').toLowerCase();
      /* Say as much as the wallet tells us. A rejected user operation (a paymaster refusal, a bad
         nonce) carries no revert reason, only a status, so the old message was all a person ever saw.
         Include every reason field CDP can fill in, plus the receipt hashes, so a failure can be
         looked up instead of guessed at. */
      const receipts = op.receipts || [];
      const hash = op.transactionHash || '';
      const why = receipts.map((r) => r && (r.revertReason || r.reason)).filter(Boolean).join(' ');
      const raw = why || op.failureReason || op.reason || receipts.map((r) => r && r.transactionHash).filter(Boolean).join(' ');
      /* Some failures report the transaction hash as the reason, which then printed twice. */
      const detail = raw && raw !== hash ? raw : '';
      if (/fail|revert|reject/.test(st) || why) throw new Error((detail ? 'The wallet could not finish that on Base: ' + detail : 'The wallet operation failed on Base. Nothing moved, so it is safe to try again.') + (hash ? ' (' + hash + ')' : ''));
      if (op.transactionHash || st === 'complete') return op.transactionHash || userOperationHash;
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return userOperationHash;
}

export async function signOut() {
  try { await init(); if (!mock && sdk.signOut) await sdk.signOut(); } catch { /* ignore */ }
  try { localStorage.removeItem(BOUND); } catch { /* storage blocked */ }
  try { Object.keys(sessionStorage).filter((k) => k.startsWith('dovi.')).forEach((k) => sessionStorage.removeItem(k)); } catch { /* storage blocked */ }
  try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch { /* ignore */ }
}

let gis = null;
export async function googleButton(container, onDone) {
  const c = await config();
  if (!c.googleClientId || !container) return false;
  if (!gis) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = res; s.onerror = () => rej(new Error('Could not load Google sign in')); document.head.appendChild(s); });
  gis = true;
  window.google.accounts.id.initialize({ client_id: c.googleClientId, ux_mode: 'popup', callback: async (r) => { try { const inv = (function () { try { return sessionStorage.getItem('dovi.invite') || localStorage.getItem('dovi.invite') || undefined; } catch { return undefined; } })(); await api('/api/auth/google', { method: 'POST', body: { credential: r.credential, invite: inv } }); try { sessionStorage.removeItem('dovi.invite'); localStorage.removeItem('dovi.invite'); } catch { /* storage blocked */ } await start(); onDone(null); } catch (e) { onDone(e); } } });
  container.innerHTML = '';
  window.google.accounts.id.renderButton(container, { theme: 'outline', size: 'large', shape: 'pill', text: 'continue_with', width: Math.min(320, container.offsetWidth || 300) });
  return true;
}

export async function authOptions() { const c = await config(); return { google: !!c.googleClientId, x: !!c.xAuth, mock: !!c.mock, inviteOnly: !!c.inviteOnly }; }
