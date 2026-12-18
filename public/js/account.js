import { mountRecovery } from './recovery.js?v=dbf246e27a';
import { api } from './api.js?v=dbf246e27a';
import * as wallet from './wallet.js?v=dbf246e27a';
import { esc, usd, fmtDateTime, timeAgo } from './format.js?v=dbf246e27a';
import { sheet, copy, toast, errorText, logo, busy } from './ui.js?v=dbf246e27a';
import { avatarHtml, wireAvatars, fmtCount } from './people.js?v=dbf246e27a';
import { reportSheet } from './more.js?v=dbf246e27a';
import { mountMyData } from './mydata.js?v=dbf246e27a';
import { isBusiness, setWorkspace } from './workspace.js?v=dbf246e27a';
import { setPinFromAccount, changePin } from './lock.js?v=dbf246e27a';
import { addPasskey, passkeySupported } from './passkey.js?v=dbf246e27a';

const NAMES = { x: 'X', email: 'Email', google: 'Google', telegram: 'Telegram' };
const KL = { topup: 'Added via', claim_funded: 'Sent to', claim_sent: 'Claimed by', claim_returned: 'Taken back from', claim_expired: 'Expired, sent to', claim_received: 'Received', send: 'Sent to', receive: 'Received', withdraw: 'Withdrew to' };
const ICON = { x: 'x', email: 'mail', google: 'google', telegram: 'telegram' };

export async function loadAccount() {
  const [me, sm, cfg, ch] = await Promise.all([api('/api/me'), api('/api/me/summary').catch(() => null), api('/api/public/cdp-config').catch(() => ({})), api('/api/chains').catch(() => ({ chains: [] }))]);
  const base = (ch.chains || []).find((x) => x.id === 'base') || {};
  const ids = me.user.identities || [];
  const x = ids.find((i) => i.kind === 'x');
  const email = ids.find((i) => i.kind === 'email' || i.kind === 'google');
  const display = (sm && sm.profile && sm.profile.name) || me.user.name || (email && email.label) || (x && x.label) || 'Your account';
  const handle = x ? x.label : '';
  return { me, sm, cfg, ids, x, email, display, handle, address: me.user.address, explorer: (base.explorerTx || '').replace('/tx/', '/address/'), net: cfg.testnet ? 'Base Sepolia' : 'Base', testnet: !!cfg.testnet, xReady: !!cfg.xAuth };
}

export function setTopAvatar(a) {
  const b = document.getElementById('me'); if (!b) return;
  const prof = (a.sm && a.sm.profile && a.sm.profile.avatarUrl) ? a.sm.profile : (a.me && a.me.user && a.me.user.avatarUrl ? { avatarUrl: a.me.user.avatarUrl, name: a.display } : (a.sm && a.sm.profile));
  b.innerHTML = avatarHtml(prof, a.display, 'sm'); wireAvatars(b);
}

function meter(label, used, cap) {
  const u = Number(used); const c = Number(cap) || 1; const pct = Math.min(100, Math.round((u / c) * 100));
  return '<div class="meter"><div class="mh"><span>' + esc(label) + '</span><b>' + esc(usd(used)) + ' of ' + esc(usd(cap)) + '</b></div><div class="bar" role="progressbar" aria-label="' + esc(label) + '" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + pct + '%"></i></div></div>';
}

function identityRows(a) {
  const have = new Set(a.ids.map((i) => i.kind));
  const rows = a.ids.map((i) => '<div class="lrow"><span class="lic">' + logo(ICON[i.kind] || 'mail', 'lg') + '</span><div class="lb"><b>' + esc(NAMES[i.kind] || i.kind) + '</b><small>' + esc(i.label) + '</small></div><span class="status done">Linked</span></div>');
  if (!have.has('x')) rows.push('<div class="lrow"><span class="lic">' + logo('x', 'lg') + '</span><div class="lb"><b>X</b><small>Link it so people can pay your @handle</small></div>' + (a.xReady ? '<a class="btn sm mint" id="lx" href="/api/auth/x/start?return=%2Fapp%23account">Link X</a>' : '<span class="status draft">Coming soon</span>') + '</div>');
  if (!a.ids.some((i) => i.kind === 'email' || i.kind === 'google')) rows.push('<div class="lrow"><span class="lic">' + logo('mail', 'lg') + '</span><div class="lb"><b>Email</b><small>Add an email for recovery and receipts</small></div><button class="btn sm mint" id="le" type="button">Link email</button></div>');
  rows.push('<div class="lrow dim"><span class="lic">' + logo('telegram', 'lg') + '</span><div class="lb"><b>Telegram</b><small>Pay and get paid from a chat</small></div><span class="status draft">Later</span></div>');
  return rows.join('');
}

