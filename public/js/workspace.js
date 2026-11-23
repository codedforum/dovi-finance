import { api } from './api.js?v=a94284768e';

/* A workspace is the lens on the same account: personal money, or the business tools.
   It is stored on the server so the choice follows the person between devices. */

let mode = 'personal';
let loaded = false;

export async function loadWorkspace() {
  try {
    const r = await api('/api/me/workspace');
    mode = r.mode === 'business' ? 'business' : 'personal';
  } catch {
    try { mode = localStorage.getItem('dovi.workspace') === 'business' ? 'business' : 'personal'; } catch { mode = 'personal'; }
  }
  loaded = true;
  return mode;
}

export function workspaceNow() { return mode; }
export function isBusiness() { return mode === 'business'; }
export function workspaceLoaded() { return loaded; }

export async function setWorkspace(next) {
  mode = next === 'business' ? 'business' : 'personal';
  try { localStorage.setItem('dovi.workspace', mode); } catch { /* storage can be blocked */ }
  try { await api('/api/me/workspace', { method: 'POST', body: { mode } }); } catch { /* the server copy is best effort */ }
  return mode;
}
