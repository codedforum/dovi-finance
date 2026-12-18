import { api } from './api.js?v=dbf246e27a';
import { esc as escHtml } from './format.js?v=dbf246e27a';
import * as wallet from './wallet.js?v=dbf246e27a';
import { signInSheet, announceLoginError } from './signin.js?v=dbf246e27a';
import { renderHome } from './home.js?v=dbf246e27a';
import { renderAccount, openAccountSheet, loadAccount, setTopAvatar } from './account.js?v=dbf246e27a';
import { renderMore, GROUPS as MORE_GROUPS } from './more.js?v=dbf246e27a';
import { icon } from './icons.js?v=dbf246e27a';
import { offerPasskey } from './passkey.js?v=dbf246e27a';
import { loadWorkspace } from './workspace.js?v=dbf246e27a';
import { startNotifications, openPanel } from './notify.js?v=dbf246e27a';
import { $, $$, toast, errorText, closeAllSheets } from './ui.js?v=dbf246e27a';

const renderMyDataScreen = (root) => { root.innerHTML = '<div class="page"><div class="pghead"><h1>Your data</h1></div><div id="mydata"></div></div>'; return import('./mydata.js?v=dbf246e27a').then((m) => m.mountMyData(root)); };
const renderBillsScreen = async (root, sess, nav) => { const m0 = await later('money'); await m0.renderMoney(root, sess, nav); const m = await import('./bills.js?v=dbf246e27a'); m.openBills(sess, {}); };
/* Heavy screens load on the first tap instead of before the app can paint. The entry graph used to
   preload every module in the product, so a phone paid for Stocks, Borrow, Pots and the admin
   console before it could show a balance. The path is built from a variable on purpose: the
   preload list is generated from literal imports, and these must stay out of it. */
const lazy = (file, name) => (root, ...rest) => import('./' + file + '.js?v=dbf246e27a').then((m) => m[name](root, ...rest));
/* Screens that only exist after a tap are loaded then, not before the first paint. The path is
   built from a variable on purpose: the preload list is generated from literal imports. */
const later = (file) => import('./' + file + '.js?v=dbf246e27a');
const SCREENS = { news: lazy('news', 'renderNews'), announce: lazy('announce', 'renderAnnounce'), home: renderHome, send: lazy('send', 'renderSend'), activity: lazy('activity', 'renderActivity'), agent: lazy('agent', 'renderAgent'), account: renderAccount, batch: lazy('batch', 'renderBatch'), withdraw: lazy('withdraw', 'renderWithdraw'), autopay: lazy('autopay', 'renderAutopay'), keys: lazy('agentkeys', 'renderAgentKeys'), links: lazy('links', 'renderLinks'), invite: lazy('invite', 'renderInvite'), giveaways: lazy('giveaways', 'renderGiveaways'), statements: lazy('statements', 'renderStatements'), payroll: lazy('payroll', 'renderPayroll'), invoices: lazy('invoices', 'renderInvoices'), pots: lazy('pots', 'renderPots'), borrow: lazy('borrow', 'renderBorrow'), money: lazy('money', 'renderMoney'), naira: lazy('money', 'renderMoney'), bills: renderBillsScreen, cards: lazy('cards', 'renderCards'), business: lazy('business', 'renderBusiness'), you: lazy('you', 'renderYou'), stocks: lazy('stocks', 'renderStocks'), mydata: renderMyDataScreen, more: renderMore };
/* The bar carries five destinations. Everything else is a screen behind More, and every one of
   those still points back at More for its tab so the bar reads correctly while it is open. */
const TAB_OF = { news: 'more', announce: 'more', home: 'home', send: 'send', money: 'money', naira: 'money', bills: 'money', activity: 'money', withdraw: 'money', pots: 'money', borrow: 'money', cards: 'money', statements: 'more', stocks: 'stocks', business: 'more', payroll: 'more', invoices: 'more', batch: 'more', links: 'more', keys: 'more', autopay: 'more', you: 'more', account: 'more', invite: 'more', giveaways: 'more', agent: 'more', mydata: 'more', more: 'more' };
const session = { address: null, user: null };