function statTiles(sm) {
  if (!sm) return '';
  const s = sm.stats;
  const t = [['Sent', s.sent.micro, s.sent.n + (s.sent.n === 1 ? ' payment' : ' payments'), 't-mint'], ['Received', s.received.micro, s.received.n + (s.received.n === 1 ? ' payment' : ' payments'), 't-blue'], ['Waiting', s.waiting.micro, s.waiting.n + ' to be claimed', 't-gold'], ['Taken back', s.returned.micro, s.returned.n + (s.returned.n === 1 ? ' payment' : ' payments'), 't-lilac']];
  return '<div class="stats">' + t.map((x) => '<div class="stat ' + x[3] + '"><small>' + esc(x[0]) + '</small><b>' + esc(usd(x[1])) + '</b><span>' + esc(x[2]) + '</span></div>').join('') + '</div>';
}

function profileHead(a) {
  const followers = a.sm && a.sm.profile && a.sm.profile.followers != null ? '<span class="chip">' + esc(fmtCount(a.sm.profile.followers)) + ' followers</span>' : '';
  const prof = (a.sm && a.sm.profile && a.sm.profile.avatarUrl) ? a.sm.profile : (a.me && a.me.user && a.me.user.avatarUrl ? { avatarUrl: a.me.user.avatarUrl, name: a.display } : (a.sm && a.sm.profile));
  return '<div class="ph-card">' + avatarHtml(prof, a.display, 'xl') + '<div class="ph-b"><div class="ph-n">' + esc(a.display) + '</div>' + (a.handle ? '<div class="ph-h">' + esc(a.handle) + '</div>' : '<div class="ph-h">' + esc((a.email && a.email.label) || '') + '</div>') + '<div class="ph-c"><span class="chip ' + (a.testnet ? 'test' : 'live') + '">' + esc(a.net) + (a.testnet ? ', test network' : '') + '</span>' + followers + (a.sm && a.sm.memberSince ? '<span class="chip">Joined ' + esc(fmtDateTime(a.sm.memberSince).replace(/, \d{1,2}:\d{2}.*$/, '')) + '</span>' : '') + '</div></div></div>';
}

function walletCard(a, session) {
  const addr = a.address || (session && session.address) || '';
  return '<div class="card wal"><div class="lrow"><span class="lic">' + logo('base', 'lg') + '</span><div class="lb"><b>Your wallet on ' + esc(a.net) + '</b><small class="mono">' + esc(addr.slice(0, 10) + '…' + addr.slice(-8)) + '</small></div><button class="btn sm ghost" id="cw" type="button">Copy</button></div>' + (a.explorer ? '<a class="note" target="_blank" rel="noopener" href="' + esc(a.explorer + addr) + '">View on the block explorer</a>' : '') + '</div>';
}

