import { api } from './api.js?v=8be0a82316';
import { icon, iconTile } from './icons.js?v=8be0a82316';
import { esc } from './format.js?v=8be0a82316';
import * as wallet from './wallet.js?v=8be0a82316';
import { avatarHtml, wireAvatars } from './people.js?v=8be0a82316';

function initials(name, handle) {
  const s = String(name || handle || '').replace(/^@/, '').trim();
  if (!s) return 'D';
  const parts = s.split(/[\s._-]+/).filter(Boolean);
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase().slice(0, 2);
}

function idLabel(u, kind) {
  const list = u && Array.isArray(u.identities) ? u.identities : [];
  const hit = list.find((i) => i && i.kind === kind && i.label != null && String(i.label).trim());
  return hit ? String(hit.label).trim() : '';
}

export async function renderYou(root, session, { go }) {
  const u = (session && session.user) || {};
  const xRaw = idLabel(u, 'x');
  const xAt = xRaw ? '@' + xRaw.replace(/^@/, '') : '';
  const email = idLabel(u, 'email');
  const named = u.name != null ? String(u.name).trim() : '';
  const name = named || xAt || email || 'DOVI member';
  const handle = xAt || email || 'Signed in';
  const prof0 = u.avatarUrl ? { avatarUrl: u.avatarUrl, name } : null;
  root.innerHTML = [
    '<div class="hub stagger">',
    '<section class="profile-hero"><span id="you-av">' + avatarHtml(prof0, name, 'xl') + '</span><div class="grow" style="min-width:0"><b>' + esc(name) + '</b><small>' + esc(handle) + '</small><div class="chips" style="margin:8px 0 0"><span class="chip">Base</span><span class="chip live"><span class="pulse-dot"></span>Verified login</span></div></div></section>',
    '<div class="destgrid">',
    '<button class="dest" data-a="account" type="button">' + iconTile('user') + '<b>Account</b><small>Profile, workspace, security and data.</small></button>',
    '<button class="dest" data-a="passkey" type="button">' + iconTile('key', 'gold') + '<b>Passkeys</b><small>Sign in with your face or fingerprint.</small><span class="meta"><span class="chip soon" id="pkst">Add</span></span></button>',
    '<button class="dest" data-a="invite" type="button">' + iconTile('users', 'lilac') + '<b>Invite friends</b><small>Your permanent invite code.</small></button>',
    '<button class="dest" data-a="giveaways" type="button">' + iconTile('star', 'gold') + '<b>Giveaways</b><small>Pick winners from an X post.</small></button>',
    '<button class="dest" data-a="agent" type="button">' + iconTile('spark', 'blue') + '<b>Ask DOVI</b><small>Plain words in, exact preview out.</small></button>',
    '<a class="dest" href="/help">' + iconTile('globe', 'ink') + '<b>Help and safety</b><small>Fees, limits, recovery and support.</small></a>',
    '</div>',
    '<div class="split">',
    '<div><h2 class="sec">Security</h2><div class="listcard">',
    '<button class="hrow" data-a="passkey" type="button">' + iconTile('key', 'gold') + '<span class="grow"><b>Passkey</b><small>Faster than an email code, tied to this device.</small></span><span class="end" id="pkrow">Add</span></button>',
    '<button class="hrow" data-a="account" type="button">' + iconTile('shield', 'blue') + '<span class="grow"><b>Login methods</b><small id="ylogin">Email and X, linked to one account.</small></span><span class="end">' + icon('up', 16) + '</span></button>',
    '<button class="hrow" data-a="account" type="button">' + iconTile('refresh') + '<span class="grow"><b>Recovery</b><small>Move this account to a new login, with a cancel window.</small></span><span class="end">' + icon('up', 16) + '</span></button>',
    '</div>',
    '<h2 class="sec">Data and support</h2><div class="listcard"><button class="hrow" data-a="mydata" type="button">' + iconTile('doc', 'ink') + '<span class="grow"><b>Download my data</b><small>Everything DOVI holds about you, in one file.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="report" type="button">' + iconTile('shield', 'red') + '<span class="grow"><b>Report a problem or scam</b><small>Tell the DOVI team what happened.</small></span><span class="end">' + icon('up', 16) + '</span></button><a class="hrow" href="/privacy">' + iconTile('shield') + '<span class="grow"><b>Privacy policy</b><small>What we store and why.</small></span></a><a class="hrow" href="/terms">' + iconTile('doc', 'gold') + '<span class="grow"><b>Terms of service</b><small>The rules of the road.</small></span></a></div>',
    '</div>',
    '<div class="side"><h2 class="sec">App</h2><div class="listcard"><button class="hrow" data-a="push" type="button">' + iconTile('bell', 'gold') + '<span class="grow"><b>Phone notifications</b><small>A tap on your phone when money moves. Private by default.</small></span><span class="end">' + icon('up', 16) + '</span></button>' +
    '<button class="hrow" data-a="announce" id="you-announce" type="button" hidden>' + iconTile('shield', 'blue') + '<span class="grow"><b>Admin Console</b><small>Live users, announcements with links, holds and health.</small></span><span class="end">' + icon('up', 16) + '</span></button>' + '<button class="hrow" data-a="install" data-install type="button">' + iconTile('globe', 'lilac') + '<span class="grow"><b>Install the DOVI app</b><small>Home screen, full screen, one tap to open.</small></span><span class="end">' + icon('up', 16) + '</span></button></div>',
    '<h2 class="sec">Shortcuts</h2><div class="listcard"><button class="hrow" data-a="statements" type="button">' + iconTile('doc', 'blue') + '<span class="grow"><b>Statements</b><small>Monthly record for any month.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="autopay" type="button">' + iconTile('spark', 'gold') + '<span class="grow"><b>Pay from X</b><small>A tweet becomes a payment.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="links" type="button">' + iconTile('link', 'lilac') + '<span class="grow"><b>Payment links</b><small>Your pay-me link.</small></span><span class="end">' + icon('up', 16) + '</span></button></div><p class="hint" style="text-align:center;margin-top:14px">DOVI on Base. Not a bank deposit.</p><button class="btn ghost block" data-a="signout" type="button">Sign out</button></div>',
    '</div>',
    '</div>'
  ].join('');

  root.addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-a]'); if (!a) return;
    const k = a.dataset.a;
    if (k === 'push') { if (window.dovi && window.dovi.pwa) window.dovi.pwa.openPushSettings(); return; }
    if (k === 'install') return;
    if (k === 'passkey') {
      try {
        const m = await import('./passkey.js?v=8be0a82316');
        await m.addPasskey({ root });
        const n = await m.passkeyCount().catch(() => null);
        if (n != null) { const a = root.querySelector('#pkst'); const b = root.querySelector('#pkrow'); if (a) a.textContent = n ? 'Ready' : 'Add'; if (b) b.textContent = n ? 'Ready' : 'Add'; }
      } catch (e) { toast({ title: 'Could not add passkey', body: errorText(e), tone: 'bad', icon: '!' }); }
      return;
    }
    if (k === 'mydata') {
      const { openMyData } = await import('./mydata.js?v=8be0a82316');
      if (typeof openMyData === 'function') return openMyData(session);
      return go('account');
    }
    if (k === 'report') {
      const { reportSheet } = await import('./more.js?v=8be0a82316');
      return reportSheet();
    }
    if (k === 'signout') { try { await wallet.signOut(); } catch { /* sign out is best effort */ } location.href = '/'; return; }
    return go(k);
  });
  wireAvatars(root);
  api('/api/me/summary').then((sm) => {
    const slot = root.querySelector('#you-av');
    if (slot && sm && sm.profile && sm.profile.avatarUrl) {
      slot.innerHTML = avatarHtml(sm.profile, name, 'xl');
      wireAvatars(slot);
    }
  }).catch(() => {});
  api('/api/me').then((m) => { const a = root.querySelector('#you-announce'); if (a && m && m.admin === true) a.hidden = false; }).catch(() => {});
  import('./passkey.js?v=8be0a82316').then((m) => m.passkeyCount()).then((n) => { const a = root.querySelector('#pkst'); const b = root.querySelector('#pkrow'); if (a) a.textContent = n ? 'Ready' : 'Add'; if (b) b.textContent = n ? 'Ready' : 'Add'; }).catch(() => {});
  api('/api/public/cdp-config').then((c) => {
    const el = root.querySelector('#ylogin');
    if (!el || !root.isConnected || !c) return;
    const parts = ['Email'];
    if (c.googleClientId) parts.push('Google');
    if (c.xAuth) parts.push('X');
    const list = parts.length < 2 ? parts[0] : parts.length === 2 ? parts[0] + ' and ' + parts[1] : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
    el.textContent = list + ', linked to one account.';
  }).catch(() => {});
}
