import { api } from './api.js?v=8be0a82316';
import * as wallet from './wallet.js?v=8be0a82316';
import { esc } from './format.js?v=8be0a82316';
import { icon, iconTile } from './icons.js?v=8be0a82316';
import { sheet, busy, errorText, toast } from './ui.js?v=8be0a82316';
import { avatarHtml, wireAvatars } from './people.js?v=8be0a82316';

/* The bar holds five things, so everything else lives here.

   It is grouped by what someone is trying to do rather than by module: money in and out, the
   business tools, their own profile and security, then support. A menu that only listed screens in
   menu order would be a dump; this is ordered by intent. Nothing is more than one tap deep. */

export const GROUPS = [
  {
    key: 'money',
    title: 'Move money',
    rows: [
      ['activity', 'clock', 'Activity', 'Every payment in and out, with receipts.'],
      ['pots', 'wallet', 'Pots', 'Set money aside without moving it out.'],
      ['borrow', 'bank', 'Borrow', 'Where the stocks you hold can be collateral.'],
      ['cards', 'money', 'Card', 'Spend from your balance.'],
      ['withdraw', 'bank', 'Withdraw', 'Out to a wallet address.'],
    ],
  },
  {
    key: 'business',
    title: 'Business',
    rows: [
      ['business', 'business', 'Business tools', 'Payroll, invoices, pots and the books.'],
      ['payroll', 'users', 'Payroll', 'Pay many bank accounts from one approval.'],
      ['invoices', 'doc', 'Invoices', 'Bill a client, get paid in USDC or naira.'],
      ['batch', 'users', 'Pay many people', 'A list, one confirmation.'],
      ['links', 'link', 'Payment links', 'Your pay-me link, ready to paste.'],
      ['statements', 'doc', 'Statements', 'Monthly record for any month.'],
      ['autopay', 'spark', 'Pay from X', 'A tweet becomes a payment.'],
      ['keys', 'key', 'Agent keys', 'For developers and agents.'],
    ],
  },
  {
    key: 'you',
    title: 'You',
    rows: [
      ['you', 'user', 'Your profile', 'Name, handles and what you show.'],
      ['account', 'shield', 'Account and security', 'Logins, limits, workspace and data.'],
      ['invite', 'star', 'Invite friends', 'Your permanent invite code.'],
      ['giveaways', 'star', 'Giveaways', 'Pick winners from an X post.'],
      ['agent', 'spark', 'Ask DOVI', 'Plain words in, exact preview out.'],
      ['mydata', 'doc', 'Download my data', 'Everything DOVI holds about you.'],
    ],
  },
];

function row(a, ic, title, sub) {
  return '<button class="hrow" type="button" data-go="' + esc(a) + '">' + iconTile(ic) + '<span class="grow"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></span><span class="end">' + icon('up', 16) + '</span></button>';
}