function linkEmailSheet(onDone) {
  const s = sheet('<h2>Link your email</h2><p class="hint">Add an email so you can sign in either way and get receipts. We send a 6 digit code to confirm it is yours.</p><form id="ef" novalidate><label class="field" for="em">Email</label><input class="input" id="em" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required><button class="btn block mint" type="submit" style="margin-top:12px">Send me a code</button></form><div id="msg" class="err" role="alert" hidden></div>', { label: 'Link your email' });
  const msg = s.el.querySelector('#msg'); const ef = s.el.querySelector('#ef');
  const fail = (e) => { msg.hidden = false; msg.textContent = errorText(e); };
  ef.addEventListener('submit', async (ev) => {
    ev.preventDefault(); msg.hidden = true;
    const email = s.el.querySelector('#em').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(new Error('Enter a valid email address.'));
    try {
      await busy(ef.querySelector('button'), () => api('/api/auth/email/start', { method: 'POST', body: { email } }));
      ef.outerHTML = '<form id="cf" novalidate><p class="hint">We sent a 6 digit code to <b>' + esc(email) + '</b>.</p><label class="field" for="cd">Code</label><input class="input" id="cd" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"><div class="codeacts"><button class="linkbtn" id="pc" type="button">Paste code</button><button class="linkbtn" id="rs" type="button">Resend code</button></div><button class="btn block mint" type="submit" style="margin-top:12px">Link email</button></form>';
      const cf = s.el.querySelector('#cf');
      const codeInput = cf.querySelector('#cd');
      codeInput.focus();
      cf.querySelector('#pc').addEventListener('click', async () => { try { const t = await navigator.clipboard.readText(); const m = /\d{6}/.exec(t || ''); if (m) { codeInput.value = m[0]; codeInput.focus(); msg.hidden = true; } else { msg.textContent = 'Copy the 6 digit code from the email first, then tap Paste code.'; msg.hidden = false; } } catch { msg.textContent = 'Your browser blocked pasting. Press and hold in the code box and choose Paste.'; msg.hidden = false; } });
      cf.querySelector('#rs').addEventListener('click', async () => { msg.hidden = true; try { await busy(cf.querySelector('#rs'), () => api('/api/auth/email/start', { method: 'POST', body: { email } })); toast({ title: 'New code sent', body: 'Check ' + email + '.', ms: 4000 }); } catch (e4) { fail(e4); } });
      cf.addEventListener('submit', async (e2) => {
        e2.preventDefault(); msg.hidden = true;
        const code = codeInput.value.trim();
        if (!/^\d{6}$/.test(code)) return fail(new Error('Enter the 6 digit code from the email.'));
        try {
          await busy(cf.querySelector('button[type=submit]'), () => api('/api/auth/email/verify', { method: 'POST', body: { email, code, link: true } }));
          s.close(); toast({ title: 'Email linked', body: email, ms: 4000 }); onDone();
        } catch (e3) { fail(e3); }
      });
    } catch (e) { fail(e); }
  });
}

function wireLinks(el, onDone) {
  const le = el.querySelector('#le'); if (le) le.addEventListener('click', () => linkEmailSheet(onDone));
}


const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':00';
function sw(id, label, on, locked) { return '<label class="swrow"><span>' + esc(label) + '</span><input type="checkbox" role="switch" id="' + id + '"' + (on ? ' checked' : '') + (locked ? ' disabled' : '') + '></label>'; }