const TITLES = { stocks: 'Stocks', news: 'News', announce: 'Admin Console', home: 'Home', money: 'Money', naira: 'Naira', bills: 'Bills', business: 'Business', you: 'You', send: 'Send dollars', activity: 'Activity', agent: 'Ask DOVI', account: 'Account', batch: 'Pay many people', withdraw: 'Withdraw', autopay: 'Pay from X', links: 'Payment links', invite: 'Invite friends', giveaways: 'Giveaways', statements: 'Statements', keys: 'Agent keys', payroll: 'Payroll', invoices: 'Invoices', pots: 'Pots', borrow: 'Borrow', cards: 'Cards', mydata: 'Your data', more: 'More' };
/* The desktop workspace. On a wide screen a phone layout is a waste of it, so the five
   destinations and everything behind More become a real sidebar, grouped by what someone is trying
   to do, with the page's own actions in the bar above it. It is one DOM tree, so the mobile layout
   and the desktop one never disagree about what exists. */
const PRIMARY = [['home', 'home', 'Home'], ['send', 'send', 'Send'], ['stocks', 'chart', 'Stocks'], ['money', 'money', 'Money']];
let sideBuilt = false;
function buildSide(me) {
  const side = document.getElementById('side');
  if (!side || sideBuilt) return;
  sideBuilt = true;
  const ids = (me.user.identities || []);
  const x = ids.find((i) => i.kind === 'x');
  const email = ids.find((i) => i.kind === 'email' || i.kind === 'google');
  const who = x ? '@' + String(x.label).replace(/^@/, '') : (email ? email.label : 'Your account');
  const item = (name, ic, label) => '<a class="snav-i" href="#' + name + '" data-nav="' + name + '">' + icon(ic, 19) + '<span>' + escHtml(label) + '</span></a>';
  const known = new Set(PRIMARY.map((x2) => x2[0]));
  side.innerHTML = '<div class="side-in">'
    + '<a class="side-brand" href="/"><img src="/mark.svg" alt="" width="30" height="30"><span>DOVI</span></a>'
    + '<label class="side-search"><input id="sq" type="search" placeholder="Quick jump" aria-label="Quick jump" autocomplete="off"><kbd>⌘K</kbd></label>'
    + '<nav class="side-nav" aria-label="Workspace">'
    + '<p class="side-h">Workspace</p>'
    + PRIMARY.map((x2) => item(...x2)).join('')
    /* Operators only. The Admin Console has no other desktop entry: the More page that carries it
       on phones is not in the sidebar, so without this row an admin on a wide screen cannot reach it. */
    + (me.admin === true ? '<p class="side-h">Admin</p>' + item('announce', 'shield', 'Admin Console') : '')
    + MORE_GROUPS.map((g) => '<p class="side-h">' + escHtml(g.title) + '</p>' + g.rows.filter((r) => !known.has(r[0])).map((r) => item(r[0], r[1], r[2])).join('')).join('')
    + '</nav>'
    + '<a class="side-foot" href="#you">' + '<span class="side-who">' + escHtml(who) + '</span><small>Your account</small></a>'
    + '</div>';
  const q = side.querySelector('#sq');
  q.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase();
    side.querySelectorAll('.snav-i').forEach((a) => { a.hidden = !!t && !a.textContent.toLowerCase().includes(t); });
    // A heading with nothing under it is noise: hide it when every item it introduces is hidden.
    side.querySelectorAll('.side-h').forEach((h) => {
      let n = h.nextElementSibling; let any = false;
      while (n && !n.classList.contains('side-h')) { if (n.classList.contains('snav-i') && !n.hidden) any = true; n = n.nextElementSibling; }
      h.hidden = !any;
    });
  });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k') { e.preventDefault(); q.focus(); q.select(); }
    if (e.key === 'Escape' && document.activeElement === q) { q.value = ''; q.dispatchEvent(new Event('input')); q.blur(); }
  });
}


const hashRaw = () => (location.hash || '#home').slice(1);
function current() { const n = hashRaw().split('/')[0]; return SCREENS[n] ? n : 'home'; }
/* `#stocks/NVDAc` keeps the destination in the hash it has always been, and the argument behind it
   is how a deep link reaches one stock without inventing a query string the router has to parse. */
function hashArg() { const p = hashRaw().split('/'); return p.length > 1 ? decodeURIComponent(p.slice(1).join('/')) : ''; }

function go(name) { if (location.hash !== '#' + name) location.hash = name; else show(); }

