import { sheet } from './ui.js?v=8be0a82316';
import { esc } from './format.js?v=8be0a82316';

function passkeySupported() {
  return typeof window !== 'undefined' && !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.get);
}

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

function cancel() {
  const e = new Error('Confirm it is you before money moves.');
  e.code = 'pin_cancelled';
  return e;
}

async function call(path, body) {
  let r;
  try {
    r = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'include', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    const e = new Error('You seem to be offline. Check your connection and try again.');
    e.code = 'offline';
    throw e;
  }
  let j = null;
  try { j = await r.json(); } catch { /* not json */ }
  if (!r.ok) {
    const e = new Error((j && j.message) || 'Something went wrong. Please try again.');
    e.code = j && j.error;
    e.status = r.status;
    throw e;
  }
  return j;
}

function dots(n) {
  return '<div class="pinboxes" aria-hidden="true">' + [0, 1, 2, 3].map((i) => '<i class="pindot' + (i < n ? ' on' : '') + '"></i>').join('') + '</div>';
}

function padHtml() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
  return '<div class="pinpad" role="group" aria-label="PIN keys">' + keys.map((k) => {
    if (!k) return '<span class="pinsp"></span>';
    if (k === 'del') return '<button class="pinkey" type="button" data-k="del" aria-label="Delete">⌫</button>';
    return '<button class="pinkey" type="button" data-k="' + k + '">' + k + '</button>';
  }).join('') + '</div>';
}

function collect({ title, hint }) {
  return new Promise((resolve) => {
    let settled = false;
    let digits = '';
    const settle = (v) => { if (settled) return; settled = true; document.removeEventListener('keydown', onKey); resolve(v); };
    const s = sheet('<h2>' + esc(title) + '</h2><p class="hint">' + esc(hint) + '</p>' + dots(0) + padHtml() + '<p class="err" id="pinerr" role="alert" hidden></p>', { label: title, onClose: () => settle(null) });
    const paint = () => { const box = s.el.querySelector('.pinboxes'); if (box) box.outerHTML = dots(digits.length); };
    const push = (ch) => {
      if (digits.length >= 4) return;
      digits += ch;
      paint();
      if (digits.length === 4) { const v = digits; settle(v); s.close(); }
    };
    const back = () => { digits = digits.slice(0, -1); paint(); };
    s.el.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-k]');
      if (!b) return;
      if (b.dataset.k === 'del') back();
      else push(b.dataset.k);
    });
    function onKey(e) {
      if (e.key >= '0' && e.key <= '9') { e.preventDefault(); push(e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); back(); }
    }
    document.addEventListener('keydown', onKey);
  });
}

async function gatherNewPin(startHint) {
  let hint = startHint || 'Four digits. You will enter it before money leaves.';
  for (;;) {
    const a = await collect({ title: 'Choose a transaction PIN', hint });
    if (!a) return null;
    const b = await collect({ title: 'Enter it again', hint: 'Same four digits, so a mistype does not stick.' });
    if (!b) return null;
    if (a === b) return a;
    hint = 'Those did not match. Choose the PIN again.';
  }
}

async function saveNew(current) {
  let hint = 'Four digits. You will enter it before money leaves.';
  for (;;) {
    const pin = await gatherNewPin(hint);
    if (!pin) return null;
    try { return await call('/api/account/pin', current ? { pin, current } : { pin }); }
    catch (e) { if (e.code !== 'pin_weak') throw e; hint = e.message || 'Pick a PIN that is harder to guess.'; }
  }
}