async function mountSettings(el) {
  const anchor = el.querySelector('.rv-actions'); if (!anchor || el.querySelector('#settings-slot')) return;
  anchor.insertAdjacentHTML('beforebegin', '<div id="settings-slot"></div>');
  const slot = el.querySelector('#settings-slot');
  let prefs; let sess; let frozen = false; let swp; let lock = { set: false, biometric: false };
  try {
    let me;
    [prefs, sess, me, swp, lock] = await Promise.all([
      api('/api/notification-settings'),
      api('/api/sessions'),
      api('/api/me'),
      api('/api/v1/treasury/auto-sweep').catch(() => ({ data: { enabled: false, thresholdAmountNgn: 50000 } })),
      api('/api/account/lock').catch(() => ({ set: false, biometric: false }))
    ]);
    frozen = !!me.user.frozen;
  } catch { return; }
  const draw = () => {
    const swpData = (swp && swp.data) || { enabled: false, thresholdAmountNgn: 50000 };
    const bioReady = !!(lock && lock.biometric);
    const canBio = passkeySupported();
    const pinCard = '<h3 class="mini">Transaction PIN</h3><div class="card"><b>' + (lock.set ? 'PIN is on' : 'No transaction PIN yet') + '</b><p class="note" style="margin:6px 0 10px">Money asks for this PIN before it leaves. On a phone or laptop, Face ID or your fingerprint can approve the same step.</p>' + (!canBio ? '<p class="note">This browser cannot use Face ID or a fingerprint. The PIN still works.</p>' : (bioReady ? '<p class="note">Face ID or fingerprint is ready. This phone or laptop will ask when you approve a payment.</p>' : '')) + '<button class="btn block mint" id="pinset" type="button" style="margin-top:10px">' + (lock.set ? 'Change transaction PIN' : 'Set transaction PIN') + '</button>' + (canBio && !bioReady ? '<button class="btn block ghost" id="bioadd" type="button" style="margin-top:8px">Add Face ID or fingerprint</button>' : '') + '</div>';
    slot.innerHTML = '<h3 class="mini">Notifications</h3><div class="card nset">' + sw('nm', 'Money (received, sent, deposits, withdrawals, cash outs, swaps)', prefs.money) + sw('nl', 'Payment links and invoices (paid, requests)', prefs.links !== false) + sw('nc', 'Claims and giveaways (opened, claimed, expiring, returned, winners)', prefs.claims) + sw('nn', 'News from DOVI (product announcements)', prefs.news !== false) + sw('ns', 'Security (new sign-ins, PIN changes, new withdrawal addresses, recovery, holds). Always on', true, true) + sw('nq', 'Quiet hours (no live pop-ups)', prefs.quietOn) + '<div class="qrow"' + (prefs.quietOn ? '' : ' hidden') + '><label>From <select class="input" id="qs">' + HOURS.map((h) => '<option value="' + h * 60 + '"' + (h * 60 === prefs.quietStart ? ' selected' : '') + '>' + hh(h * 60) + '</option>').join('') + '</select></label><label>To <select class="input" id="qe">' + HOURS.map((h) => '<option value="' + h * 60 + '"' + (h * 60 === prefs.quietEnd ? ' selected' : '') + '>' + hh(h * 60) + '</option>').join('') + '</select></label></div><p class="note">Turned off groups create no notifications. Quiet hours still keep them in your list, they just do not pop up. Security stays on.</p></div>'
      + '<h3 class="mini">Treasury Auto-Sweep</h3><div class="card tset">' + sw('tsw', 'Auto-sweep local fiat into Base USDC', swpData.enabled) + '<div class="trow" id="tsw-wrap"' + (swpData.enabled ? '' : ' style="display:none"') + '><label style="display:flex;align-items:center;justify-content:space-between;margin-top:8px"><span>Threshold (₦)</span><input type="number" class="input" id="tsw-amt" value="' + (swpData.thresholdAmountNgn || 50000) + '" style="width:min(130px,45vw);text-align:right" step="1000" min="1000"></label><p class="note" style="margin-top:6px">Inflows meeting this threshold automatically convert and land as USDC in your Base wallet.</p>' + (swpData.totalSweptKobo > 0 ? '<p class="note mono" style="color:#16c7b7">Total swept: ₦' + Math.floor(swpData.totalSweptKobo / 100).toLocaleString() + '</p>' : '') + '</div></div>'
      + '<h3 class="mini">Devices</h3><div class="card dev">' + (sess.sessions.length ? sess.sessions.map((x) => '<div class="devrow"><div><b>' + esc(x.label) + (x.current ? ' <span class="chip sm">This device</span>' : '') + '</b><small>Signed in ' + esc(timeAgo(x.createdAt)) + ', last active ' + esc(timeAgo(x.lastSeenAt)) + '</small></div><button class="btn sm ghost" data-rv="' + esc(x.id) + '" type="button">' + (x.current ? 'Sign out' : 'Remove') + '</button></div>').join('') : '<p class="note">Devices appear here the next time you sign in.</p>') + '<button class="btn block danger" id="lo" type="button" style="margin-top:10px">Log out everywhere</button></div>'
      + pinCard + '<h3 class="mini">Safety</h3><div class="card"><b>' + (frozen ? 'Your account is frozen' : 'Freeze account') + '</b><p class="note" style="margin:6px 0 10px">' + (frozen ? 'Sending and signing are paused, and your other devices were signed out. You can still receive money. Unfreezing asks for your transaction PIN so someone holding a copied sign-in cannot undo it.' : 'Pause sending and signing at once if you think something is wrong, and sign out every other device. You can still receive money. ' + (lock.set ? 'Unfreezing asks for your transaction PIN.' : 'Set a transaction PIN first and only you can unfreeze it.')) + '</p><button class="btn block ' + (frozen ? 'mint' : 'danger') + '" id="fz" type="button">' + (frozen ? 'Unfreeze my account' : 'Freeze my account') + '</button></div>';
    mountRecovery(slot);
    const save = async (patch) => { Object.assign(prefs, patch); try { prefs = await api('/api/notification-settings', { method: 'POST', body: { ...prefs, tzOffset: -new Date().getTimezoneOffset() } }); } catch (e) { toast({ title: 'Could not save', body: errorText(e), tone: 'bad', icon: '!' }); } };
    slot.querySelector('#nm').addEventListener('change', (e) => save({ money: e.target.checked }));
    slot.querySelector('#nc').addEventListener('change', (e) => save({ claims: e.target.checked }));
    slot.querySelector('#nl').addEventListener('change', (e) => save({ links: e.target.checked }));
    slot.querySelector('#nn').addEventListener('change', (e) => save({ news: e.target.checked }));
    slot.querySelector('#nq').addEventListener('change', (e) => { slot.querySelector('.qrow').hidden = !e.target.checked; save({ quietOn: e.target.checked }); });
    slot.querySelector('#qs').addEventListener('change', (e) => save({ quietStart: Number(e.target.value), quietOn: true }));
    slot.querySelector('#qe').addEventListener('change', (e) => save({ quietEnd: Number(e.target.value), quietOn: true }));
    const tswEl = slot.querySelector('#tsw');
    const tswWrap = slot.querySelector('#tsw-wrap');
    const tswAmt = slot.querySelector('#tsw-amt');
    if (tswEl) {
      tswEl.addEventListener('change', async () => {
        const on = tswEl.checked;
        if (tswWrap) tswWrap.style.display = on ? '' : 'none';
        try {
          const amt = tswAmt ? tswAmt.value : 50000;
          await api('/api/v1/treasury/auto-sweep', { method: 'POST', body: { enabled: on ? 1 : 0, thresholdAmount: amt } });
          swp = await api('/api/v1/treasury/auto-sweep');
          toast({ title: on ? 'Auto-Sweep Enabled' : 'Auto-Sweep Disabled', ms: 1800 });
        } catch (e) {
          tswEl.checked = !on;
          if (tswWrap) tswWrap.style.display = !on ? '' : 'none';
          toast({ title: 'Could not update Auto-Sweep', body: errorText(e), tone: 'bad' });
        }
      });
    }
    if (tswAmt) {
      tswAmt.addEventListener('change', async () => {
        try {
          await api('/api/v1/treasury/auto-sweep', { method: 'POST', body: { enabled: tswEl ? (tswEl.checked ? 1 : 0) : 1, thresholdAmount: tswAmt.value } });
          swp = await api('/api/v1/treasury/auto-sweep');
          toast({ title: 'Threshold Updated', ms: 1800 });
        } catch (e) {
          toast({ title: 'Could not update threshold', body: errorText(e), tone: 'bad' });
        }
      });
    }
    slot.querySelectorAll('[data-rv]').forEach((b) => b.addEventListener('click', async () => {
      try { const r = await busy(b, () => api('/api/sessions/' + b.dataset.rv + '/revoke', { method: 'POST', body: {} })); if (r.signedOut) { try { await wallet.signOut(); } catch { /* best effort */ } location.href = '/'; return; } sess = await api('/api/sessions'); draw(); toast({ title: 'Device removed', ms: 2500 }); } catch (e) { toast({ title: 'Could not remove it', body: errorText(e), tone: 'bad', icon: '!' }); }
    }));
    const pinSet = slot.querySelector('#pinset');
    if (pinSet) pinSet.addEventListener('click', async (e) => {
      const was = !!lock.set;
      try {
        const ok = await busy(e.currentTarget, () => (was ? changePin() : setPinFromAccount()));
        if (!ok) return;
        lock = await api('/api/account/lock');
        toast({ title: was ? 'Transaction PIN changed' : 'Transaction PIN is on', ms: 3000 });
        draw();
      } catch (er) { toast({ title: 'Could not save the PIN', body: errorText(er), tone: 'bad', icon: '!' }); }
    });
    const bioAdd = slot.querySelector('#bioadd');
    if (bioAdd) bioAdd.addEventListener('click', async (e) => {
      try {
        const added = await busy(e.currentTarget, () => addPasskey());
        if (!added) return;
        lock = await api('/api/account/lock');
        toast({ title: 'Face ID or fingerprint is ready', ms: 3000 });
        draw();
      } catch (er) { toast({ title: 'Could not add it', body: errorText(er), tone: 'bad', icon: '!' }); }
    });
    slot.querySelector('#fz').addEventListener('click', async (e) => { try { await busy(e.currentTarget, () => api(frozen ? '/api/account/unfreeze' : '/api/account/freeze', { method: 'POST', body: {} })); frozen = !frozen; document.dispatchEvent(new CustomEvent('dovi:freeze', { detail: frozen })); toast({ title: frozen ? 'Account frozen' : 'Account unfrozen', body: frozen ? 'Other devices were signed out.' : 'Sending and signing work again.', ms: 3200 }); draw(); } catch (er) { toast({ title: 'Could not change that', body: errorText(er), tone: 'bad', icon: '!' }); } });
    slot.querySelector('#lo').addEventListener('click', async (e) => { try { await busy(e.currentTarget, () => api('/api/sessions/logout-all', { method: 'POST', body: {} })); try { await wallet.signOut(); } catch { /* wallet sign out is best effort */ } location.href = '/'; } catch (er) { toast({ title: 'Could not log out', body: errorText(er), tone: 'bad', icon: '!' }); } });
  };
  draw();
}

