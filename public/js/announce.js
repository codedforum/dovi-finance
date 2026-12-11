// Admin Console: live overview, styled announcements with links, user controls, and system health.
// The server decides who is an admin and guards every route here.
import { api } from './api.js?v=22c82d45fc';
import { esc, timeAgo } from './format.js?v=22c82d45fc';
import { toast, sheet } from './ui.js?v=22c82d45fc';
import { confetti } from './fx.js?v=22c82d45fc';

const MAX = 200;
const LINK_PRESETS = [
  { label: 'Invite friends', url: '/app#invite' },
  { label: 'Buy stocks', url: '/app#stocks' },
  { label: 'Naira rate', url: '/app#naira' },
  { label: 'Add money', url: '/app#money' },
];

function clean(s) { return String(s == null ? '' : s).replace(/[\u2014\u2013\u00b7]/g, ',').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX); }
function when(ts) { const n = Number(ts); return Number.isFinite(n) && n > 0 ? timeAgo(n) : ''; }

function bannerHtml(b) {
  if (!b) return '';
  const tone = b.tone === 'warn' ? 'warn' : 'info';
  const cta = b.linkUrl
    ? '<a class="notice-cta" href="' + esc(b.linkUrl) + '"' + (/^https:\/\//i.test(b.linkUrl) ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + esc(b.linkLabel || 'Open') + '</a>'
    : '';
  return '<div class="notice ann-banner ' + tone + '" role="status"><span class="notice-dot" aria-hidden="true"></span><span class="notice-txt">' + esc(b.text || 'Your message shows here.') + '</span>' + cta + '</div>';
}

export async function renderAnnounce(root, session, { go }) {
  let me;
  try { me = await api('/api/me'); } catch { me = null; }
  if (!me || me.admin !== true) {
    root.innerHTML = '<div class="card ann-denied"><h2>Not available</h2><p class="note">This page is for DOVI admins.</p><p><a class="btn ghost" href="#more">Back to More</a></p></div>';
    return;
  }

  let activeTab = 'overview';
  let ov = null;
  let ann = { users: 0, banner: null, recent: [] };
  let usersList = null;
  let sysData = null;

  root.innerHTML = '<div class="page ann">'
    + '<section class="hero-card hero-card--pro adm-hero" aria-label="Admin Console">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="hc-top"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Admin Console</span><button class="btn sm ghost" id="adm-refresh" type="button" style="color:#f3f1e9;border-color:rgba(243,241,233,.25)">Refresh</button></div>'
    + '<div class="hc-bal" id="adm-hero-num" style="margin:6px 0 2px">--</div>'
    + '<p class="hc-sub" id="adm-hero-sub">Loading live DOVI metrics...</p>'
    + '<div class="hc-pills" id="adm-hero-pills"></div>'
    + '</section>'
    + '<div class="adm-tabs" role="tablist" aria-label="Admin sections">'
    + '<button class="chip on" role="tab" aria-selected="true" data-tab="overview" type="button">Overview</button>'
    + '<button class="chip" role="tab" aria-selected="false" data-tab="announce" type="button">Announcements</button>'
    + '<button class="chip" role="tab" aria-selected="false" data-tab="users" type="button">Users</button>'
    + '<button class="chip" role="tab" aria-selected="false" data-tab="system" type="button">System</button>'
    + '</div>'
    + '<div id="adm-panel"></div>'
    + '</div>';

  const panel = root.querySelector('#adm-panel');

  function paintHero() {
    if (!ov) return;
    root.querySelector('#adm-hero-num').textContent = String(ov.activeToday) + ' active today';
    root.querySelector('#adm-hero-sub').textContent = ov.totalUsers + ' total users, ' + ov.newToday + ' new today' + (ov.ngnRate ? ', $1 = ₦' + Number(ov.ngnRate).toLocaleString('en-US') : '');
    root.querySelector('#adm-hero-pills').innerHTML = [
      '<span class="hc-pill"><span class="hc-pk">24h active</span><b class="hc-pv">' + esc(String(ov.active24h)) + '</b></span>',
      '<span class="hc-pill"><span class="hc-pk">Push enabled</span><b class="hc-pv">' + esc(String(ov.pushSubs)) + '</b></span>',
      '<span class="hc-pill"><span class="hc-pk">Referred</span><b class="hc-pv">' + esc(String(ov.referredUsers)) + '</b></span>',
      '<span class="hc-pill"><span class="hc-pk">Open claims</span><b class="hc-pv">' + esc(String(ov.openClaims)) + '</b></span>',
    ].join('');
  }

  function renderOverview() {
    if (!ov) { panel.innerHTML = '<div class="skeleton" style="height:180px"></div>'; return; }
    const kpis = [
      ['Active today', ov.activeToday, 'Unique logins UTC'],
      ['Active 24h', ov.active24h, 'Rolling 24 hours'],
      ['New today', ov.newToday, ov.new24h + ' in last 24h'],
      ['Total users', ov.totalUsers, ov.heldUsers + ' on hold'],
      ['Activity today', ov.txToday, ov.activeTxToday + ' users transacted'],
      ['Referred', ov.referredUsers, ov.waitlistCount + ' referral codes'],
    ];
    const activeRows = (ov.activeUsersToday || []).map((u) => '<div class="hrow"><span class="grow"><b>' + esc(u.name) + '</b><small>User #' + esc(String(u.id)) + ' ' + (u.held ? '(On hold)' : '') + '</small></span><span class="end"><small>' + esc(when(u.lastSeen)) + '</small></span></div>').join('');
    const refRows = (ov.topReferrers || []).map((r) => '<div class="hrow"><span class="grow"><b>' + esc(r.handle) + '</b><small>Code ' + esc(r.code) + '</small></span><span class="end"><b>' + esc(String(r.referrals)) + '</b></span></div>').join('');
    panel.innerHTML = '<div class="adm-kpis">' + kpis.map(([k, v, sub]) => '<div class="adm-kpi"><small>' + esc(k) + '</small><b>' + esc(String(v)) + '</b><span>' + esc(sub) + '</span></div>').join('') + '</div>'
      + '<section class="card" style="margin-bottom:14px"><h3 class="mini">Quick actions</h3><div class="adm-actions">'
      + '<button class="btn sm mint" type="button" id="qa-reward">Reward users</button>'
      + '<button class="btn sm ghost" type="button" id="qa-announce">Compose announcement</button>'
      + '<button class="btn sm ghost" type="button" id="qa-rate">Push live Naira rate now</button>'
      + '<button class="btn sm ghost" type="button" id="qa-sweep">Sweep expired claims</button>'
      + '</div></section>'
      + '<section class="card" style="margin-bottom:14px"><h3 class="mini">Active users today (' + (ov.activeUsersToday || []).length + ')</h3>' + (activeRows ? '<div class="listcard">' + activeRows + '</div>' : '<p class="note">No active sessions recorded today yet.</p>') + '</section>'
      + '<section class="card"><h3 class="mini">Top referrers</h3>' + (refRows ? '<div class="listcard">' + refRows + '</div>' : '<p class="note">No referred signups yet.</p>') + '</section>';

    function openRewardSheet() {
      const myId = me && me.user ? me.user.id : null;
      const pools = {
        today: { label: 'Active today', rows: (ov.activeUsersToday || []).filter((u) => u.id !== myId && u.target) },
        h24: { label: 'Active last 24h', rows: (ov.activeUsers24h || ov.activeUsersToday || []).filter((u) => u.id !== myId && u.target) },
        newToday: { label: 'New today', rows: (ov.recentSignups || []).filter((u) => u.id !== myId && u.isNewToday && u.target) },
        all: { label: 'All users', rows: (ov.recentSignups || []).filter((u) => u.id !== myId && u.target) },
      };
      let poolKey = 'today';
      const s = sheet('<h2>Reward users in USDC</h2>'
        + '<p class="hint">Pick who to reward and how much each person gets. Opens Pay many people pre-filled for your 1-tap PIN approval.</p>'
        + '<label class="field" for="rw-pool">Audience</label>'
        + '<select class="input" id="rw-pool">'
        + '<option value="today">Active today (' + pools.today.rows.length + ')</option>'
        + '<option value="h24">Active last 24h (' + pools.h24.rows.length + ')</option>'
        + '<option value="newToday">New signups today (' + pools.newToday.rows.length + ')</option>'
        + '<option value="all">All recent users (' + pools.all.rows.length + ')</option>'
        + '</select>'
        + '<label class="field" for="rw-amt">USDC per person</label>'
        + '<div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="rw-amt" inputmode="decimal" value="1" placeholder="1"></div>'
        + '<div class="adm-presets" style="margin-top:8px">'
        + ['0.5', '1', '2', '5'].map((v) => '<button type="button" data-rw-amt="' + v + '">$' + v + '</button>').join('')
        + '</div>'
        + '<label class="field" for="rw-title">Reward title (optional)</label>'
        + '<input class="input" id="rw-title" maxlength="80" value="Active users reward">'
        + '<div id="rw-list" style="margin-top:12px;max-height:220px;overflow:auto"></div>'
        + '<p class="note" id="rw-sum" style="margin-top:10px;font-weight:600"></p>'
        + '<div class="ann-acts"><button class="btn mint" type="button" id="rw-go">Continue to Pay many people</button><button class="btn ghost" type="button" id="rw-no">Cancel</button></div>', { label: 'Reward users' });

      const sel = s.el.querySelector('#rw-pool');
      const amtEl = s.el.querySelector('#rw-amt');
      const titleEl = s.el.querySelector('#rw-title');
      const listEl = s.el.querySelector('#rw-list');
      const sumEl = s.el.querySelector('#rw-sum');
      const goBtn = s.el.querySelector('#rw-go');

      function updateSum() {
        const amt = Number(String(amtEl.value || '').replace(/^\$/, '').trim());
        const checked = Array.from(listEl.querySelectorAll('input[type=checkbox]:checked'));
        const okAmt = Number.isFinite(amt) && amt > 0;
        const total = okAmt ? (checked.length * amt).toFixed(2) : '0.00';
        sumEl.textContent = checked.length + (checked.length === 1 ? ' recipient' : ' recipients') + ' x $' + (okAmt ? amt.toFixed(2) : '0.00') + ' = $' + total + ' USDC';
        goBtn.disabled = !checked.length || !okAmt;
      }

      function paintPool() {
        const rows = (pools[poolKey] || pools.today).rows;
        if (!rows.length) {
          listEl.innerHTML = '<p class="note">No payable users in this group.</p>';
          updateSum();
          return;
        }
        listEl.innerHTML = '<div class="listcard">' + rows.map((u) => '<label class="hrow" style="cursor:pointer"><input type="checkbox" checked data-target="' + esc(u.target) + '" style="margin-right:10px"><span class="grow"><b>' + esc(u.name) + '</b><small>' + esc(u.target) + '</small></span></label>').join('') + '</div>';
        listEl.querySelectorAll('input[type=checkbox]').forEach((cb) => cb.addEventListener('change', updateSum));
        updateSum();
      }

      sel.addEventListener('change', () => { poolKey = sel.value; titleEl.value = (pools[poolKey].label || 'Users') + ' reward'; paintPool(); });
      amtEl.addEventListener('input', updateSum);
      s.el.querySelectorAll('[data-rw-amt]').forEach((b) => b.addEventListener('click', () => { amtEl.value = b.dataset.rwAmt; updateSum(); }));
      s.el.querySelector('#rw-no').addEventListener('click', () => s.close());
      goBtn.addEventListener('click', () => {
        const amt = String(amtEl.value || '').replace(/^\$/, '').trim();
        const targets = Array.from(listEl.querySelectorAll('input[type=checkbox]:checked')).map((cb) => cb.dataset.target);
        if (!targets.length || !amt) return;
        const lines = targets.map((t) => t + ' ' + amt);
        try {
          sessionStorage.setItem('dovi.batchlines', lines.join('\n'));
          if (titleEl.value.trim()) sessionStorage.setItem('dovi.batchtitle', titleEl.value.trim());
        } catch { /* ignore */ }
        s.close();
        if (go) go('batch'); else location.hash = '#batch';
      });
      paintPool();
    }

    panel.querySelector('#qa-reward').addEventListener('click', openRewardSheet);
    panel.querySelector('#qa-announce').addEventListener('click', () => switchTab('announce'));
    panel.querySelector('#qa-rate').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sending...';
      try {
        const r = await api('/api/admin/rate-push', { method: 'POST', body: {} });
        confetti(24);
        toast({ title: 'Naira rate push sent', body: (r.notified != null ? r.notified : r.sent || 0) + ' users notified.', icon: '✓' });
      } catch (e) { toast({ title: 'Rate push failed', body: e.message, tone: 'bad', icon: '!' }); }
      finally { btn.disabled = false; btn.textContent = 'Push live Naira rate now'; }
    });
    panel.querySelector('#qa-sweep').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sweeping...';
      try {
        const r = await api('/api/admin/sweep', { method: 'POST', body: {} });
        toast({ title: 'Sweep finished', body: 'Checked open claims' + (r && r.swept != null ? ' (' + r.swept + ' swept).' : '.'), icon: '✓' });
        await loadOverview();
      } catch (e) { toast({ title: 'Sweep failed', body: e.message, tone: 'bad', icon: '!' }); }
      finally { btn.disabled = false; btn.textContent = 'Sweep expired claims'; }
    });
  }

  function renderAnnounceTab() {
    panel.innerHTML = [
      '<section class="card ann-live" id="ann-live"><h3 class="mini">Live banner</h3></section>',
      '<section class="card ann-form">',
      '<h3 class="mini">Compose styled announcement</h3>',
      '<label class="field" for="ann-text">Message</label>',
      '<textarea class="input ann-text" id="ann-text" rows="3" maxlength="' + MAX + '" placeholder="What should everyone know?" aria-describedby="ann-count"></textarea>',
      '<div class="ann-count" id="ann-count" aria-live="polite">0 / ' + MAX + '</div>',
      '<div class="adm-link-row">',
      '<div><label class="field" for="ann-url">Link URL (optional)</label><input class="input" id="ann-url" type="text" maxlength="240" placeholder="/app#invite or https://..."></div>',
      '<div><label class="field" for="ann-label">Button label</label><input class="input" id="ann-label" type="text" maxlength="32" placeholder="Open"></div>',
      '</div>',
      '<div class="adm-presets">' + LINK_PRESETS.map((p) => '<button type="button" data-preset-url="' + esc(p.url) + '" data-preset-label="' + esc(p.label) + '">+ ' + esc(p.label) + '</button>').join('') + '</div>',
      '<fieldset class="ann-tone"><legend class="field">Tone</legend><div class="seg" role="radiogroup" aria-label="Tone"><label><input type="radio" name="ann-tone" value="info" checked><span>Evergreen Info</span></label><label><input type="radio" name="ann-tone" value="warn"><span>Warning</span></label></div></fieldset>',
      '<label class="field" for="ann-hours">Show for</label>',
      '<select class="input" id="ann-hours"><option value="">Until cleared</option>' + [1, 6, 12, 24, 48, 72, 168, 336].map((h) => '<option value="' + h + '">' + (h < 24 ? h + (h === 1 ? ' hour' : ' hours') : (h / 24) + (h === 24 ? ' day' : ' days')) + '</option>').join('') + '<option value="custom">Custom hours</option></select>',
      '<input class="input ann-custom" id="ann-custom" type="number" inputmode="numeric" min="1" max="336" step="1" placeholder="Hours, 1 to 336" hidden aria-label="Custom hours">',
      '<label class="swrow ann-notify"><span><b>Also notify users</b><small>Adds it to their notification drawer and sends a push to phones. Tapping opens your link if set.</small></span><input type="checkbox" role="switch" id="ann-notify"></label>',
      '<h3 class="mini" style="margin-top:16px">Live preview</h3>',
      '<p class="note ann-pl">Banner at the top of the app</p><div id="ann-pb-wrap"></div>',
      '<p class="note ann-pl">Notification drawer and phone push</p><div class="list ann-drawer" id="ann-pd"></div>',
      '<div class="ann-acts"><button class="btn mint" type="button" id="ann-send">Send announcement</button></div>',
      '<p class="err" id="ann-err" hidden></p>',
      '</section>',
      '<section class="card ann-recent" id="ann-recent"><h3 class="mini">Recent announcements</h3></section>',
    ].join('');

    const $ = (id) => panel.querySelector('#' + id);
    const text = $('ann-text');
    const urlEl = $('ann-url');
    const labelEl = $('ann-label');
    const tone = () => (panel.querySelector('input[name=ann-tone]:checked') || {}).value || 'info';
    const hours = () => {
      const v = $('ann-hours').value;
      if (!v) return null;
      const n = v === 'custom' ? Number($('ann-custom').value) : Number(v);
      return Number.isInteger(n) && n >= 1 && n <= 336 ? n : NaN;
    };
    const err = (msg) => { const e = $('ann-err'); e.hidden = !msg; e.textContent = msg || ''; };

    function paintPreview() {
      const t = clean(text.value);
      const u = urlEl.value.trim();
      const l = labelEl.value.trim() || 'Open';
      $('ann-count').textContent = text.value.length + ' / ' + MAX + (text.value.length >= MAX ? ', limit reached' : '');
      $('ann-count').classList.toggle('full', text.value.length >= MAX);
      $('ann-pb-wrap').innerHTML = bannerHtml({ text: t || 'Your message shows here.', tone: tone(), linkUrl: u || null, linkLabel: l });
      const notify = $('ann-notify').checked;
      $('ann-pd').innerHTML = '<div class="item unread' + (notify ? '' : ' off') + '"><div class="ico" aria-hidden="true">📣</div><div class="mid"><div class="t">News from DOVI</div><div class="d">' + esc(t || 'Your message shows here.') + '</div><div class="d">' + (u ? 'Opens ' + esc(l) + ' (' + esc(u) + ')' : 'just now') + '</div></div></div>'
        + '<div class="ann-push' + (notify ? '' : ' off') + '" aria-label="Phone push preview"><b>News from DOVI</b><span>' + esc(t || 'Open DOVI to see the details.') + '</span></div>'
        + (notify ? '' : '<p class="note">"Also notify users" is off, so only the banner shows.</p>');
    }

    function paintLive() {
      const b = ann.banner;
      $('ann-live').innerHTML = '<h3 class="mini">Live banner</h3>' + (b
        ? bannerHtml(b) + '<button class="btn ghost ann-clear" type="button" id="ann-clear" style="margin-top:10px">Clear banner</button>'
        : '<p class="note">No banner is showing right now.</p>');
      const c = $('ann-clear'); if (c) c.addEventListener('click', confirmClear);
    }

    function paintRecent() {
      const list = ann.recent || [];
      $('ann-recent').innerHTML = '<h3 class="mini">Recent announcements</h3>' + (list.length
        ? '<div class="listcard ann-list">' + list.map((r) => {
          const label = r.kind === 'banner.clear' ? 'Banner cleared' : r.kind === 'announce' ? 'Notification sent' : 'Banner set';
          const extra = r.kind !== 'announce' ? ''
            : r.unfinished ? ': still sending to ' + (r.queued || 0) + ', or interrupted.'
            : ': ' + (r.notified != null ? r.notified : 0) + ' of ' + (r.queued || 0) + ' got it';
          const linkNote = r.linkUrl ? '<small>Link: ' + esc(r.linkLabel || 'Open') + ' (' + esc(r.linkUrl) + ')</small>' : '';
          return '<div class="hrow ann-row"><span class="grow"><b>' + esc(label + extra) + '</b>' + (r.text ? '<small>' + esc(r.text) + '</small>' : '') + linkNote + '<small>' + esc(when(r.at)) + ' by ' + esc(r.who) + '</small></span></div>';
        }).join('') + '</div>'
        : '<p class="note">Nothing sent yet.</p>');
    }

    function confirmSend() {
      err('');
      const t = clean(text.value);
      if (!t) { err('Write a message first.'); text.focus(); return; }
      const h = hours();
      if (Number.isNaN(h)) { err('Enter hours between 1 and 336, or choose "Until cleared".'); return; }
      const u = urlEl.value.trim();
      if (u && !/^(\/app|#|https:\/\/)/i.test(u)) { err('Link must start with https:// or /app#.'); urlEl.focus(); return; }
      const l = labelEl.value.trim() || 'Open';
      const notify = $('ann-notify').checked;
      const audience = notify
        ? 'Banner for everyone in the app, plus a notification for up to ' + ann.users + (ann.users === 1 ? ' user' : ' users') + '.'
        : 'Banner for everyone in the app. No notification is sent.';
      const s = sheet('<h2>Send this announcement?</h2>' + bannerHtml({ text: t, tone: tone(), linkUrl: u || null, linkLabel: l }) + '<p class="note" style="margin-top:10px">' + esc(audience) + (h ? ' Shows for ' + h + (h === 1 ? ' hour.' : ' hours.') : ' Stays until cleared.') + '</p><div class="ann-acts"><button class="btn mint" type="button" data-yes>Send</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Confirm announcement' });
      s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
      s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sending';
        try {
          const r = await api('/api/admin/banner', { method: 'POST', body: { text: t, tone: tone(), hours: h, notify, linkUrl: u || null, linkLabel: u ? l : null } });
          s.close();
          confetti(28);
          toast({ title: 'Announcement is live', body: notify && r.announce ? 'Queued for ' + r.announce.queued + (r.announce.queued === 1 ? ' user.' : ' users.') : 'Banner updated live.', icon: '📣' });
          text.value = ''; urlEl.value = ''; labelEl.value = ''; $('ann-hours').value = ''; $('ann-custom').value = ''; $('ann-custom').hidden = true;
          window.dispatchEvent(new CustomEvent('dovi:banner'));
          paintPreview();
          setTimeout(async () => { await loadAnnounce(); if (activeTab === 'announce') { paintLive(); paintRecent(); } }, 600);
        } catch (e) { btn.disabled = false; btn.textContent = 'Send'; toast({ title: 'Could not send', body: e.message, tone: 'bad', icon: '!' }); }
      });
    }

    function confirmClear() {
      const s = sheet('<h2>Clear the banner?</h2><p class="note">It disappears from everyone\'s app immediately.</p><div class="ann-acts"><button class="btn danger" type="button" data-yes>Clear banner</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Confirm clear' });
      s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
      s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true;
        try {
          await api('/api/admin/banner', { method: 'POST', body: { text: '' } });
          s.close(); toast({ title: 'Banner cleared', icon: '✓' });
          window.dispatchEvent(new CustomEvent('dovi:banner'));
          await loadAnnounce();
          if (activeTab === 'announce') { paintLive(); paintRecent(); }
        } catch (e) { btn.disabled = false; toast({ title: 'Could not clear', body: e.message, tone: 'bad', icon: '!' }); }
      });
    }

    panel.querySelectorAll('[data-preset-url]').forEach((b) => b.addEventListener('click', () => {
      urlEl.value = b.dataset.presetUrl;
      labelEl.value = b.dataset.presetLabel;
      paintPreview(); err('');
    }));
    text.addEventListener('input', () => { if (text.value.length > MAX) text.value = text.value.slice(0, MAX); paintPreview(); err(''); });
    urlEl.addEventListener('input', () => { paintPreview(); err(''); });
    labelEl.addEventListener('input', paintPreview);
    panel.querySelectorAll('input[name=ann-tone]').forEach((r) => r.addEventListener('change', paintPreview));
    $('ann-notify').addEventListener('change', paintPreview);
    $('ann-hours').addEventListener('change', () => { $('ann-custom').hidden = $('ann-hours').value !== 'custom'; err(''); });
    $('ann-send').addEventListener('click', confirmSend);
    paintLive(); paintRecent(); paintPreview();
  }

  function renderUsersTab() {
    panel.innerHTML = '<section class="card"><h3 class="mini">Users directory</h3>'
      + '<div class="adm-search"><input class="input" id="adm-uq" type="search" placeholder="Search by name, @handle, or user ID"><button class="btn sm mint" id="adm-ugo" type="button">Search</button></div>'
      + '<div id="adm-ulist"><div class="skeleton" style="height:120px"></div></div></section>';

    const listEl = panel.querySelector('#adm-ulist');
    const qEl = panel.querySelector('#adm-uq');

    async function searchUsers(q = '') {
      listEl.innerHTML = '<div class="skeleton" style="height:100px"></div>';
      try {
        const r = await api('/api/admin/users?limit=50' + (q ? '&q=' + encodeURIComponent(q) : ''));
        usersList = r.users || [];
        paintUsers();
      } catch (e) { listEl.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
    }

    function paintUsers() {
      if (!usersList || !usersList.length) { listEl.innerHTML = '<p class="note">No users found.</p>'; return; }
      listEl.innerHTML = '<div class="listcard">' + usersList.map((u) => '<div class="hrow">'
        + '<span class="grow"><b>' + esc(u.name || ('user #' + u.id)) + '</b>'
        + '<small>#' + esc(String(u.id)) + ' joined ' + esc(when(u.createdAt)) + (u.holdReason ? ' (' + esc(u.holdReason) + ')' : '') + '</small></span>'
        + '<span class="end" style="display:flex;align-items:center;gap:8px">'
        + '<span class="adm-badge ' + (u.held ? 'bad' : 'ok') + '">' + (u.held ? 'On hold' : 'Active') + '</span>'
        + '<button class="btn sm ghost" type="button" data-hold="' + esc(String(u.id)) + '" data-on="' + (u.held ? '0' : '1') + '">' + (u.held ? 'Release' : 'Hold') + '</button>'
        + '</span></div>').join('') + '</div>';
      listEl.querySelectorAll('[data-hold]').forEach((btn) => btn.addEventListener('click', () => {
        const id = btn.dataset.hold;
        const on = btn.dataset.on === '1';
        const s = sheet('<h2>' + (on ? 'Put user #' + esc(id) + ' on hold?' : 'Release hold on user #' + esc(id) + '?') + '</h2>'
          + (on ? '<label class="field" for="h-why">Reason (optional)</label><input class="input" id="h-why" maxlength="200" placeholder="Suspicious activity or user request">' : '<p class="note">Sending will work again for this user.</p>')
          + '<div class="ann-acts"><button class="btn ' + (on ? 'danger' : 'mint') + '" type="button" data-yes>' + (on ? 'Put on hold' : 'Release hold') + '</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Confirm user hold' });
        s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
        s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
          ev.currentTarget.disabled = true;
          try {
            const reason = on && s.el.querySelector('#h-why') ? s.el.querySelector('#h-why').value.trim() : '';
            await api('/api/admin/users/' + encodeURIComponent(id) + '/hold', { method: 'POST', body: { on, reason } });
            s.close();
            toast({ title: on ? 'User put on hold' : 'Hold released', icon: '✓' });
            searchUsers(qEl.value.trim());
            loadOverview();
          } catch (e) { ev.currentTarget.disabled = false; toast({ title: 'Action failed', body: e.message, tone: 'bad', icon: '!' }); }
        });
      }));
    }

    panel.querySelector('#adm-ugo').addEventListener('click', () => searchUsers(qEl.value.trim()));
    qEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') searchUsers(qEl.value.trim()); });
    if (usersList) paintUsers(); else searchUsers('');
  }

  async function renderSystemTab() {
    panel.innerHTML = '<div class="skeleton" style="height:180px"></div>';
    try {
      if (!sysData) {
        const [rails, earnings, claims, waitlist] = await Promise.all([
          api('/api/admin/rails').catch(() => null),
          api('/api/admin/earnings').catch(() => null),
          api('/api/admin/claims').catch(() => null),
          api('/api/admin/waitlist').catch(() => null),
        ]);
        sysData = { rails, earnings, claims, waitlist };
      }
      const { rails, earnings, claims, waitlist } = sysData;
      const railEntries = rails && rails.health ? Object.entries(rails.health) : [];
      const claimList = claims && Array.isArray(claims.claims) ? claims.claims.slice(0, 10) : [];
      const RAIL_LABELS = { rail: 'Active Naira rail', simulated: 'Rail mode', configured: 'Rail configured', banks: 'Nigerian bank list', checkedAt: 'Last checked' };
      panel.innerHTML = '<section class="card" style="margin-bottom:14px"><h3 class="mini">Rails & health</h3>'
        + (railEntries.length ? '<div class="listcard">' + railEntries.map(([k, v]) => {
          const isObj = v !== null && typeof v === 'object';
          let desc;
          if (k === 'checkedAt' && Number.isFinite(Number(v))) desc = when(v) || 'just now';
          else if (k === 'banks' && isObj) desc = (v.cached || 0) + ' banks cached' + (v.fetchedAt ? ', updated ' + when(v.fetchedAt) : '');
          else if (k === 'simulated') desc = v === null ? 'Not active' : (v ? 'Test mode' : 'Live');
          else if (k === 'configured') desc = v ? 'Configured' : 'Not configured';
          else if (v === null || v === undefined) desc = 'Not configured';
          else desc = isObj ? (v.status || v.mode || 'Active') : String(v);
          const bad = (isObj && v.ok === false) || v === false;
          return '<div class="hrow"><span class="grow"><b>' + esc(RAIL_LABELS[k] || k) + '</b><small>' + esc(desc) + '</small></span><span class="adm-badge ' + (bad ? 'bad' : 'ok') + '">' + (bad ? 'Off' : 'OK') + '</span></div>';
        }).join('') + '</div>' : '<p class="note">Rails telemetry ready.</p>')
        + '</section>'
        + '<section class="card" style="margin-bottom:14px"><h3 class="mini">Treasury & waitlist</h3><div class="adm-kpis">'
        + '<div class="adm-kpi"><small>Fees earned</small><b>$' + esc(earnings && earnings.totalMicro ? (Number(earnings.totalMicro) / 1e6).toFixed(2) : '0.00') + '</b><span>All-time fees</span></div>'
        + '<div class="adm-kpi"><small>Open claims</small><b>' + esc(String(claimList.length)) + '</b><span>Pending/funded</span></div>'
        + '<div class="adm-kpi"><small>Waitlist / codes</small><b>' + esc(String(waitlist && waitlist.total != null ? waitlist.total : (ov ? ov.waitlistCount : 0))) + '</b><span>' + esc(String(waitlist && waitlist.referred != null ? waitlist.referred : 0)) + ' referred</span></div>'
        + '</div></section>'
        + '<section class="card"><h3 class="mini">Recent open claims</h3>'
        + (claimList.length ? '<div class="listcard">' + claimList.map((c) => '<div class="hrow"><span class="grow"><b>$' + esc((Number(c.amount_micro || 0) / 1e6).toFixed(2)) + ' to ' + esc(c.recipient_label || 'recipient') + '</b><small>' + esc(c.status || '') + ' ' + esc(when(c.created_at)) + '</small></span></div>').join('') + '</div>' : '<p class="note">No open claims right now.</p>')
        + '</section>';
    } catch (e) {
      panel.innerHTML = '<p class="err">' + esc(e.message) + '</p>';
    }
  }

  function switchTab(tab) {
    activeTab = tab;
    root.querySelectorAll('.adm-tabs [data-tab]').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (tab === 'overview') renderOverview();
    else if (tab === 'announce') renderAnnounceTab();
    else if (tab === 'users') renderUsersTab();
    else if (tab === 'system') renderSystemTab();
  }

  async function loadOverview() {
    try { ov = await api('/api/admin/overview'); paintHero(); if (activeTab === 'overview') renderOverview(); } catch { /* handled on panel */ }
  }
  async function loadAnnounce() {
    try { const r = await api('/api/admin/announce'); ann = { users: r.users || 0, banner: r.banner || null, recent: r.recent || [] }; } catch { /* ignore */ }
  }

  root.querySelectorAll('.adm-tabs [data-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  root.querySelector('#adm-refresh').addEventListener('click', async () => {
    sysData = null; usersList = null;
    await Promise.all([loadOverview(), loadAnnounce()]);
    switchTab(activeTab);
    toast({ title: 'Admin data refreshed', ms: 1800 });
  });

  renderOverview();
  await Promise.all([loadOverview(), loadAnnounce()]);
  if (activeTab === 'overview') renderOverview();
}
