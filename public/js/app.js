import { api } from './api.js?v=a94284768e';
import * as wallet from './wallet.js?v=a94284768e';
import { signInSheet } from './signin.js?v=a94284768e';
import { renderHome } from './home.js?v=a94284768e';
import { openTokenClaim } from './tokens.js?v=a94284768e';
import { cancelFromLink } from './recovery.js?v=a94284768e';
import { renderSend } from './send.js?v=a94284768e';
import { renderActivity, openDetail } from './activity.js?v=a94284768e';
import { renderAgent } from './agent.js?v=a94284768e';
import { renderLinks } from './links.js?v=a94284768e';
import { renderInvite } from './invite.js?v=a94284768e';
import { renderGiveaways } from './giveaways.js?v=a94284768e';
import { renderStatements } from './statements.js?v=a94284768e';
import { renderBatch } from './batch.js?v=a94284768e';
import { renderWithdraw } from './withdraw.js?v=a94284768e';
import { renderAutopay } from './autopay.js?v=a94284768e';
import { renderAgentKeys } from './agentkeys.js?v=a94284768e';
import { renderAccount, openAccountSheet, loadAccount, setTopAvatar } from './account.js?v=a94284768e';
import { renderPayroll } from './payroll.js?v=a94284768e';
import { renderInvoices } from './invoices.js?v=a94284768e';
import { renderPots } from './pots.js?v=a94284768e';
import { renderMoney } from './money.js?v=a94284768e';
import { renderBusiness } from './business.js?v=a94284768e';
import { renderYou } from './you.js?v=a94284768e';
import { loadWorkspace } from './workspace.js?v=a94284768e';
import { startNotifications, openPanel } from './notify.js?v=a94284768e';
import { $, $$, toast, errorText } from './ui.js?v=a94284768e';

const SCREENS = { home: renderHome, send: renderSend, activity: renderActivity, agent: renderAgent, account: renderAccount, batch: renderBatch, withdraw: renderWithdraw, autopay: renderAutopay, keys: renderAgentKeys, links: renderLinks, invite: renderInvite, giveaways: renderGiveaways, statements: renderStatements, payroll: renderPayroll, invoices: renderInvoices, pots: renderPots, money: renderMoney, business: renderBusiness, you: renderYou };
const TAB_OF = { home: 'home', send: 'send', money: 'money', activity: 'money', withdraw: 'money', addmoney: 'money', pots: 'money', statements: 'money', business: 'business', payroll: 'business', invoices: 'business', batch: 'business', links: 'business', keys: 'business', autopay: 'business', you: 'you', account: 'you', invite: 'you', giveaways: 'you', agent: 'you', mydata: 'you' };
const session = { address: null, user: null };

const TITLES = { home: 'Home', money: 'Money', business: 'Business', you: 'You', send: 'Send dollars', activity: 'Activity', agent: 'Ask DOVI', account: 'Account', batch: 'Pay many people', withdraw: 'Withdraw', autopay: 'Pay from X', links: 'Payment links', invite: 'Invite friends', giveaways: 'Giveaways', statements: 'Statements', keys: 'Agent keys', payroll: 'Payroll', invoices: 'Invoices', pots: 'Pots' };
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function current() { const h = (location.hash || '#home').slice(1); return SCREENS[h] ? h : 'home'; }

function go(name) { if (location.hash !== '#' + name) location.hash = name; else show(); }

function show() {
  try { if (sessionStorage.getItem('dovi.pay') && current() !== 'send') { location.hash = 'send'; return; } } catch { /* storage blocked */ }
  const name = current();
  const tab = TAB_OF[name] || 'home'; $$('.tab').forEach((t) => (t.dataset.t === tab ? t.setAttribute('aria-current', 'page') : t.removeAttribute('aria-current')));
  const view = $('#view'); view.innerHTML = ''; view.dataset.screen = name;
  const root = document.createElement('div'); root.className = 'screen'; view.appendChild(root);
  const title = TITLES[name] || 'DOVI';
  try { document.title = title + '. DOVI'; } catch { /* title is cosmetic */ }
  Promise.resolve().then(() => SCREENS[name](root, session, { go })).catch((e) => { root.innerHTML = '<p class="err">' + escHtml(errorText(e)) + '</p>'; }).then(() => { if (root.isConnected && !root.querySelector('h1')) root.insertAdjacentHTML('afterbegin', '<h1 class="sr-only">' + title + '</h1>'); });
  window.scrollTo(0, 0);
  view.focus({ preventScroll: true });
}

let pendingClaim = null;
let pendingTokenClaim = null;
document.addEventListener('dovi:open-claim', (ev) => { openDetail(String(ev.detail)); });

