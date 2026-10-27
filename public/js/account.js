import { api } from './api.js?v=dev';
import * as wallet from './wallet.js?v=dev';
import { esc, usd, fmtDateTime, timeAgo } from './format.js?v=dev';
import { sheet, copy, toast, errorText, logo } from './ui.js?v=dev';
import { avatarHtml, wireAvatars, fmtCount } from './people.js?v=dev';
import { reportSheet } from './more.js?v=dev';

const NAMES = { x: 'X', email: 'Email', google: 'Google', telegram: 'Telegram' };
const KL = { claim_funded: 'Sent to', claim_sent: 'Claimed by', claim_returned: 'Taken back from', claim_expired: 'Expired, sent to', claim_received: 'Received', send: 'Sent to', receive: 'Received', withdraw: 'Withdrew to' };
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
  b.innerHTML = avatarHtml(a.sm && a.sm.profile, a.display, 'sm'); wireAvatars(b);
}

function meter(label, used, cap) {
  const u = Number(used); const c = Number(cap) || 1; const pct = Math.min(100, Math.round((u / c) * 100));
  return '<div class="meter"><div class="mh"><span>' + esc(label) + '</span><b>' + esc(usd(used)) + ' of ' + esc(usd(cap)) + '</b></div><div class="bar" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + pct + '%"></i></div></div>';
}

function identityRows(a) {
  const have = new Set(a.ids.map((i) => i.kind));
  const rows = a.ids.map((i) => '<div class="lrow"><span class="lic">' + logo(ICON[i.kind] || 'mail', 'lg') + '</span><div class="lb"><b>' + esc(NAMES[i.kind] || i.kind) + '</b><small>' + esc(i.label) + '</small></div><span class="status done">Linked</span></div>');
  if (!have.has('x')) rows.push('<div class="lrow"><span class="lic">' + logo('x', 'lg') + '</span><div class="lb"><b>X</b><small>Link it so people can pay your @handle</small></div>' + (a.xReady ? '<a class="btn sm mint" id="lx" href="/api/auth/x/start?return=%2Fapp%23account">Link X</a>' : '<span class="status draft">Coming soon</span>') + '</div>');
  if (!a.ids.some((i) => i.kind === 'email' || i.kind === 'google')) rows.push('<div class="lrow"><span class="lic">' + logo('mail', 'lg') + '</span><div class="lb"><b>Email</b><small>Add an email for recovery and receipts</small></div><span class="status draft">Coming soon</span></div>');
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
  return '<div class="ph-card">' + avatarHtml(a.sm && a.sm.profile, a.display, 'xl') + '<div class="ph-b"><div class="ph-n">' + esc(a.display) + '</div>' + (a.handle ? '<div class="ph-h">' + esc(a.handle) + '</div>' : '<div class="ph-h">' + esc((a.email && a.email.label) || '') + '</div>') + '<div class="ph-c"><span class="chip ' + (a.testnet ? 'test' : 'live') + '">' + esc(a.net) + (a.testnet ? ', test network' : '') + '</span>' + followers + (a.sm && a.sm.memberSince ? '<span class="chip">Joined ' + esc(fmtDateTime(a.sm.memberSince).replace(/, \d{1,2}:\d{2}.*$/, '')) + '</span>' : '') + '</div></div></div>';
}

function walletCard(a, session) {
  const addr = a.address || (session && session.address) || '';
  return '<div class="card wal"><div class="lrow"><span class="lic">' + logo('base', 'lg') + '</span><div class="lb"><b>Your wallet on ' + esc(a.net) + '</b><small class="mono">' + esc(addr.slice(0, 10) + '…' + addr.slice(-8)) + '</small></div><button class="btn sm ghost" id="cw" type="button">Copy</button></div>' + (a.explorer ? '<a class="note" target="_blank" rel="noopener" href="' + esc(a.explorer + addr) + '">View on the block explorer</a>' : '') + '</div>';
}

async function signOutNow() { await wallet.signOut(); location.href = '/'; }

