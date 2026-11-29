import { api } from './api.js?v=a94284768e';
import { toast, errorText } from './ui.js?v=a94284768e';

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

export function passkeyErrorText(e) {
  const t = errorText(e);
  if (/NotAllowedError|The operation either timed out|not allowed/i.test(t)) return 'The passkey prompt was dismissed or timed out. Try again.';
  if (/invalid state/i.test(t)) return 'That passkey is already saved on this device.';
  return t;
}