async function gate() {
  const params = new URLSearchParams(location.search);
  const pp = params.get('pay');
  if (pp) {
    try {
      const j = JSON.parse(decodeURIComponent(escape(atob(pp.replace(/-/g, '+').replace(/_/g, '/')))));
      if (j && typeof j.to === 'string' && /^@?[A-Za-z0-9_]{1,15}$/.test(j.to) && /^\d{1,9}(\.\d{1,6})?$/.test(String(j.amount))) sessionStorage.setItem('dovi.pay', JSON.stringify({ to: j.to, amount: String(j.amount), note: String(j.note || '').slice(0, 140), paylink: /^[2-9a-hj-km-np-zA-HJ-NP-Z]{8}$/.test(String(j.paylink || '')) ? j.paylink : null }));
    } catch { /* ignore a bad link */ }
    history.replaceState(null, '', location.pathname + location.hash);
  }
  const cl = params.get('claim');
  if (cl && /^0x[0-9a-f]{64}$/i.test(cl)) { pendingClaim = cl; params.delete('claim'); history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash); }
  const rcancel = params.get('rcancel');
  if (rcancel && /^[A-Za-z0-9_-]{20,60}$/.test(rcancel)) { params.delete('rcancel'); history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash); setTimeout(() => cancelFromLink(rcancel), 300); }
  const tcl = params.get('tclaim');
  if (tcl && /^0x[0-9a-f]{64}$/i.test(tcl)) { pendingTokenClaim = tcl; params.delete('tclaim'); history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash); }
  const le = params.get('login_error');
  if (le) { toast({ title: 'Sign in did not finish', body: le === 'identity_taken' ? 'That X account is already linked to another DOVI account.' : le === 'x_not_configured' ? 'Sign in with X is not switched on yet.' : le === 'invite_required' ? 'DOVI is invite only right now. Enter an invite code and try again.' : 'Please try again.', tone: 'bad', icon: '!' }); history.replaceState(null, '', location.pathname + location.hash); }
  if (params.get('linked') === 'x') { toast({ title: 'X linked', body: 'People can now pay your @handle.', ms: 4000 }); history.replaceState(null, '', location.pathname + location.hash); }
  let me = null;
  const who = await api('/api/auth/me');
  if (who.identity) me = await api('/api/me');
  if (!me) {
    $('#view').dataset.screen = 'welcome';
    $('#view').innerHTML = '<div class="welcome"><div class="w-art"><img src="/brand/dovi-person-20261025-720.webp" srcset="/brand/dovi-person-20261025-480.webp 480w, /brand/dovi-person-20261025-720.webp 720w, /brand/dovi-person-20261025-1024.webp 1024w" sizes="(max-width:860px) 92vw, 420px" alt="" width="1024" height="1536" decoding="async" fetchpriority="high"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span></div><div class="w-copy"><span class="kick">DOVI</span><h1>Your handle is your <em>payment address.</em></h1><p>Send dollars to anyone on X or email. They claim with one login. No seed phrase, and every send shows a preview first.</p><button class="btn mint lg" id="si" type="button">Sign in</button><p class="hint">Live on Base. Balances are not insured deposits.</p></div></div>';
    $('#si').addEventListener('click', async () => { if (await signInSheet({ next: '/app' })) boot(); });
    if (params.get('autosignin')) $('#si').click();
    api('/api/public/cdp-config').then((c) => {
      const n = $('#net');
      if (n && c) {
        if (c.testnet) { n.lastChild.textContent = 'Test network'; n.title = 'Test network, no real money'; n.setAttribute('aria-label', 'Test network, no real money'); n.classList.add('test'); }
        else { n.lastChild.textContent = 'Base'; n.title = 'Base mainnet, real money'; n.setAttribute('aria-label', 'Base mainnet, real money'); n.classList.remove('test'); }
      }
      if (c && c.sdkUrl) { const l = document.createElement('link'); l.rel = 'modulepreload'; l.href = c.sdkUrl; document.head.appendChild(l); }
    }).catch(() => {});
    return false;
  }
  return me;
}

