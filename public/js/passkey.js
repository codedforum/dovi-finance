import { api } from './api.js?v=dbf246e27a';
import { sheet, toast, busy, errorText } from './ui.js?v=dbf246e27a';

function toBuf(value) {
  const s = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function toB64u(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function passkeySupported() {
  return typeof window !== 'undefined' && !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && navigator.credentials.get);
}

export async function addPasskey() {
  if (!passkeySupported()) {
    toast({ title: 'This browser has no passkeys', body: 'Use Chrome, Safari or Edge on a phone or a laptop with a screen lock.', tone: 'warn', icon: '!' });
    return null;
  }
  const begin = await api('/api/auth/passkey/begin', { method: 'POST', body: {} });
  const o = begin.options;
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: toBuf(o.challenge),
      rp: o.rp,
      user: { id: toBuf(o.user.id), name: o.user.name, displayName: o.user.displayName },
      pubKeyCredParams: o.pubKeyCredParams,
      timeout: o.timeout,
      attestation: o.attestation,
      authenticatorSelection: o.authenticatorSelection,
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ type: c.type, id: toBuf(c.id), transports: c.transports }))
    }
  });
  if (!cred) return null;
  const r = await api('/api/auth/passkey/finish', {
    method: 'POST',
    body: {
      id: begin.id,
      clientDataJSON: toB64u(cred.response.clientDataJSON),
      attestationObject: toB64u(cred.response.attestationObject),
      transports: cred.response.getTransports ? cred.response.getTransports() : [],
      label: ''
    }
  });
  toast({ title: 'Passkey saved', body: 'Next time, sign in with your face or fingerprint.', ms: 4000 });
  return r;
}

export async function passkeyCount() {
  try { const r = await api('/api/auth/passkey/list'); return (r.passkeys || []).length; } catch { return 0; }
}

export async function signInWithPasskey() {
  if (!passkeySupported()) throw new Error('This browser has no passkeys.');
  const begin = await api('/api/auth/passkey/login/begin', { method: 'POST', body: {} });
  const o = begin.options;
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: toBuf(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: o.userVerification,
      allowCredentials: (o.allowCredentials || []).map((c) => ({ type: c.type, id: toBuf(c.id) }))
    }
  });
  if (!cred) throw new Error('No passkey was chosen.');
  return api('/api/auth/passkey/login/finish', {
    method: 'POST',
    body: {
      id: begin.id,
      credentialId: toB64u(cred.rawId),
      clientDataJSON: toB64u(cred.response.clientDataJSON),
      authenticatorData: toB64u(cred.response.authenticatorData),
      signature: toB64u(cred.response.signature),
      userHandle: cred.response.userHandle ? toB64u(cred.response.userHandle) : null
    }
  });
}

/* After the first sign in on a device that can do it, offer to turn the passkey on. Asking here is
   the difference between the feature existing in Account and the person ever finding it. */
export async function offerPasskey() {
  try {
    if (!passkeySupported()) return false;
    if (await passkeyCount()) return false;
    let seen = null;
    try { seen = sessionStorage.getItem('dovi.pk.offered'); } catch { /* storage blocked */ }
    if (seen) return false;
    try { sessionStorage.setItem('dovi.pk.offered', '1'); } catch { /* storage blocked */ }
    return await new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      const s = sheet('<h2>Use your face or fingerprint next time</h2><p class="hint">This device can unlock DOVI with Face ID, Touch ID or your fingerprint, so you do not have to wait for an email code. It stays on this device.</p><button class="btn block mint" id="pkgo" type="button">Turn it on</button><button class="btn block ghost" id="pkno" type="button" style="margin-top:8px">Not now</button>', { label: 'Face ID or fingerprint', onClose: () => done(false) });
      s.el.querySelector('#pkno').addEventListener('click', () => { s.close(); done(false); });
      s.el.querySelector('#pkgo').addEventListener('click', async (e) => {
        try { const r = await busy(e.currentTarget, () => addPasskey()); s.close(); done(!!r); }
        catch (er) { toast({ title: 'Could not turn it on', body: passkeyErrorText(er), tone: 'bad', icon: '!' }); }
      });
    });
  } catch { return false; }
}

export function passkeyErrorText(e) {
  const t = errorText(e);
  if (/NotAllowedError|The operation either timed out|not allowed/i.test(t)) return 'The passkey prompt was dismissed or timed out. Try again.';
  if (/invalid state/i.test(t)) return 'That passkey is already saved on this device.';
  return t;
}
