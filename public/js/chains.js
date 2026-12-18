import { api } from './api.js?v=dbf246e27a';
import { esc } from './format.js?v=dbf246e27a';
import { logo } from './ui.js?v=dbf246e27a';

let cache = null;
export async function loadChains() { if (!cache) cache = await api('/api/chains'); return cache; }

export async function chipsHtml() {
  const c = await loadChains();
  return c.chains.map((x) => '<span class="chip ' + (x.status === 'live' ? 'live' : 'soon') + '">' + logo(x.id) + '' + esc(x.name) + (x.status === 'live' ? '' : ', coming soon') + '</span>').join('');
}