async function bioStep() {
  if (!passkeySupported()) {
    const e = new Error('This browser cannot use Face ID or a fingerprint.');
    e.code = 'no_passkey';
    throw e;
  }
  const begin = await call('/api/account/stepup/begin', {});
  const o = begin.options;
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: toBuf(o.challenge),
      rpId: o.rpId,
      timeout: o.timeout,
      userVerification: o.userVerification,
      allowCredentials: (o.allowCredentials || []).map((c) => ({ type: c.type, id: toBuf(c.id) })),
    },
  });
  if (!cred) {
    const e = new Error('No Face ID or fingerprint was used.');
    e.code = 'pin_cancelled';
    throw e;
  }
  const done = await call('/api/account/stepup/finish', {
    id: begin.id,
    credentialId: toB64u(cred.rawId),
    clientDataJSON: toB64u(cred.response.clientDataJSON),
    authenticatorData: toB64u(cred.response.authenticatorData),
    signature: toB64u(cred.response.signature),
  });
  return done.stepUp;
}

function unlock(st) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let digits = '';
    const finish = (v, err) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      if (err) reject(err); else resolve(v);
    };
    const showBio = !!(st && st.biometric && passkeySupported());
    const s = sheet('<h2>Enter your transaction PIN</h2><p class="hint">Money asks for this PIN before it leaves.</p>' + dots(0) + (showBio ? '<button class="btn block ghost" id="biouse" type="button" style="margin:12px 0 4px">Use Face ID or fingerprint</button>' : '') + padHtml() + '<p class="err" id="pinerr" role="alert" hidden></p>', { label: 'Transaction PIN', onClose: () => finish(null, cancel()) });
    const errEl = () => s.el.querySelector('#pinerr');
    const showErr = (t) => { const el = errEl(); if (!el) return; el.hidden = false; el.textContent = t; };
    const paint = () => { const box = s.el.querySelector('.pinboxes'); if (box) box.outerHTML = dots(digits.length); };
    const submit = async () => {
      const pin = digits;
      s.lock(true);
      try {
        const res = await call('/api/account/pin/check', { pin });
        finish(res.stepUp);
        s.close();
      } catch (e) {
        digits = '';
        paint();
        showErr(e.message || 'That PIN is not right.');
        if (e.code === 'pin_locked') { finish(null, e); s.close(); }
      } finally { s.lock(false); }
    };
    const push = (ch) => {
      if (digits.length >= 4) return;
      const el = errEl(); if (el) el.hidden = true;
      digits += ch;
      paint();
      if (digits.length === 4) submit();
    };
    const back = () => { digits = digits.slice(0, -1); paint(); };
    s.el.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-k]');
      if (!b || s.el.closest('.sheet-back').classList.contains('locked')) return;
      if (b.dataset.k === 'del') back();
      else push(b.dataset.k);
    });
    const bio = s.el.querySelector('#biouse');
    if (bio) bio.addEventListener('click', async () => {
      s.lock(true);
      try {
        const stepUp = await bioStep();
        finish(stepUp);
        s.close();
      } catch (e) {
        showErr(e.message || 'Try the PIN instead.');
        if (e.code === 'pin_locked') { finish(null, e); s.close(); }
      } finally { s.lock(false); }
    });
    function onKey(e) {
      if (s.el.closest('.sheet-back') && s.el.closest('.sheet-back').classList.contains('locked')) return;
      if (e.key >= '0' && e.key <= '9') { e.preventDefault(); push(e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); back(); }
    }
    document.addEventListener('keydown', onKey);
  });
}

export async function ensureSpend() {
  const st = await call('/api/account/lock');
  if (st.locked) {
    const e = new Error('Too many tries. Wait a bit, then try again.');
    e.code = 'pin_locked';
    throw e;
  }
  if (!st.set) {
    if (st.biometric && passkeySupported()) return bioStep();
    const res = await saveNew();
    if (!res) throw cancel();
    if (res.stepUp) return res.stepUp;
  }
  return unlock(st);
}

export async function setPinFromAccount() {
  const res = await saveNew();
  return !!res;
}

export async function changePin() {
  const current = await collect({ title: 'Current transaction PIN', hint: 'Enter the PIN you use now.' });
  if (!current) return false;
  const res = await saveNew(current);
  return !!res;
}