const DESCS = {
  home: 'Your USDC balance, stocks portfolio, and recent activity on Base.',
  send: 'Send USDC to any X handle, email, or Nigerian bank account.',
  stocks: 'Buy and sell tokenized US stocks with USDC on Base.',
  money: 'Add USDC, cash out to 253 Nigerian banks, and pay bills.',
  naira: 'Live USD to Naira rate and instant Nigerian bank cash outs.',
  links: 'Create reusable payment links and invoices with QR codes.',
  pots: 'Set USDC aside in labelled goal pots inside your DOVI wallet.',
  cards: 'Issue virtual reusable or single-use USD cards.',
  withdraw: 'Withdraw USDC to any Base wallet or another chain.',
  activity: 'Every payment, claim, swap, and receipt in one place.',
  invite: 'Share your permanent DOVI invite link with friends.',
  you: 'Your profile, security, notifications, and app settings.',
  account: 'Linked logins, passkeys, transaction PIN, and limits.',
};

function syncMeta(name, title) {
  const full = title + ' | DOVI';
  const desc = DESCS[name] || 'Send and claim USDC to any X handle or email on Base.';
  try {
    document.title = title + '. DOVI';
    const setM = (sel, val) => { const el = document.querySelector(sel); if (el) el.setAttribute('content', val); };
    setM('meta[name="description"]', desc);
    setM('meta[property="og:title"]', full);
    setM('meta[property="og:description"]', desc);
    setM('meta[name="twitter:title"]', full);
    setM('meta[name="twitter:description"]', desc);
  } catch { /* meta update is cosmetic */ }
}