async function signOutNow() { await wallet.signOut(); location.href = '/'; }

export async function openAccountSheet(session, { go }) {
  const s = sheet('<div class="rv"><div class="skeleton" style="height:300px"></div></div>', { label: 'Your account', cls: 'rvback acct' });
  let a;
  try { a = await loadAccount(); } catch (e) { s.set('<div class="rv"><h2>Account</h2><p class="err" role="alert">' + esc(errorText(e)) + '</p></div>'); return; }
  setTopAvatar(a);
  const lim = a.sm && a.sm.limits;
  s.set('<div class="rv">' + profileHead(a) + statTiles(a.sm) + (lim ? '<div class="card">' + meter('Sent today', lim.spentTodayMicro, lim.perDayMicro) + '<p class="note">Beta limits: ' + esc(usd(lim.perClaimMicro)) + ' per payment, ' + esc(usd(lim.perDayMicro)) + ' a day.</p></div>' : '') + '<h3 class="mini">Linked accounts</h3><div class="card llist">' + identityRows(a) + '</div>' + walletCard(a, session) + '<div class="rv-actions"><button class="btn block mint" id="dash" type="button">Open your dashboard</button><div class="two"><a class="btn ghost" href="/notifications">Notifications</a><a class="btn ghost" href="/help">Help</a></div><button class="btn block ghost" id="rep" type="button">Report a problem</button><button class="btn block danger" id="so" type="button">Sign out</button></div></div>');
  wireAvatars(s.el);
  s.el.querySelector('#dash').addEventListener('click', () => { s.close(); go('account'); });
  s.el.querySelector('#rep').addEventListener('click', () => { s.close(); reportSheet(); });
  s.el.querySelector('#so').addEventListener('click', signOutNow);
  wireLinks(s.el, () => { s.close(); openAccountSheet(session, { go }); });
  mountSettings(s.el);
  const cw = s.el.querySelector('#cw'); if (cw) cw.addEventListener('click', async () => { if (await copy(a.address)) toast({ title: 'Address copied', ms: 2000 }); });
}