export async function renderMore(root, session, { go }) {
  let me = null;
  try { me = await api('/api/me'); } catch { me = null; }
  const u = (me && me.user) || (session && session.user) || {};
  const ids = u.identities || [];
  const hasX = ids.some((i) => i.kind === 'x');
  const x = ids.find((i) => i.kind === 'x');
  const email = ids.find((i) => i.kind === 'email' || i.kind === 'google');
  const who = x ? '@' + String(x.label).replace(/^@/, '') : (email ? email.label : 'Your account');
  const display = (u.name && String(u.name).trim()) || who;
  const prof0 = u.avatarUrl ? { avatarUrl: u.avatarUrl, name: display } : null;

  root.innerHTML = [
    '<div class="page more">',
    '<section class="hero-card hero-card--pro mr-hero" aria-label="Your account">',
    '<div class="hc-aurora" aria-hidden="true"></div>',
    '<div class="mr-top"><span id="mr-av">' + avatarHtml(prof0, display, 'lg') + '</span><div class="mr-who"><b>' + esc(display) + '</b><small>' + esc(who) + '</small><div class="chips" style="margin:6px 0 0"><span class="chip live sm"><span class="pulse-dot"></span>Base</span></div></div><button class="btn sm mint" type="button" data-go="you">Profile</button></div>',
    '<div class="mr-quick">',
    '<button class="hc-pill" type="button" data-go="activity"><span class="hc-pk">History</span><b class="hc-pv">Activity</b></button>',
    '<button class="hc-pill" type="button" data-go="links"><span class="hc-pk">Get paid</span><b class="hc-pv">Pay links</b></button>',
    '<button class="hc-pill" type="button" data-go="invite"><span class="hc-pk">Referrals</span><b class="hc-pv">Invite</b></button>',
    '<button class="hc-pill" type="button" data-go="agent"><span class="hc-pk">Assistant</span><b class="hc-pv">Ask DOVI</b></button>',
    '</div>',
    '</section>',
    (me && me.admin === true ? '<section aria-label="Admin"><h2 class="sec">Admin</h2><div class="listcard">' + row('announce', 'shield', 'Admin Console', 'Active users today, announcements with links, holds and health.') + '</div></section>' : ''),
    GROUPS.map((g) => '<section aria-label="' + esc(g.title) + '"><h2 class="sec">' + esc(g.title) + '</h2><div class="listcard">' + g.rows.map((r) => row(...r)).join('') + '</div></section>').join(''),
    '<section aria-label="Help"><h2 class="sec">Help and app</h2><div class="listcard">',
    '<a class="hrow" href="/notifications">' + iconTile('bell') + '<span class="grow"><b>Notifications</b><small>Everything that happened, newest first.</small></span><span class="end">' + icon('up', 16) + '</span></a>',
    '<a class="hrow" href="/help">' + iconTile('globe') + '<span class="grow"><b>Help and safety</b><small>Fees, limits, recovery and support.</small></span><span class="end">' + icon('up', 16) + '</span></a>',
    '<a class="hrow" href="/developers">' + iconTile('key') + '<span class="grow"><b>Developers</b><small>Keys, webhooks and the API.</small></span><span class="end">' + icon('up', 16) + '</span></a>',
    '<button class="hrow" type="button" id="mr-push">' + iconTile('bell') + '<span class="grow"><b>Phone notifications</b><small>A tap on your phone when money moves.</small></span><span class="end">' + icon('up', 16) + '</span></button>',
    '<button class="hrow" type="button" id="mr-install">' + iconTile('globe') + '<span class="grow"><b>Install the DOVI app</b><small>Home screen, full screen, one tap.</small></span><span class="end">' + icon('up', 16) + '</span></button>',
    '<button class="hrow" type="button" id="mr-rep">' + iconTile('shield') + '<span class="grow"><b>Report a problem</b><small>Scams, bugs and anything odd.</small></span><span class="end">' + icon('up', 16) + '</span></button>',
    '<a class="hrow" href="/terms">' + iconTile('doc') + '<span class="grow"><b>Terms</b><small>The rules of the road.</small></span><span class="end">' + icon('up', 16) + '</span></a>',
    '<a class="hrow" href="/privacy">' + iconTile('shield') + '<span class="grow"><b>Privacy</b><small>What we store and why.</small></span><span class="end">' + icon('up', 16) + '</span></a>',
    '</div></section>',
    (hasX ? '' : '<a class="btn block ghost" href="/api/auth/x/start?return=/app%23more">Connect your X account</a><p class="note" style="text-align:center">Connect X so people can send to your handle.</p>'),
    '<button class="btn block ghost" id="mr-out" type="button" style="margin-top:14px">Sign out</button>',
    '<p class="note" style="text-align:center;margin-top:12px">DOVI is in beta with low limits. Balances are not insured deposits.</p>',
    '</div>',
  ].join('');

  wireAvatars(root);
  api('/api/me/summary').then((sm) => {
    const slot = root.querySelector('#mr-av');
    if (slot && sm && sm.profile && sm.profile.avatarUrl) {
      slot.innerHTML = avatarHtml(sm.profile, display, 'lg');
      wireAvatars(slot);
    }
  }).catch(() => {});
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-go]');
    if (b) return go(b.dataset.go);
    if (ev.target.closest('#mr-push')) { if (window.dovi && window.dovi.pwa) window.dovi.pwa.openPushSettings(); return; }
    if (ev.target.closest('#mr-install')) { if (window.dovi && window.dovi.pwa && window.dovi.pwa.openInstall) window.dovi.pwa.openInstall({ manual: true }); else toast({ title: 'Use your browser menu', body: 'Add DOVI to your home screen from the share sheet.', icon: 'i' }); return; }
    if (ev.target.closest('#mr-rep')) return reportSheet();
    if (ev.target.closest('#mr-out')) { wallet.signOut().then(() => { location.href = '/'; }); }
  });
  void session;
}

export function reportSheet() {
  const s = sheet('<h2>Report</h2><p class="hint">Tell us what happened. We read every report.</p><form id="rf" novalidate><label class="field" for="rs">Subject</label><input class="input" id="rs" maxlength="120" placeholder="Someone is pretending to be me"><label class="field" for="rd">What happened</label><textarea class="input" id="rd" rows="5" maxlength="2000" style="padding:12px 16px"></textarea><div id="rm" class="err" role="alert" hidden></div><button class="btn block mint" style="margin-top:14px" type="submit">Send report</button></form>', { label: 'Report' });
  const f = s.el.querySelector('#rf'); const rm = s.el.querySelector('#rm');
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); rm.hidden = true;
    try { await busy(f.querySelector('button'), () => api('/api/report', { method: 'POST', body: { subject: f.querySelector('#rs').value, detail: f.querySelector('#rd').value } })); s.close(); toast({ title: 'Thank you', body: 'Your report was sent.' }); }
    catch (er) { rm.hidden = false; rm.textContent = errorText(er); }
  });
}