function show() {
  try { if (sessionStorage.getItem('dovi.pay') && current() !== 'send') { location.hash = 'send'; return; } } catch { /* storage blocked */ }
  closeAllSheets();
  const name = current();
  const tab = TAB_OF[name] || 'home'; $$('.tab').forEach((t) => (t.dataset.t === tab ? t.setAttribute('aria-current', 'page') : t.removeAttribute('aria-current')));
  $$('.snav-i').forEach((a) => { if (a.dataset.nav === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  const view = $('#view'); view.innerHTML = ''; view.dataset.screen = name;
  const root = document.createElement('div'); root.className = 'screen'; view.appendChild(root);
  const title = TITLES[name] || 'DOVI';
  syncMeta(name, title);
  Promise.resolve().then(() => SCREENS[name](root, session, { go, arg: hashArg() })).catch((e) => { root.innerHTML = '<p class="err">' + escHtml(errorText(e)) + '</p>'; }).then(() => { if (root.isConnected && !root.querySelector('h1')) root.insertAdjacentHTML('afterbegin', '<h1 class="sr-only">' + title + '</h1>'); });
  /* Focus moves to the screen so a screen reader announces the new page instead of nothing. The
     ring is suppressed for that programmatic move only (see #view:focus in app.css), because the
     container is not an interactive control and a ring around the whole page reads as a bug. */
  window.scrollTo(0, 0);
  view.focus({ preventScroll: true });
}

let pendingClaim = null;
let pendingTokenClaim = null;
document.addEventListener('dovi:open-claim', (ev) => { later('activity').then((m) => m.openDetail(String(ev.detail))); });
document.addEventListener('dovi:open-token-claim', (ev) => { later('tokens').then((m) => m.openTokenClaim(String(ev.detail), session)); });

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
  const refRaw = (params.get('ref') || params.get('invite') || '').trim().toUpperCase();
  if (refRaw && /^[2-9A-HJKMNP-Z]{8}$/.test(refRaw)) {
    try { localStorage.setItem('dovi.invite', refRaw); } catch { /* storage blocked */ }
    try { sessionStorage.setItem('dovi.invite', refRaw); } catch { /* storage blocked */ }
    params.delete('ref'); params.delete('invite');
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash);
  }
  const rcancel = params.get('rcancel');
  if (rcancel && /^[A-Za-z0-9_-]{20,60}$/.test(rcancel)) { params.delete('rcancel'); history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash); setTimeout(() => later('recovery').then((m) => m.cancelFromLink(rcancel)), 300); }
  const tcl = params.get('tclaim');
  if (tcl && /^0x[0-9a-f]{64}$/i.test(tcl)) { pendingTokenClaim = tcl; params.delete('tclaim'); history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash); }
  const le = params.get('login_error');
  if (le) {
    announceLoginError(le);
    params.delete('login_error');
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash);
  }
  if (params.get('linked') === 'x') { toast({ title: 'X linked', body: 'People can now pay your @handle.', ms: 4000 }); history.replaceState(null, '', location.pathname + location.hash); }
  let me = null;
  const who = await api('/api/auth/me');
  if (who.identity) me = await api('/api/me');
  if (!me) {
    $('#view').dataset.screen = 'welcome';
    $('#view').innerHTML = '<div class="welcome"><div class="w-art"><img src="/brand/dovi-person-20261025-720.webp" srcset="/brand/dovi-person-20261025-480.webp 480w, /brand/dovi-person-20261025-720.webp 720w, /brand/dovi-person-20261025-1024.webp 1024w" sizes="(max-width:860px) 92vw, 420px" alt="" width="1024" height="1536" decoding="async" fetchpriority="high"><span class="orb o1"></span><span class="orb o2"></span><span class="orb o3"></span></div><div class="w-copy"><span class="kick">DOVI</span><h1>Your handle is your <em>payment address.</em></h1><p>Send dollars to anyone on X or email. They claim with one login. No seed phrase, and every send shows a preview first.</p><button class="btn mint lg" id="si" type="button">Sign in</button><p class="hint">Live on Base. Balances are not insured deposits.</p></div></div>';
    $('#si').addEventListener('click', () => askSignIn(current()));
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
  session.address = me.user.address || null;

  const frozenBanner = (on) => {
    let el = document.getElementById('fzb');
    if (!on) { if (el) el.remove(); return; }
    if (el) return;
    el = document.createElement('div'); el.id = 'fzb'; el.className = 'freezebar'; el.setAttribute('role', 'status');
    el.innerHTML = '<span>Your account is frozen. Sending and signing are paused.</span><button class="btn sm" id="fzu" type="button">Unfreeze</button>';
    const tb = document.querySelector('.topbar'); if (tb) tb.insertAdjacentElement('afterend', el);
    el.querySelector('#fzu').addEventListener('click', async () => { try { await api('/api/account/unfreeze', { method: 'POST', body: {} }); frozenBanner(false); document.dispatchEvent(new CustomEvent('dovi:freeze', { detail: false })); toast({ title: 'Account unfrozen', ms: 3000 }); } catch (e) { toast({ title: 'Could not unfreeze', body: errorText(e), tone: 'bad', icon: '!' }); } });
  };
  const walletBanner = (e) => {
    /* A frozen account cannot sign, so the wallet cannot start. The freeze banner already says why,
       and stacking "still connecting" on top of it would read like a fault. */
    if (session.user && session.user.frozen) return;
    const old = document.getElementById('wrb'); if (old) old.remove();
    const el = document.createElement('div'); el.id = 'wrb'; el.className = 'freezebar'; el.setAttribute('role', 'status');
    el.innerHTML = '<span>Your wallet is still connecting. Reading works, sending waits.</span><button class="btn sm" id="wbr" type="button">Retry</button>';
    const tb = document.querySelector('.topbar'); if (tb) tb.insertAdjacentElement('afterend', el);
    el.querySelector('#wbr').addEventListener('click', () => { el.remove(); connectWallet(); });
    el.title = errorText(e);
  };
  const connectWallet = () => wallet.start().then(async () => {
    session.address = await wallet.address();
    if (me.user.address !== session.address) await api('/api/me/address', { method: 'POST', body: { address: session.address } });
    const b = document.getElementById('wrb'); if (b) b.remove();
    if (session.user) session.user.address = session.address;
    if (!['more', 'you', 'account', 'links', 'giveaways', 'admin', 'developers'].includes(current())) show();
  }).catch((e) => { walletBanner(e); });

  // Draw the app first, then connect the wallet in parallel. A cold CDP SDK load must
  // never hold the first screen on a skeleton.
  frozenBanner(!!me.user.frozen);
  if (me.user.held) { const hb = document.createElement('div'); hb.className = 'freezebar'; hb.setAttribute('role', 'status'); hb.innerHTML = '<span>Your account is on hold, so sending is paused. Contact support from the Help page.</span>'; const tb0 = document.querySelector('.topbar'); if (tb0) tb0.insertAdjacentElement('afterend', hb); }
  document.addEventListener('dovi:freeze', (ev) => {
    const on = !!ev.detail;
    if (session.user) session.user.frozen = on;
    frozenBanner(on);
    if (on) { const w = document.getElementById('wrb'); if (w) w.remove(); return; }
    /* Unfrozen: the wallet could not start while signing was paused, so start it now rather than
       leaving the account signed in with no wallet until the next reload. */
    wallet.start().then(async () => {
      session.address = await wallet.address();
      if (session.user) session.user.address = session.address;
      const w = document.getElementById('wrb'); if (w) w.remove();
      show();
    }).catch((e) => walletBanner(e));
  });
  buildSide(me);
  const qaAdd = $('#qa-add'); const qaSend = $('#qa-send');
  if (qaAdd) { qaAdd.hidden = false; qaAdd.addEventListener('click', () => go('money')); }
  if (qaSend) { qaSend.hidden = false; qaSend.addEventListener('click', () => go('send')); }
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
  document.dispatchEvent(new CustomEvent('dovi:signed-in'));
  if (pendingTokenClaim) { const tc = pendingTokenClaim; pendingTokenClaim = null; setTimeout(() => later('tokens').then((m) => m.openTokenClaim(tc, session)), 500); }
  if (pendingClaim) { const pc = pendingClaim; pendingClaim = null; setTimeout(() => later('activity').then((m) => m.openDetail(pc)), 400); }

  connectWallet();
}