export async function renderAccount(root, session, { go }) {
  root.innerHTML = '<div class="skeleton" style="height:140px"></div><div class="skeleton" style="height:200px;margin-top:14px"></div>';
  let a;
  try { a = await loadAccount(); } catch (e) { root.innerHTML = '<p class="err" role="alert">' + esc(errorText(e)) + '</p>'; return; }
  setTopAvatar(a);
  const lim = a.sm && a.sm.limits; const st = a.sm && a.sm.stats;
  const act = await api('/api/activity?limit=4').catch(() => ({ activity: [] }));
  root.innerHTML = '<section class="dash"><div class="dcol">' + profileHead(a) + statTiles(a.sm) + (st ? '<div class="card"><div class="rows"><div class="r"><span>DOVI fees paid</span><b>' + esc(usd(st.feesPaid.micro)) + '</b></div><div class="r"><span>Payments claimed by others</span><b>' + esc(String(st.claimed.n)) + '</b></div><div class="r"><span>Direct sends to DOVI users</span><b>' + esc(String(st.directSent.n)) + '</b></div></div></div>' : '') + '<h2 class="sec">Recent <a href="#activity">See all</a></h2><div class="list">' + (act.activity.length ? act.activity.map((x) => '<div class="item"><div class="ico" aria-hidden="true">•</div><div class="mid"><div class="t">' + esc(KL[x.kind] || x.kind.replace(/_/g, ' ')) + (x.counterparty ? ' ' + esc(x.counterparty) : '') + '</div><div class="d">' + esc(fmtDateTime(x.createdAt)) + ', ' + esc(timeAgo(x.createdAt)) + '</div></div><div class="amt">' + esc(usd(x.amountMicro)) + '</div></div>').join('') : '<div class="empty"><h3>No activity yet</h3></div>') + '</div></div><div class="dcol"><h2 class="sec">Linked accounts</h2><div class="card llist">' + identityRows(a) + '</div><div class="note" style="margin:8px 4px 16px">Sign in with email or X, then link the other one any time. A payment to an X handle can only be claimed by the account that has proven that handle.</div>' + (lim ? '<h2 class="sec">Limits</h2><div class="card">' + meter('Sent today', lim.spentTodayMicro, lim.perDayMicro) + '<div class="rows" style="margin-top:10px"><div class="r"><span>Per payment</span><b>' + esc(usd(lim.perClaimMicro)) + '</b></div><div class="r"><span>Minimum</span><b>' + esc(usd(lim.minMicro)) + '</b></div><div class="r"><span>DOVI fee on a claim</span><b>' + esc((lim.feeBps / 100).toFixed(2).replace(/\.00$/, '')) + '%, min ' + esc(usd(lim.feeMinMicro)) + '</b></div></div></div>' : '') + '<h2 class="sec">Wallet</h2>' + walletCard(a, session) + '<h2 class="sec">Workspace</h2><div class="card"><div class="seg" role="group" aria-label="Workspace"><button type="button" data-ws="personal" aria-pressed="' + (isBusiness() ? 'false' : 'true') + '">Personal</button><button type="button" data-ws="business" aria-pressed="' + (isBusiness() ? 'true' : 'false') + '">Business</button></div><p class="note" style="margin:10px 0 0">' + (isBusiness() ? 'Business tools in front. Same account, same balance.' : 'Switch to Business for payroll, invoices, pots and the books.') + '</p></div>' + (isBusiness() ? '<div class="list"><a class="item" href="#payroll"><div class="ico" aria-hidden="true">₦</div><div class="mid"><div class="t">Payroll</div><div class="d">Pay many bank accounts from one approval</div></div></a><a class="item" href="#invoices"><div class="ico" aria-hidden="true">§</div><div class="mid"><div class="t">Invoices</div><div class="d">Bill a client, get paid in USDC or naira</div></div></a><a class="item" href="#pots"><div class="ico" aria-hidden="true">🫙</div><div class="mid"><div class="t">Pots</div><div class="d">Set money aside without moving it out</div></div></a><a class="item" href="#statements"><div class="ico" aria-hidden="true">🗎</div><div class="mid"><div class="t">Statements</div><div class="d">Monthly PDF for your records</div></div></a><a class="item" href="/developers"><div class="ico" aria-hidden="true">{ }</div><div class="mid"><div class="t">Books, keys and webhooks</div><div class="d">Balance sheet, P&L and the API</div></div></a></div>' : '') + '<h2 class="sec">Account</h2><div class="rv-actions"><div class="two"><a class="btn ghost" href="/notifications">Notifications</a><a class="btn ghost" href="/help">Help</a></div><button class="btn block ghost" id="rep" type="button">Report a problem</button><button class="btn block danger" id="so" type="button">Sign out</button></div></div></section>';
  wireAvatars(root);
  root.querySelectorAll('[data-ws]').forEach((b) => b.addEventListener('click', async () => {
    if (b.getAttribute('aria-pressed') === 'true') return;
    await setWorkspace(b.dataset.ws);
    renderAccount(root, session, { go });
  }));
  root.querySelector('#rep').addEventListener('click', reportSheet);
  root.querySelector('#so').addEventListener('click', signOutNow);
  wireLinks(root, () => renderAccount(root, session, { go }));
  mountSettings(root);
  { const dc = root.querySelector('.dcol'); if (dc) { dc.insertAdjacentHTML('beforeend', '<div id="mydata"></div>'); mountMyData(root); } }
  const cw = root.querySelector('#cw'); if (cw) cw.addEventListener('click', async () => { if (await copy(a.address)) toast({ title: 'Address copied', ms: 2000 }); });
}
