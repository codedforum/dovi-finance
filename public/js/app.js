import { api } from './api.js';
import * as wallet from './wallet.js';
import { signInSheet } from './signin.js';
import { renderHome } from './home.js';
import { renderSend } from './send.js';
import { renderActivity } from './activity.js';
import { renderAgent } from './agent.js';
import { renderMore } from './more.js';
import { startNotifications, openPanel } from './notify.js';
import { $, $$, toast, errorText } from './ui.js';

const SCREENS = { home: renderHome, send: renderSend, activity: renderActivity, agent: renderAgent, more: renderMore };
const session = { address: null, user: null };

function current() { const h = (location.hash || '#home').slice(1); return SCREENS[h] ? h : 'home'; }

function go(name) { if (location.hash !== '#' + name) location.hash = name; else show(); }

function show() {
  const name = current();
  $$('.tab').forEach((t) => (t.dataset.t === name ? t.setAttribute('aria-current', 'page') : t.removeAttribute('aria-current')));
  const view = $('#view'); view.innerHTML = ''; view.dataset.screen = name;
  Promise.resolve().then(() => SCREENS[name](view, session, { go })).catch((e) => { view.innerHTML = '<p class="err">' + errorText(e) + '</p>'; });
  window.scrollTo(0, 0);
  view.focus({ preventScroll: true });
}

async function gate() {
  const params = new URLSearchParams(location.search);
  const le = params.get('login_error');
  if (le) { toast({ title: 'Sign in did not finish', body: le === 'identity_taken' ? 'That X account is already linked to another DOVI account.' : 'Please try again.', tone: 'bad', icon: '!' }); history.replaceState(null, '', location.pathname + location.hash); }
  let me = null;
  const who = await api('/api/auth/me');
  if (who.identity) me = await api('/api/me');
  if (!me) {
    $('#view').dataset.screen = 'welcome';
    $('#view').innerHTML = '<div class="welcome"><div class="w-art"><img src="/brand/dovi-person-20261025.webp" alt="" width="1024" height="1536" decoding="async"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span></div><div class="w-copy"><span class="kick">DOVI</span><h1>Your handle is your <em>payment address.</em></h1><p>Send dollars to anyone on X or email. They claim with one login. No seed phrase, and you approve every move.</p><button class="btn mint lg" id="si" type="button">Sign in</button><p class="hint">Live on Base. Balances are not insured deposits.</p></div></div>';
    $('#si').addEventListener('click', async () => { if (await signInSheet({ next: '/app' })) boot(); });
    if (params.get('autosignin')) $('#si').click();
    return false;
  }
  return me;
}

async function boot() {
  const me = await gate();
  if (!me) return;
  try {
    await wallet.start();
    session.address = await wallet.address();
    session.user = me.user;
    if (me.user.address !== session.address) await api('/api/me/address', { method: 'POST', body: { address: session.address } });
  } catch (e) { $('#view').innerHTML = '<div class="empty"><div class="big" aria-hidden="true">!</div><h3>Your wallet is not ready</h3><p>' + errorText(e) + '</p><button class="btn" id="rt" type="button">Try again</button></div>'; $('#rt').addEventListener('click', boot); return; }
  startNotifications($('#bell'));
  api('/api/public/cdp-config').then((c) => { const n = $('#net'); if (c && c.testnet && n) { n.lastChild.textContent = 'Test network, no real money'; n.classList.add('test'); } }).catch(() => {});
  show();
}

$('#bell').addEventListener('click', openPanel);
$$('.tab').forEach((t) => t.addEventListener('click', () => go(t.dataset.t)));
window.addEventListener('hashchange', () => { if (session.address) show(); });
boot().catch((e) => { $('#view').innerHTML = '<p class="err">' + errorText(e) + '</p>'; });