export async function openAccountSheet(session, { go }) {
  const s = sheet('<div class="rv"><div class="skeleton" style="height:300px"></div></div>', { label: 'Your account', cls: 'rvback acct' });
  let a;
  try { a = await loadAccount(); } catch (e) { s.set('<div class="rv"><h2>Account</h2><p class="err">' + esc(errorText(e)) + '</p></div>'); return; }
  setTopAvatar(a);
  const lim = a.sm && a.sm.limits;
  s.set('<div class="rv">' + profileHead(a) + statTiles(a.sm) + (lim ? '<div class="card">' + meter('Sent today', lim.spentTodayMicro, lim.perDayMicro) + '<p class="note">Beta limits: ' + esc(usd(lim.perClaimMicro)) + ' per payment, ' + esc(usd(lim.perDayMicro)) + ' a day.</p></div>' : '') + '<h3 class="mini">Linked accounts</h3><div class="card llist">' + identityRows(a) + '</div>' + walletCard(a, session) + '<div class="rv-actions"><button class="btn block mint" id="dash" type="button">Open your dashboard</button><div class="two"><a class="btn ghost" href="/notifications">Notifications</a><a class="btn ghost" href="/help">Help</a></div><button class="btn block ghost" id="rep" type="button">Report a problem</button><button class="btn block danger" id="so" type="button">Sign out</button></div></div>');
  wireAvatars(s.el);
  s.el.querySelector('#dash').addEventListener('click', () => { s.close(); go('account'); });
  s.el.querySelector('#rep').addEventListener('click', () => { s.close(); reportSheet(); });
  s.el.querySelector('#so').addEventListener('click', signOutNow);
  const cw = s.el.querySelector('#cw'); if (cw) cw.addEventListener('click', async () => { if (await copy(a.address)) toast({ title: 'Address copied', ms: 2000 }); });
}

export async function renderAccount(root, session, { go }) {
  root.innerHTML = '<div class="skeleton" style="height:140px"></div><div class="skeleton" style="height:200px;margin-top:14px"></div>';
  let a;
  try { a = await loadAccount(); } catch (e) { root.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; return; }
  setTopAvatar(a);
  const lim = a.sm && a.sm.limits; const st = a.sm && a.sm.stats;
  const act = await api('/api/activity?limit=4').catch(() => ({ activity: [] }));
  root.innerHTML = '<section class="dash"><div class="dcol">' + profileHead(a) + statTiles(a.sm) + (st ? '<div class="card"><div class="rows"><div class="r"><span>DOVI fees paid</span><b>' + esc(usd(st.feesPaid.micro)) + '</b></div><div class="r"><span>Payments claimed by others</span><b>' + esc(String(st.claimed.n)) + '</b></div><div class="r"><span>Direct sends to DOVI users</span><b>' + esc(String(st.directSent.n)) + '</b></div></div></div>' : '') + '<h2 class="sec">Recent <a href="#activity">See all</a></h2><div class="list">' + (act.activity.length ? act.activity.map((x) => '<div class="item"><div class="ico" aria-hidden="true">•</div><div class="mid"><div class="t">' + esc(KL[x.kind] || x.kind.replace(/_/g, ' ')) + (x.counterparty ? ' ' + esc(x.counterparty) : '') + '</div><div class="d">' + esc(fmtDateTime(x.createdAt)) + ', ' + esc(timeAgo(x.createdAt)) + '</div></div><div class="amt">' + esc(usd(x.amountMicro)) + '</div></div>').join('') : '<div class="empty"><h3>No activity yet</h3></div>') + '</div></div><div class="dcol"><h2 class="sec">Linked accounts</h2><div class="card llist">' + identityRows(a) + '</div><div class="note" style="margin:8px 4px 16px">Sign in with email or X, then link the other one any time. A payment to an X handle can only be claimed by the account that has proven that handle.</div>' + (lim ? '<h2 class="sec">Limits</h2><div class="card">' + meter('Sent today', lim.spentTodayMicro, lim.perDayMicro) + '<div class="rows" style="margin-top:10px"><div class="r"><span>Per payment</span><b>' + esc(usd(lim.perClaimMicro)) + '</b></div><div class="r"><span>Minimum</span><b>' + esc(usd(lim.minMicro)) + '</b></div><div class="r"><span>DOVI fee on a claim</span><b>' + esc((lim.feeBps / 100).toFixed(2).replace(/\.00$/, '')) + '%, min ' + esc(usd(lim.feeMinMicro)) + '</b></div></div></div>' : '') + '<h2 class="sec">Wallet</h2>' + walletCard(a, session) + '<h2 class="sec">Account</h2><div class="rv-actions"><div class="two"><a class="btn ghost" href="/notifications">Notifications</a><a class="btn ghost" href="/help">Help</a></div><button class="btn block ghost" id="rep" type="button">Report a problem</button><button class="btn block danger" id="so" type="button">Sign out</button></div></div></section>';
  wireAvatars(root);
  root.querySelector('#rep').addEventListener('click', reportSheet);
  root.querySelector('#so').addEventListener('click', signOutNow);
  const cw = root.querySelector('#cw'); if (cw) cw.addEventListener('click', async () => { if (await copy(a.address)) toast({ title: 'Address copied', ms: 2000 }); });
}