async function boot() {
  const me = await gate();
  if (!me) return;
  session.user = me.user;

  const frozenBanner = (on) => {
    let el = document.getElementById('fzb');
    if (!on) { if (el) el.remove(); return; }
    if (el) return;
    el = document.createElement('div'); el.id = 'fzb'; el.className = 'freezebar'; el.setAttribute('role', 'status');
    el.innerHTML = '<span>Your account is frozen. Sending is paused.</span><button class="btn sm" id="fzu" type="button">Unfreeze</button>';
    const tb = document.querySelector('.topbar'); if (tb) tb.insertAdjacentElement('afterend', el);
    el.querySelector('#fzu').addEventListener('click', async () => { try { await api('/api/account/unfreeze', { method: 'POST', body: {} }); frozenBanner(false); document.dispatchEvent(new CustomEvent('dovi:freeze', { detail: false })); toast({ title: 'Account unfrozen', ms: 3000 }); } catch (e) { toast({ title: 'Could not unfreeze', body: errorText(e), tone: 'bad', icon: '!' }); } });
  };
  const walletBanner = (e) => {
    const old = document.getElementById('wrb'); if (old) old.remove();
    const el = document.createElement('div'); el.id = 'wrb'; el.className = 'freezebar'; el.setAttribute('role', 'status');
    el.innerHTML = '<span>Your wallet is still connecting. Reading works, sending waits.</span><button class="btn sm" id="wbr" type="button">Retry</button>';
    const tb = document.querySelector('.topbar'); if (tb) tb.insertAdjacentElement('afterend', el);
    el.querySelector('#wbr').addEventListener('click', () => { el.remove(); boot(); });
    el.title = errorText(e);
  };

  // Draw the app first, then connect the wallet in parallel. A cold CDP SDK load must
  // never hold the first screen on a skeleton.
  frozenBanner(!!me.user.frozen);
  if (me.user.held) { const hb = document.createElement('div'); hb.className = 'freezebar'; hb.setAttribute('role', 'status'); hb.innerHTML = '<span>Your account is on hold, so sending is paused. Contact support from the Help page.</span>'; const tb0 = document.querySelector('.topbar'); if (tb0) tb0.insertAdjacentElement('afterend', hb); }
  document.addEventListener('dovi:freeze', (ev) => frozenBanner(!!ev.detail));
  const bellBtn = $('#bell'); bellBtn.hidden = false;
  startNotifications(bellBtn);
  loadWorkspace().catch(() => {});
  api('/api/recovery/mine').then((r) => { if (r && r.incoming && r.incoming.length) { const rb = document.createElement('div'); rb.className = 'freezebar'; rb.setAttribute('role', 'alert'); rb.innerHTML = '<span>Someone asked to move your account to a new login. If this was not you, cancel it in Account.</span><a class="btn sm" href="#account">Open</a>'; const tb1 = document.querySelector('.topbar'); if (tb1) tb1.insertAdjacentElement('afterend', rb); } }).catch(() => {});
  const meBtn = $('#me'); meBtn.hidden = false; meBtn.addEventListener('click', () => openAccountSheet(session, { go }));
  loadAccount().then(setTopAvatar).catch(() => { meBtn.textContent = '•'; });
  api('/api/public/cdp-config').then((c) => {
    const n = $('#net'); if (!c || !n) return;
    if (c.testnet) { n.lastChild.textContent = 'Test network'; n.title = 'Test network, no real money'; n.setAttribute('aria-label', 'Test network, no real money'); n.classList.add('test'); }
    else { n.lastChild.textContent = 'Base'; n.title = 'Base mainnet, real money'; n.setAttribute('aria-label', 'Base mainnet, real money'); n.classList.remove('test'); }
  }).catch(() => {});
  show();
  if (pendingTokenClaim) { const tc = pendingTokenClaim; pendingTokenClaim = null; setTimeout(() => openTokenClaim(tc, session), 500); }
  if (pendingClaim) { const pc = pendingClaim; pendingClaim = null; setTimeout(() => openDetail(pc), 400); }

  wallet.start().then(async () => {
    session.address = await wallet.address();
    if (me.user.address !== session.address) await api('/api/me/address', { method: 'POST', body: { address: session.address } });
    const b = document.getElementById('wrb'); if (b) b.remove();
    if (session.user) session.user.address = session.address;
    show();
  }).catch((e) => { walletBanner(e); });
}

$('#bell').addEventListener('click', openPanel);
$$('.tab').forEach((t) => t.addEventListener('click', () => go(t.dataset.t)));
window.addEventListener('hashchange', () => { if (session.user) show(); });
boot().catch((e) => { $('#view').innerHTML = '<p class="err">' + escHtml(errorText(e)) + '</p>'; });

async function showNotice() {
  try {
    const r = await api('/api/banner');
    const old = document.getElementById('notice'); if (old) old.remove();
    if (!r || !r.banner) return;
    const d = document.createElement('div');
    d.id = 'notice'; d.className = 'notice ' + (r.banner.tone === 'warn' ? 'warn' : 'info'); d.setAttribute('role', 'status');
    d.textContent = r.banner.text;
    const main = document.getElementById('view'); main.parentNode.insertBefore(d, main);
  } catch { /* the notice is optional */ }
}
showNotice();
setInterval(showNotice, 300000);