$('#bell').addEventListener('click', openPanel);
let signing = false;
async function askSignIn(dest) {
  if (session.user || signing) return;
  signing = true;
  const name = SCREENS[dest] ? dest : 'home';
  const tab = TAB_OF[name] || 'home';
  $$('.tab').forEach((t) => (t.dataset.t === tab ? t.setAttribute('aria-current', 'page') : t.removeAttribute('aria-current')));
  try {
    if (location.hash !== '#' + name) location.hash = name;
    if (await signInSheet({ next: '/app#' + name })) { await boot(); offerPasskey().catch(() => {}); }
    else $$('.tab').forEach((t) => t.removeAttribute('aria-current'));
  } catch { /* stay on the welcome screen */ }
  finally { signing = false; }
}
$$('.tab').forEach((t) => t.addEventListener('click', () => { if (!session.user) askSignIn(t.dataset.t || 'home'); else go(t.dataset.t); }));
window.addEventListener('hashchange', () => { if (session.user) show(); });

/* Being offline is a state, not an error, and it is better said once at the top than repeated by
   every screen that fails on its own. Nothing is hidden: whatever loaded stays on screen. */
(function mountOffline() {
  const bar = document.createElement('div');
  bar.id = 'offline-bar'; bar.className = 'offline-bar'; bar.setAttribute('role', 'status');
  bar.hidden = navigator.onLine !== false;
  bar.textContent = 'You are offline. Anything already loaded still works, and new actions will wait until you reconnect.';
  document.body.prepend(bar);
  window.addEventListener('online', () => { bar.hidden = true; });
  window.addEventListener('offline', () => { bar.hidden = false; });
})();
boot().catch((e) => { $('#view').innerHTML = '<p class="err">' + escHtml(errorText(e)) + '</p>'; });

function renderNoticeEl(b) {
  const d = document.createElement('div');
  d.id = 'notice'; d.className = 'notice ' + (b.tone === 'warn' ? 'warn' : 'info'); d.setAttribute('role', 'status');
  const dot = document.createElement('span'); dot.className = 'notice-dot'; dot.setAttribute('aria-hidden', 'true');
  const txt = document.createElement('span'); txt.className = 'notice-txt'; txt.textContent = b.text;
  d.append(dot, txt);
  if (b.linkUrl) {
    const a = document.createElement('a');
    a.className = 'notice-cta';
    a.href = b.linkUrl;
    a.textContent = b.linkLabel || 'Open';
    if (/^https:\/\//i.test(b.linkUrl)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    d.append(a);
  }
  return d;
}

async function showNotice() {
  try {
    const r = await api('/api/banner');
    const old = document.getElementById('notice'); if (old) old.remove();
    if (!r || !r.banner) return;
    const main = document.getElementById('view'); main.parentNode.insertBefore(renderNoticeEl(r.banner), main);
  } catch { /* the notice is optional */ }
}
window.addEventListener('dovi:banner', showNotice);
showNotice();
setInterval(showNotice, 300000);
