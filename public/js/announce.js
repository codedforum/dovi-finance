// Admin Console: live overview, operator queue, announcements, user tools, and system health.
// The server decides who is an admin and guards every route here.
import { api } from './api.js?v=8be0a82316';
import { esc, timeAgo, usd } from './format.js?v=8be0a82316';
import { copy, toast, sheet } from './ui.js?v=8be0a82316';
import { confetti } from './fx.js?v=8be0a82316';

const MAX = 200;
const DAY = 86400000;
const LINK_PRESETS = [
  { label: 'Invite friends', url: '/app#invite' },
  { label: 'Buy stocks', url: '/app#stocks' },
  { label: 'Naira rate', url: '/app#naira' },
  { label: 'Add money', url: '/app#money' },
];
const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'queue', label: 'Queue' },
  { id: 'announce', label: 'Announce' },
  { id: 'users', label: 'Users' },
  { id: 'system', label: 'System' },
];

function clean(s) { return String(s == null ? '' : s).replace(/[\u2014\u2013\u00b7]/g, ',').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX); }
function when(ts) { const n = Number(ts); return Number.isFinite(n) && n > 0 ? timeAgo(n) : ''; }
/* readyAt is in the future, so timeAgo would always say "just now" */
function until(ts) {
  const left = Number(ts) - Date.now();
  if (!Number.isFinite(left) || left <= 0) return 'any minute now';
  const h = Math.round(left / 3600000);
  if (h < 1) return 'in under an hour';
  if (h < 48) return 'in ' + h + ' ' + plural(h, 'hour');
  const d = Math.round(h / 24);
  return 'in ' + d + ' ' + plural(d, 'day');
}
function plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }
function dueLabel(ts) {
  if (!ts) return '';
  const left = Number(ts) - Date.now();
  const d = Math.max(1, Math.ceil(Math.abs(left) / DAY));
  if (left < 0) return d + ' ' + plural(d, 'day') + ' overdue';
  return d + ' ' + plural(d, 'day') + ' left';
}
function microToInput(m) {
  if (m == null || m === '') return '';
  let n; try { n = BigInt(m); } catch { return ''; }
  const whole = (n / 1000000n).toString();
  const frac = (n % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? whole + '.' + frac : whole;
}
function inputToMicro(v) {
  const s = String(v == null ? '' : v).trim().replace(/^\$/, '');
  if (!s) return null;
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(s)) return NaN;
  const parts = s.split('.');
  const whole = BigInt(parts[0]);
  const frac = BigInt(((parts[1] || '') + '000000').slice(0, 6));
  return (whole * 1000000n + frac).toString();
}

function bannerHtml(b) {
  if (!b) return '';
  const tone = b.tone === 'warn' ? 'warn' : 'info';
  const cta = b.linkUrl
    ? '<a class="notice-cta" href="' + esc(b.linkUrl) + '"' + (/^https:\/\//i.test(b.linkUrl) ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + esc(b.linkLabel || 'Open') + '</a>'
    : '';
  return '<div class="notice ann-banner ' + tone + '" role="status"><span class="notice-dot" aria-hidden="true"></span><span class="notice-txt">' + esc(b.text || 'Your message shows here.') + '</span>' + cta + '</div>';
}

function secHead(title, count, extra) {
  return '<div class="adm-sec-h"><h3 class="mini">' + esc(title) + (count != null ? '<span class="adm-count">' + esc(String(count)) + '</span>' : '') + '</h3>' + (extra || '') + '</div>';
}

function emptyState(title, body) {
  return '<div class="adm-empty"><b>' + esc(title) + '</b><p>' + esc(body) + '</p></div>';
}

export async function renderAnnounce(root, session, { go }) {
  let me;
  try { me = await api('/api/me'); } catch { me = null; }
  if (!me || me.admin !== true) {
    root.innerHTML = '<div class="card ann-denied"><h2>Not available</h2><p class="note">This page is for DOVI admins.</p><p><a class="btn ghost" href="#more">Back to More</a></p></div>';
    return;
  }

  const S = {
    ov: null,
    ann: { users: 0, banner: null, recent: [] },
    queue: { recovery: [], data: [], x: { queued: [], mentions: [] } },
    sys: null,
    users: null,
  };
  let tab = 'overview';

  root.innerHTML = '<div class="page ann adm">'
    + '<section class="hero-card hero-card--pro adm-hero" aria-label="Admin Console">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="hc-top"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Admin console</span>'
    + '<span class="adm-hero-acts"><button class="btn sm ghost adm-hero-btn" id="adm-refresh" type="button">Refresh</button></span></div>'
    + '<div class="adm-hero-num" id="adm-hero-num">--</div>'
    + '<p class="adm-hero-sub" id="adm-hero-sub">Loading live DOVI metrics...</p>'
    + '<div class="hc-pills" id="adm-hero-pills"></div>'
    + '<p class="adm-hero-foot" id="adm-hero-foot"></p>'
    + '</section>'
    + '<div class="seg adm-tabs" role="tablist" aria-label="Admin sections">'
    + TABS.map((t, i) => '<button class="seg-b" role="tab" type="button" id="adm-tab-' + t.id + '" data-tab="' + t.id + '" aria-controls="adm-panel" aria-selected="' + (i === 0 ? 'true' : 'false') + '" tabindex="' + (i === 0 ? '0' : '-1') + '">' + esc(t.label) + '<span class="seg-n" data-count="' + t.id + '" hidden></span></button>').join('')
    + '</div>'
    + '<div id="adm-panel" role="tabpanel" aria-labelledby="adm-tab-overview"></div>'
    + '</div>';

  const panel = root.querySelector('#adm-panel');
  const $ = (sel) => panel.querySelector(sel);
  const tabBtns = () => Array.from(root.querySelectorAll('.adm-tabs [data-tab]'));

  function queueStats() {
    const rec = S.queue.recovery || [];
    const pending = rec.filter((r) => r.status === 'pending').length;
    const waiting = rec.filter((r) => r.status === 'waiting').length;
    const open = (S.queue.data || []).filter((d) => d.status === 'open');
    const overdue = open.filter((d) => d.dueAt && d.dueAt < Date.now()).length;
    const xq = (S.queue.x && S.queue.x.queued ? S.queue.x.queued : []).filter((x) => x.status !== 'sent').length;
    const csp = S.sys && S.sys.csp ? S.sys.csp.length : 0;
    return { pending, waiting, openData: open.length, overdue, xq, csp, total: pending + open.length + xq };
  }

  function attentionRows() {
    const q = queueStats();
    const rows = [];
    if (q.pending) rows.push({ key: 'recovery', title: q.pending + ' ' + plural(q.pending, 'recovery request') + ' to review', meta: 'Someone asked to move an account to a new login. Approve or reject it here.', count: q.pending, tab: 'queue', act: 'Review' });
    if (q.overdue) rows.push({ key: 'data-over', title: q.overdue + ' data ' + plural(q.overdue, 'request') + ' past the 30 day limit', meta: 'Close these first, the person is waiting on a deletion answer', count: q.overdue, tab: 'queue', act: 'Open' });
    else if (q.openData) rows.push({ key: 'data', title: q.openData + ' open data ' + plural(q.openData, 'request'), meta: 'Deletion requests, close them inside 30 days', count: q.openData, tab: 'queue', act: 'Open' });
    if (q.xq) rows.push({ key: 'x', title: q.xq + ' X ' + plural(q.xq, 'reply') + ' not sent yet', meta: 'The poster queued these, mark each one once it is live', count: q.xq, tab: 'queue', act: 'Open' });
    if (S.ov && S.ov.heldUsers) rows.push({ key: 'held', title: S.ov.heldUsers + ' ' + plural(S.ov.heldUsers, 'account') + ' on hold', meta: 'Sending is paused for them until you release the hold', count: S.ov.heldUsers, tab: 'users', act: 'Open' });
    if (S.sys && S.sys.rails && S.sys.rails.health && S.sys.rails.health.configured === false) rows.push({ key: 'rail', title: 'Naira rail is not configured', meta: 'Bills and naira payouts stay off until the keys are set', count: null, tab: 'system', act: 'Check' });
    if (S.ov && S.ov.executor && S.ov.executor.lowGas) rows.push({ key: 'relay-gas', title: 'Gasless relay ETH is low (' + S.ov.executor.eth + ' ETH)', meta: 'Top up the executor wallet on Base so zero-gas claims keep working', count: S.ov.executor.estClaimsLeft != null ? '~' + S.ov.executor.estClaimsLeft : null, tab: 'overview', act: 'Check' });
    if (q.csp && q.csp > 0) rows.push({ key: 'csp', title: q.csp + ' blocked ' + plural(q.csp, 'request') + ' in the content security log', meta: 'A blocked script is a bug or an injection attempt, check the list', count: q.csp, tab: 'system', act: 'Check' });
    return rows;
  }

  function paintHero() {
    const ov = S.ov;
    if (!ov) return;
    root.querySelector('#adm-hero-num').textContent = String(ov.activeToday) + ' active today';
    root.querySelector('#adm-hero-sub').textContent = ov.totalUsers + ' total ' + plural(ov.totalUsers, 'user') + ', ' + ov.newToday + ' new today' + (ov.ngnRate ? ', $1 = \u20a6' + Number(ov.ngnRate).toLocaleString('en-US') : '');
    root.querySelector('#adm-hero-pills').innerHTML = [
      ['Active 24h', ov.active24h],
      ['Push on', ov.pushSubs],
      ['Open claims', ov.openClaims],
      ['On hold', ov.heldUsers],
    ].map(([k, v]) => '<span class="hc-pill"><span class="hc-pk">' + esc(k) + '</span><b class="hc-pv">' + esc(String(v)) + '</b></span>').join('');
    const q = queueStats();
    const foot = root.querySelector('#adm-hero-foot');
    foot.textContent = q.total ? q.total + ' ' + plural(q.total, 'item') + ' waiting in the queue' : 'Queue is clear, nothing waiting on you';
    foot.classList.toggle('is-warn', q.total > 0);
  }

  function paintTabs() {
    const q = queueStats();
    const counts = { overview: 0, queue: q.total, announce: 0, users: 0, system: 0 };
    tabBtns().forEach((b) => {
      const n = counts[b.dataset.tab] || 0;
      const el = b.querySelector('.seg-n');
      if (!el) return;
      el.hidden = !n;
      el.textContent = n > 99 ? '99' : String(n);
    });
  }

  function goTab(next) {
    if (next === tab) return;
    tab = next;
    tabBtns().forEach((b) => {
      const on = b.dataset.tab === next;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', 'adm-tab-' + next);
    render();
  }

  function render() {
    if (tab === 'overview') renderOverview();
    else if (tab === 'queue') renderQueue();
    else if (tab === 'announce') renderAnnounceTab();
    else if (tab === 'users') renderUsersTab();
    else renderSystemTab();
  }

  /* ---------- Overview ---------- */

  function renderOverview() {
    const ov = S.ov;
    if (!ov) { panel.innerHTML = '<div class="skeleton" style="height:180px"></div>'; return; }
    const kpis = [
      ['Active today', ov.activeToday, 'Unique sign-ins, UTC day'],
      ['Active 24h', ov.active24h, 'Rolling 24 hours'],
      ['New today', ov.newToday, ov.new24h + ' in the last 24h'],
      ['Total users', ov.totalUsers, ov.heldUsers + ' on hold'],
      ['Actions today', ov.txToday, ov.activeTxToday + ' ' + plural(ov.activeTxToday, 'user') + ' active'],
      ['Referred', ov.referredUsers, ov.waitlistCount + ' waitlist ' + plural(ov.waitlistCount, 'code')],
    ];
    const attn = attentionRows();
    const activeRows = (ov.activeUsersToday || []).map((u) => '<div class="hrow" data-open-user="' + esc(String(u.id)) + '"><span class="grow"><b>' + esc(u.name) + '</b><small>User #' + esc(String(u.id)) + (u.held ? ', on hold' : '') + '</small></span><span class="end">' + esc(when(u.lastSeen)) + '</span></div>').join('');
    const refRows = (ov.topReferrers || []).map((r) => '<div class="hrow"><span class="grow"><b>' + esc(r.handle) + '</b><small>Code ' + esc(r.code) + '</small></span><span class="end"><b>' + esc(String(r.referrals)) + '</b></span></div>').join('');

    panel.innerHTML = '<div class="adm-kpis">' + kpis.map(([k, v, sub]) => '<div class="adm-kpi"><small>' + esc(k) + '</small><b>' + esc(String(v)) + '</b><span>' + esc(sub) + '</span></div>').join('') + '</div>'
      + '<section class="card adm-attn-card">' + secHead('Needs attention', attn.length || null)
      + (attn.length
        ? '<div class="adm-attn">' + attn.map((r) => '<div class="adm-attn-row"><span class="grow"><b>' + esc(r.title) + '</b><small>' + esc(r.meta) + '</small></span>' + (r.count ? '<span class="adm-attn-n">' + esc(String(r.count)) + '</span>' : '') + '<button class="btn sm ghost" type="button" data-attn="' + esc(r.tab) + '">' + esc(r.act) + '</button></div>').join('') + '</div>'
        : '<div class="adm-clear"><b>All clear</b><span>No recovery requests, data requests, or unsent X replies.</span></div>')
      + '</section>'
      + '<section class="card">' + secHead('Quick actions')
      + '<div class="adm-actions">'
      + '<button class="btn sm mint" type="button" id="qa-reward">Reward users</button>'
      + '<button class="btn sm ghost" type="button" id="qa-announce">Compose announcement</button>'
      + '<button class="btn sm ghost" type="button" id="qa-rate">Push Naira rate</button>'
      + '<button class="btn sm ghost" type="button" id="qa-sweep">Sweep claims</button>'
      + '</div></section>'
      + (ov.executor && ov.executor.address
        ? '<section class="card" id="adm-relay">' + secHead('Gasless relay')
          + '<div class="rows">'
          + '<div class="r"><span>Base ETH</span><b style="' + (ov.executor.lowGas ? 'color:#b42318' : '') + '">'
          + (ov.executor.eth != null ? esc(ov.executor.eth) + ' ETH' : 'Unavailable')
          + (ov.executor.estClaimsLeft != null ? ' (~' + esc(String(ov.executor.estClaimsLeft)) + ' claims left)' : '')
          + '</b></div>'
          + (ov.executor.usdcMicro != null ? '<div class="r"><span>USDC reserve</span><b>' + esc(usd(ov.executor.usdcMicro)) + '</b></div>' : '')
          + '<div class="r"><span>Executor wallet</span><span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">'
          + '<code class="mono" style="font-size:12px">' + esc(ov.executor.address.slice(0, 8) + '...' + ov.executor.address.slice(-6)) + '</code>'
          + '<button class="btn sm ghost" type="button" id="adm-exec-copy">Copy address</button>'
          + '<a class="btn sm ghost" href="https://basescan.org/address/' + encodeURIComponent(ov.executor.address) + '" target="_blank" rel="noopener">Basescan</a>'
          + '</span></div>'
          + '</div>'
          + (ov.executor.lowGas ? '<p class="err" role="alert" style="margin-top:8px">ETH balance is below 0.0002 ETH. Top up this Base address so zero-gas claim fallback stays active.</p>' : '')
          + '</section>'
        : '')
      + '<section class="card">' + secHead('Active users today', (ov.activeUsersToday || []).length)
      + (activeRows ? '<div class="listcard">' + activeRows + '</div>' : '<p class="note">No sign-ins recorded today yet.</p>')
      + '</section>'
      + '<section class="card">' + secHead('Top referrers')
      + (refRows ? '<div class="listcard">' + refRows + '</div>' : '<p class="note">No referred signups yet.</p>')
      + '</section>';

    panel.querySelectorAll('[data-attn]').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.attn)));
    panel.querySelectorAll('[data-open-user]').forEach((row) => row.addEventListener('click', () => openUser(row.dataset.openUser)));
    panel.querySelector('#qa-reward').addEventListener('click', openRewardSheet);
    panel.querySelector('#qa-announce').addEventListener('click', () => goTab('announce'));
    const copyExec = panel.querySelector('#adm-exec-copy');
    if (copyExec && ov.executor && ov.executor.address) {
      copyExec.addEventListener('click', () => copy(ov.executor.address).then(() => toast({ title: 'Executor address copied', icon: '\u2713' })).catch(() => {}));
    }
    panel.querySelector('#qa-rate').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sending...';
      try {
        const r = await api('/api/admin/rate-push', { method: 'POST', body: {} });
        confetti(24);
        toast({ title: 'Naira rate push sent', body: (r.notified != null ? r.notified : r.sent || 0) + ' ' + plural(Number(r.notified != null ? r.notified : r.sent || 0), 'user') + ' notified.', icon: '\u2713' });
      } catch (e) { toast({ title: 'Rate push failed', body: e.message, tone: 'bad', icon: '!' }); }
      finally { btn.disabled = false; btn.textContent = 'Push Naira rate'; }
    });
    panel.querySelector('#qa-sweep').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sweeping...';
      try {
        const r = await api('/api/admin/sweep', { method: 'POST', body: {} });
        toast({ title: 'Sweep finished', body: 'Checked open claims' + (r && r.swept != null ? ' (' + r.swept + ' swept).' : '.'), icon: '\u2713' });
        await loadOverview();
        if (tab === 'overview') renderOverview();
      } catch (e) { toast({ title: 'Sweep failed', body: e.message, tone: 'bad', icon: '!' }); }
      finally { btn.disabled = false; btn.textContent = 'Sweep claims'; }
    });
  }

  function openRewardSheet() {
    const ov = S.ov || {};
    const myId = me && me.user ? me.user.id : null;
    const pools = {
      today: { label: 'Active today', rows: (ov.activeUsersToday || []).filter((u) => u.id !== myId && u.target) },
      h24: { label: 'Active last 24h', rows: (ov.activeUsers24h || ov.activeUsersToday || []).filter((u) => u.id !== myId && u.target) },
      newToday: { label: 'New today', rows: (ov.recentSignups || []).filter((u) => u.id !== myId && u.isNewToday && u.target) },
      all: { label: 'All recent users', rows: (ov.recentSignups || []).filter((u) => u.id !== myId && u.target) },
    };
    let poolKey = 'today';
    const s = sheet('<h2>Reward users in USDC</h2>'
      + '<p class="hint">Pick who to reward and how much each person gets. Opens Pay many people pre-filled for your one tap PIN approval.</p>'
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
      sumEl.textContent = checked.length + ' ' + plural(checked.length, 'recipient') + ' x $' + (okAmt ? amt.toFixed(2) : '0.00') + ' = $' + total + ' USDC';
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

  /* ---------- Queue ---------- */

  function renderQueue() {
    const q = queueStats();
    const recs = S.queue.recovery || [];
    const data = S.queue.data || [];
    const outbox = (S.queue.x && S.queue.x.queued) || [];
    const mentions = (S.queue.x && S.queue.x.mentions) || [];

    const STATUS_WORD = { pending: 'Waiting for review', waiting: 'Waiting window', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', expired: 'Expired' };

    panel.innerHTML = '<section class="card">' + secHead('Account recovery', q.pending || null)
      + (recs.length ? '<div class="adm-q">' + recs.map((r) => {
        return '<div class="adm-q-row" data-rec="' + esc(r.id) + '">'
          + '<span class="grow"><b>' + esc(r.requesterName || 'Someone') + ' asked for ' + esc(r.targetName || 'an account') + '</b>'
          + '<small>' + esc(STATUS_WORD[r.status] || r.status) + (r.readyAt && r.status === 'waiting' ? ', moves ' + esc(until(r.readyAt)) : '') + (r.closedReason ? ', ' + esc(r.closedReason) : '') + '</small>'
          + '<small>Lost login: ' + esc(r.lost || 'unknown') + (r.note ? ', note: ' + esc(r.note) : '') + '</small></span>'
          + '<span class="adm-q-acts">'
          + (r.status === 'pending' ? '<button class="btn sm mint" type="button" data-rec-ok="' + esc(r.id) + '">Approve</button><button class="btn sm ghost" type="button" data-rec-no="' + esc(r.id) + '">Reject</button>' : '')
          + (r.status === 'waiting' ? '<button class="btn sm ghost" type="button" data-rec-no="' + esc(r.id) + '">Reject</button>' : '')
          + '</span></div>';
      }).join('') + '</div>'
        : emptyState('No recovery requests', 'People who lose the login they signed up with can ask from Help. Anything new shows up here for review.'))
      + '</section>'

      + '<section class="card">' + secHead('Data deletion requests', q.openData || null)
      + (data.length ? '<div class="adm-q">' + data.map((d) => {
        const overdue = d.status === 'open' && d.dueAt && d.dueAt < Date.now();
        return '<div class="adm-q-row"><span class="grow"><b>User #' + esc(String(d.userId)) + (d.who ? ' (' + esc(d.who) + ')' : '') + ' asked to delete their data</b>'
          + '<small class="' + (overdue ? 'adm-over' : '') + '">' + esc(d.status === 'open' ? dueLabel(d.dueAt) : 'Closed: ' + d.status) + ', asked ' + esc(when(d.createdAt)) + '</small>'
          + (d.detail ? '<small>Reason: ' + esc(d.detail) + '</small>' : '')
          + (d.note ? '<small>Your note: ' + esc(d.note) + '</small>' : '') + '</span>'
          + '<span class="adm-q-acts">' + (d.status === 'open'
            ? '<button class="btn sm mint" type="button" data-dr-done="' + esc(String(d.id)) + '">Mark done</button><button class="btn sm ghost" type="button" data-dr-no="' + esc(String(d.id)) + '">Decline</button>'
            : '') + '</span></div>';
      }).join('') + '</div>'
        : emptyState('No deletion requests', 'A person can ask for a copy of their data or ask for deletion from the You tab. Nothing is waiting.'))
      + '</section>'

      + '<section class="card">' + secHead('X replies', q.xq || null)
      + (outbox.length ? '<div class="adm-q">' + outbox.map((x) => {
        const sent = x.status === 'sent';
        return '<div class="adm-q-row"><span class="grow"><b>' + esc(String(x.text || '').slice(0, 120)) + '</b><small>' + (sent ? '' : esc(x.status || 'queued') + ', ') + esc(when(x.created_at)) + (x.reply_to ? ', reply to tweet ' + esc(x.reply_to) : '') + '</small></span>'
          + '<span class="adm-q-acts">' + (sent ? '<span class="adm-badge ok">Sent</span>' : '<button class="btn sm ghost" type="button" data-x-sent="' + esc(String(x.id)) + '">Mark sent</button>') + '</span></div>';
      }).join('') + '</div>'
        : emptyState('No replies waiting', 'When someone pays from X, the reply is queued here. Post it from the X account, then mark it sent.'))
      + (mentions.length ? '<details class="adm-det"><summary>Recent X mentions (' + mentions.length + ')</summary><div class="listcard">' + mentions.map((m) => '<div class="hrow"><span class="grow"><b>@' + esc(m.author_handle || 'unknown') + '</b><small>' + esc(m.status || '') + (m.detail ? ', ' + esc(m.detail) : '') + ' ' + esc(when(m.created_at)) + '</small></span></div>').join('') + '</div></details>' : '')
      + '</section>';

    panel.querySelectorAll('[data-rec-ok]').forEach((b) => b.addEventListener('click', () => approveRecovery(b.dataset.recOk)));
    panel.querySelectorAll('[data-rec-no]').forEach((b) => b.addEventListener('click', () => rejectRecovery(b.dataset.recNo)));
    panel.querySelectorAll('[data-dr-done]').forEach((b) => b.addEventListener('click', () => setDataRequest(Number(b.dataset.drDone), 'done')));
    panel.querySelectorAll('[data-dr-no]').forEach((b) => b.addEventListener('click', () => setDataRequest(Number(b.dataset.drNo), 'declined')));
    panel.querySelectorAll('[data-x-sent]').forEach((b) => b.addEventListener('click', () => markXSent(Number(b.dataset.xSent), b)));
  }

  function approveRecovery(id) {
    const r = (S.queue.recovery || []).find((x) => x.id === id) || {};
    const s = sheet('<h2>Approve this recovery?</h2>'
      + '<p class="note">' + esc(r.requesterName || 'The requester') + ' gets the account of ' + esc(r.targetName || 'another user') + '. The move waits about a day, and the owner is told on every channel we have and can cancel until then.</p>'
      + '<label class="swrow"><span><b>Also revoke the lost login</b><small>Signing out every session the person lost access to.</small></span><input type="checkbox" role="switch" id="rec-revoke" checked></label>'
      + '<div class="ann-acts"><button class="btn mint" type="button" data-yes>Approve</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Approve recovery' });
    s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
    s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Approving...';
      try {
        await api('/api/admin/recovery/' + encodeURIComponent(id) + '/approve', { method: 'POST', body: { revokeLost: s.el.querySelector('#rec-revoke').checked } });
        s.close();
        toast({ title: 'Recovery approved', body: 'The move happens after the waiting window.', icon: '\u2713' });
        await loadQueue();
        if (tab === 'queue') renderQueue();
        paintHero();
      } catch (e) { btn.disabled = false; btn.textContent = 'Approve'; toast({ title: 'Could not approve', body: e.message, tone: 'bad', icon: '!' }); }
    });
  }

  function rejectRecovery(id) {
    const s = sheet('<h2>Reject this recovery?</h2>'
      + '<p class="note">The account stays where it is. Write why, it goes in the audit log and the requester is told.</p>'
      + '<label class="field" for="rec-why">Reason</label>'
      + '<input class="input" id="rec-why" maxlength="200" placeholder="Could not verify the person">'
      + '<div class="ann-acts"><button class="btn danger" type="button" data-yes>Reject</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Reject recovery' });
    s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
    s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        await api('/api/admin/recovery/' + encodeURIComponent(id) + '/reject', { method: 'POST', body: { reason: s.el.querySelector('#rec-why').value.trim() || 'rejected' } });
        s.close();
        toast({ title: 'Recovery rejected', icon: '\u2713' });
        await loadQueue();
        if (tab === 'queue') renderQueue();
        paintHero();
      } catch (e) { btn.disabled = false; toast({ title: 'Could not reject', body: e.message, tone: 'bad', icon: '!' }); }
    });
  }

  function setDataRequest(id, status) {
    const s = sheet('<h2>' + (status === 'done' ? 'Mark this request done?' : 'Decline this request?') + '</h2>'
      + '<p class="note">' + (status === 'done' ? 'Only mark it done once the data is actually deleted or handed over. The person is told.' : 'The person is told the request is closed. Write why.') + '</p>'
      + '<label class="field" for="dr-note">Note</label>'
      + '<input class="input" id="dr-note" maxlength="300" placeholder="' + (status === 'done' ? 'Deleted on request' : 'We cannot delete records we must keep for tax') + '">'
      + '<div class="ann-acts"><button class="btn ' + (status === 'done' ? 'mint' : 'danger') + '" type="button" data-yes>' + (status === 'done' ? 'Mark done' : 'Decline') + '</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Close data request' });
    s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
    s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        await api('/api/admin/data-requests/' + id, { method: 'POST', body: { status, note: s.el.querySelector('#dr-note').value.trim() || null } });
        s.close();
        toast({ title: status === 'done' ? 'Request marked done' : 'Request declined', icon: '\u2713' });
        await loadQueue();
        if (tab === 'queue') renderQueue();
      } catch (e) { btn.disabled = false; toast({ title: 'Could not update', body: e.message, tone: 'bad', icon: '!' }); }
    });
  }

  async function markXSent(id, btn) {
    btn.disabled = true; btn.textContent = 'Saving...';
    try {
      await api('/api/admin/x-outbox/' + id + '/sent', { method: 'POST', body: {} });
      toast({ title: 'Marked sent', icon: '\u2713' });
      await loadQueue();
      if (tab === 'queue') renderQueue();
    } catch (e) { btn.disabled = false; btn.textContent = 'Mark sent'; toast({ title: 'Could not update', body: e.message, tone: 'bad', icon: '!' }); }
  }

  /* ---------- Announcements ---------- */

  function renderAnnounceTab() {
    panel.innerHTML = [
      '<section class="card ann-live" id="ann-live"></section>',
      '<section class="card ann-form">',
      secHead('Compose announcement'),
      '<label class="field" for="ann-text">Message</label>',
      '<textarea class="input ann-text" id="ann-text" rows="3" maxlength="' + MAX + '" placeholder="What should everyone know?" aria-describedby="ann-count"></textarea>',
      '<div class="ann-count" id="ann-count" aria-live="polite">0 / ' + MAX + '</div>',
      '<div class="adm-link-row">',
      '<div><label class="field" for="ann-url">Link URL (optional)</label><input class="input" id="ann-url" type="text" maxlength="240" placeholder="/app#invite or https://..."></div>',
      '<div><label class="field" for="ann-label">Button label</label><input class="input" id="ann-label" type="text" maxlength="32" placeholder="Open"></div>',
      '</div>',
      '<div class="adm-presets">' + LINK_PRESETS.map((p) => '<button type="button" data-preset-url="' + esc(p.url) + '" data-preset-label="' + esc(p.label) + '">' + esc(p.label) + '</button>').join('') + '</div>',
      '<fieldset class="ann-tone"><legend class="field">Tone</legend><div class="seg" role="radiogroup" aria-label="Tone"><label><input type="radio" name="ann-tone" value="info" checked><span>Info</span></label><label><input type="radio" name="ann-tone" value="warn"><span>Warning</span></label></div></fieldset>',
      '<label class="field" for="ann-hours">Show for</label>',
      '<select class="input" id="ann-hours"><option value="">Until cleared</option>' + [1, 6, 12, 24, 48, 72, 168, 336].map((h) => '<option value="' + h + '">' + (h < 24 ? h + ' ' + plural(h, 'hour') : (h / 24) + ' ' + plural(h / 24, 'day')) + '</option>').join('') + '<option value="custom">Custom hours</option></select>',
      '<input class="input ann-custom" id="ann-custom" type="number" inputmode="numeric" min="1" max="336" step="1" placeholder="Hours, 1 to 336" hidden aria-label="Custom hours">',
      '<label class="swrow ann-notify"><span><b>Also notify users</b><small>Adds it to their notification drawer and sends a push to phones. Tapping opens your link if set.</small></span><input type="checkbox" role="switch" id="ann-notify"></label>',
      '<h3 class="mini" style="margin-top:18px">Preview</h3>',
      '<p class="note ann-pl">Banner at the top of the app</p><div id="ann-pb-wrap"></div>',
      '<p class="note ann-pl">Notification drawer and phone push</p><div class="list ann-drawer" id="ann-pd"></div>',
      '<div class="ann-acts"><button class="btn mint" type="button" id="ann-send">Send announcement</button></div>',
      '<p class="err" id="ann-err" hidden></p>',
      '</section>',
      '<section class="card ann-recent" id="ann-recent"></section>',
    ].join('');

    const text = $('#ann-text');
    const urlEl = $('#ann-url');
    const labelEl = $('#ann-label');
    const tone = () => (panel.querySelector('input[name=ann-tone]:checked') || {}).value || 'info';
    const hours = () => {
      const v = $('#ann-hours').value;
      if (!v) return null;
      const n = v === 'custom' ? Number($('#ann-custom').value) : Number(v);
      return Number.isInteger(n) && n >= 1 && n <= 336 ? n : NaN;
    };
    const err = (msg) => { const e = $('#ann-err'); e.hidden = !msg; e.textContent = msg || ''; };

    function paintPreview() {
      const t = clean(text.value);
      const u = urlEl.value.trim();
      const l = labelEl.value.trim() || 'Open';
      $('#ann-count').textContent = text.value.length + ' / ' + MAX + (text.value.length >= MAX ? ', limit reached' : '');
      $('#ann-count').classList.toggle('full', text.value.length >= MAX);
      $('#ann-pb-wrap').innerHTML = bannerHtml({ text: t || 'Your message shows here.', tone: tone(), linkUrl: u || null, linkLabel: l });
      const notify = $('#ann-notify').checked;
      $('#ann-pd').innerHTML = '<div class="item unread' + (notify ? '' : ' off') + '"><div class="ico" aria-hidden="true">\uD83D\uDCE3</div><div class="mid"><div class="t">News from DOVI</div><div class="d">' + esc(t || 'Your message shows here.') + '</div><div class="d">' + (u ? 'Opens ' + esc(l) + ' (' + esc(u) + ')' : 'just now') + '</div></div></div>'
        + '<div class="ann-push' + (notify ? '' : ' off') + '" aria-label="Phone push preview"><b>News from DOVI</b><span>' + esc(t || 'Open DOVI to see the details.') + '</span></div>'
        + (notify ? '' : '<p class="note">"Also notify users" is off, so only the banner shows.</p>');
    }

    function paintLive() {
      const b = S.ann.banner;
      $('#ann-live').innerHTML = secHead('Live banner')
        + (b
          ? bannerHtml(b) + '<button class="btn ghost ann-clear" type="button" id="ann-clear" style="margin-top:10px">Clear banner</button>'
          : '<p class="note">No banner is showing right now.</p>');
      const c = $('#ann-clear'); if (c) c.addEventListener('click', confirmClear);
    }

    function paintRecent() {
      const list = S.ann.recent || [];
      $('#ann-recent').innerHTML = secHead('Recent announcements')
        + (list.length
          ? '<div class="listcard ann-list">' + list.map((r) => {
            const label = r.kind === 'banner.clear' ? 'Banner cleared' : r.kind === 'announce' ? 'Notification sent' : 'Banner set';
            const extra = r.kind !== 'announce' ? ''
              : r.unfinished ? ', still sending to ' + (r.queued || 0)
                : ', ' + (r.notified != null ? r.notified : 0) + ' of ' + (r.queued || 0) + ' got it';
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
      const notify = $('#ann-notify').checked;
      const audience = notify
        ? 'Banner for everyone in the app, plus a notification for up to ' + S.ann.users + ' ' + plural(S.ann.users, 'user') + '.'
        : 'Banner for everyone in the app. No notification is sent.';
      const s = sheet('<h2>Send this announcement?</h2>' + bannerHtml({ text: t, tone: tone(), linkUrl: u || null, linkLabel: l }) + '<p class="note" style="margin-top:10px">' + esc(audience) + (h ? ' Shows for ' + h + ' ' + plural(h, 'hour') + '.' : ' Stays until cleared.') + '</p><div class="ann-acts"><button class="btn mint" type="button" data-yes>Send</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Confirm announcement' });
      s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
      s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Sending';
        try {
          const r = await api('/api/admin/banner', { method: 'POST', body: { text: t, tone: tone(), hours: h, notify, linkUrl: u || null, linkLabel: u ? l : null } });
          s.close();
          confetti(28);
          toast({ title: 'Announcement is live', body: notify && r.announce ? 'Queued for ' + r.announce.queued + ' ' + plural(r.announce.queued, 'user') + '.' : 'Banner updated live.', icon: '\uD83D\uDCE3' });
          text.value = ''; urlEl.value = ''; labelEl.value = ''; $('#ann-hours').value = ''; $('#ann-custom').value = ''; $('#ann-custom').hidden = true;
          window.dispatchEvent(new CustomEvent('dovi:banner'));
          paintPreview();
          setTimeout(async () => { await loadAnnounce(); if (tab === 'announce') { paintLive(); paintRecent(); } }, 600);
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
          s.close(); toast({ title: 'Banner cleared', icon: '\u2713' });
          window.dispatchEvent(new CustomEvent('dovi:banner'));
          await loadAnnounce();
          if (tab === 'announce') { paintLive(); paintRecent(); }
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
    $('#ann-notify').addEventListener('change', paintPreview);
    $('#ann-hours').addEventListener('change', () => { $('#ann-custom').hidden = $('#ann-hours').value !== 'custom'; err(''); });
    $('#ann-send').addEventListener('click', confirmSend);
    paintLive(); paintRecent(); paintPreview();
  }

  /* ---------- Users ---------- */

  function userBadges(u) {
    const out = [];
    if (u.held) out.push('<span class="adm-badge bad">On hold</span>');
    if (u.selfFrozen) out.push('<span class="adm-badge is-warn">Frozen by owner</span>');
    if (!u.held && !u.selfFrozen) out.push('<span class="adm-badge ok">Active</span>');
    return out.join('');
  }

  function renderUsersTab() {
    panel.innerHTML = '<section class="card">' + secHead('Users directory')
      + '<div class="adm-search"><input class="input" id="adm-uq" type="search" placeholder="Search by name, @handle, or user ID" aria-label="Search users"><button class="btn sm mint" id="adm-ugo" type="button">Search</button></div>'
      + '<div id="adm-ulist"><div class="skeleton" style="height:120px"></div></div></section>';

    const listEl = $('#adm-ulist');
    const qEl = $('#adm-uq');

    async function searchUsers(q = '') {
      listEl.innerHTML = '<div class="skeleton" style="height:100px"></div>';
      try {
        const r = await api('/api/admin/users?limit=50' + (q ? '&q=' + encodeURIComponent(q) : ''));
        S.users = r.users || [];
        paintUsers();
      } catch (e) { listEl.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
    }

    function paintUsers() {
      if (!S.users || !S.users.length) { listEl.innerHTML = '<p class="note">No accounts match that search.</p>'; return; }
      listEl.innerHTML = '<div class="listcard">' + S.users.map((u) => '<div class="hrow adm-urow">'
        + '<button class="adm-uopen" type="button" data-user="' + esc(String(u.id)) + '"><b>' + esc(u.name || ('user #' + u.id)) + '</b>'
        + '<small>#' + esc(String(u.id)) + ', joined ' + esc(when(u.createdAt)) + (u.holdReason ? ', ' + esc(u.holdReason) : '') + '</small></button>'
        + '<span class="end adm-uend">' + userBadges(u)
        + '<button class="btn sm ghost" type="button" data-hold="' + esc(String(u.id)) + '" data-on="' + (u.held ? '0' : '1') + '">' + (u.held ? 'Release' : 'Hold') + '</button>'
        + '</span></div>').join('') + '</div>';
      listEl.querySelectorAll('[data-user]').forEach((b) => b.addEventListener('click', () => openUser(b.dataset.user)));
      listEl.querySelectorAll('[data-hold]').forEach((btn) => btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        setHold(btn.dataset.hold, btn.dataset.on === '1', () => searchUsers(qEl.value.trim()));
      }));
    }

    $('#adm-ugo').addEventListener('click', () => searchUsers(qEl.value.trim()));
    qEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchUsers(qEl.value.trim()); } });
    if (S.users) paintUsers(); else searchUsers('');
  }

  function setHold(id, on, after) {
    const s = sheet('<h2>' + (on ? 'Put user #' + esc(id) + ' on hold?' : 'Release hold on user #' + esc(id) + '?') + '</h2>'
      + (on ? '<p class="note">Sending stops right away and new wallet sessions are refused. The person is told from the app.</p><label class="field" for="h-why">Reason (optional)</label><input class="input" id="h-why" maxlength="200" placeholder="Suspicious activity or user request">' : '<p class="note">Sending works again for this account.</p>')
      + '<div class="ann-acts"><button class="btn ' + (on ? 'danger' : 'mint') + '" type="button" data-yes>' + (on ? 'Put on hold' : 'Release hold') + '</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Confirm user hold' });
    s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
    s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
      ev.currentTarget.disabled = true;
      try {
        const reasonEl = s.el.querySelector('#h-why');
        const reason = on && reasonEl ? reasonEl.value.trim() : '';
        await api('/api/admin/users/' + encodeURIComponent(id) + '/hold', { method: 'POST', body: { on, reason } });
        s.close();
        toast({ title: on ? 'Account on hold' : 'Hold released', icon: '\u2713' });
        if (after) after();
        await loadOverview();
        paintHero();
      } catch (e) { ev.currentTarget.disabled = false; toast({ title: 'Action failed', body: e.message, tone: 'bad', icon: '!' }); }
    });
  }

  async function openUser(id) {
    const s = sheet('<h2>Account #' + esc(String(id)) + '</h2><div class="skeleton" style="height:140px"></div>', { label: 'Account detail' });
    let d;
    try { d = await api('/api/admin/users/' + encodeURIComponent(id)); } catch (e) { s.close(); toast({ title: 'Could not open account', body: e.message, tone: 'bad', icon: '!' }); return; }
    const u = d.user;
    const rows = [];
    const identityRows = (d.identities || []).map((i) => '<div class="adm-kv"><span>' + esc(i.kind) + '</span><b>' + esc(i.label || i.providerId || i.kind) + '</b></div>').join('');
    const walletRows = (d.wallets || []).map((w) => '<div class="adm-kv"><span>' + esc(w.chain) + '</span><b class="mono">' + esc(w.address) + '</b></div>').join('');
    const agentRows = (d.agentKeys || []).map((k) => '<div class="adm-kv"><span>' + esc(k.name || 'key') + '</span><b>' + esc(k.prefix || '') + (k.revokedAt ? ', revoked' : ', active') + '</b></div>').join('');
    const sessionRows = (d.sessions || []).map((x) => '<div class="adm-kv"><span>' + esc(x.label || 'device') + '</span><b>' + (x.revokedAt ? 'ended' : 'last seen ' + esc(when(x.lastSeenAt))) + '</b></div>').join('');
    rows.push('<div class="adm-detail-h"><div><b>' + esc(u.name || ('user #' + u.id)) + '</b><small>Joined ' + esc(when(u.createdAt)) + (u.invitedBy ? ', invited by #' + esc(String(u.invitedBy)) : '') + '</small></div><span class="adm-uend">' + userBadges(u) + '</span></div>');
    rows.push('<div class="adm-kpis adm-kpis--3">'
      + [['Payments sent', d.counts.paymentsSent], ['Payments received', d.counts.paymentsReceived], ['Actions', d.counts.activity], ['Devices', d.counts.sessions]]
        .map(([k, v]) => '<div class="adm-kpi"><small>' + esc(k) + '</small><b>' + esc(String(v)) + '</b></div>').join('')
      + '</div>');
    rows.push('<h3 class="mini">Limits</h3><p class="note">Leave a box empty for the default. Values are USDC.</p>'
      + '<div class="adm-link-row"><div><label class="field" for="lim-claim">Per payment</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="lim-claim" inputmode="decimal" value="' + esc(microToInput(d.limits.perClaimMicro)) + '" placeholder="Default"></div></div>'
      + '<div><label class="field" for="lim-day">Per day</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="lim-day" inputmode="decimal" value="' + esc(microToInput(d.limits.perDayMicro)) + '" placeholder="Default"></div></div></div>'
      + '<div class="adm-actions" style="margin-top:10px"><button class="btn sm mint" type="button" id="lim-save">Save limits</button><button class="btn sm ghost" type="button" id="lim-clear">Reset to default</button></div>');
    if (identityRows) rows.push('<h3 class="mini">Sign-in identities</h3><div class="adm-kvs">' + identityRows + '</div>');
    if (walletRows) rows.push('<h3 class="mini">Wallet addresses</h3><div class="adm-kvs">' + walletRows + '</div>');
    if (d.autopay) rows.push('<h3 class="mini">Pay from X</h3><div class="adm-kvs"><div class="adm-kv"><span>Status</span><b>' + (d.autopay.enabled ? 'On' : 'Off') + '</b></div>' + (d.autopay.perDayMicro ? '<div class="adm-kv"><span>Per day</span><b>' + esc(usd(d.autopay.perDayMicro)) + '</b></div>' : '') + '</div>');
    if (agentRows) rows.push('<h3 class="mini">Agent keys</h3><div class="adm-kvs">' + agentRows + '</div>');
    if (sessionRows) rows.push('<h3 class="mini">Devices</h3><div class="adm-kvs">' + sessionRows + '</div>');
    rows.push('<div class="ann-acts" style="margin-top:16px"><button class="btn ' + (u.held ? 'mint' : 'danger') + '" type="button" id="u-hold">' + (u.held ? 'Release hold' : 'Put on hold') + '</button></div>');

    s.set('<h2>Account #' + esc(String(id)) + '</h2><div class="adm-detail">' + rows.join('') + '</div>');
    const wrap = s.el.querySelector('.adm-detail');

    const save = async (payload, btn) => {
      btn.disabled = true;
      try {
        await api('/api/admin/users/' + encodeURIComponent(id) + '/limits', { method: 'POST', body: payload });
        toast({ title: 'Limits saved', icon: '\u2713' });
      } catch (e) { toast({ title: 'Could not save', body: e.message, tone: 'bad', icon: '!' }); }
      finally { btn.disabled = false; }
    };
    wrap.querySelector('#lim-save').addEventListener('click', (ev) => {
      const a = inputToMicro(wrap.querySelector('#lim-claim').value);
      const b = inputToMicro(wrap.querySelector('#lim-day').value);
      if (Number.isNaN(a) || Number.isNaN(b)) { toast({ title: 'Check the numbers', body: 'Use dollars and cents, like 50 or 12.50.', tone: 'bad', icon: '!' }); return; }
      save({ perClaimMicro: a, perDayMicro: b }, ev.currentTarget);
    });
    wrap.querySelector('#lim-clear').addEventListener('click', (ev) => {
      wrap.querySelector('#lim-claim').value = '';
      wrap.querySelector('#lim-day').value = '';
      save({ perClaimMicro: null, perDayMicro: null }, ev.currentTarget);
    });
    wrap.querySelector('#u-hold').addEventListener('click', () => { s.close(); setHold(String(id), !u.held, () => { if (S.users) { S.users = null; if (tab === 'users') renderUsersTab(); } }); });
  }

  /* ---------- System ---------- */

  async function loadSystem() {
    const [rails, earnings, claims, waitlist, chains, csp] = await Promise.all([
      api('/api/admin/rails').catch(() => null),
      api('/api/admin/earnings').catch(() => null),
      api('/api/admin/claims').catch(() => null),
      api('/api/admin/waitlist').catch(() => null),
      api('/api/chains').catch(() => null),
      api('/api/admin/csp').catch(() => null),
    ]);
    S.sys = { rails, earnings, claims, waitlist, chains, csp: (csp && csp.violations) || [] };
  }

  async function renderSystemTab() {
    if (!S.sys) {
      panel.innerHTML = '<div class="skeleton" style="height:180px"></div>';
      await loadSystem();
      if (tab !== 'system') return;
    }
    const { rails, earnings, claims, waitlist, chains } = S.sys;
    const csp = S.sys.csp || [];
    const railEntries = rails && rails.health ? Object.entries(rails.health) : [];
    const RAIL_LABELS = { rail: 'Active Naira rail', simulated: 'Rail mode', configured: 'Rail configured', banks: 'Nigerian bank list', checkedAt: 'Last checked' };
    const statusRows = claims && Array.isArray(claims.byStatus) ? claims.byStatus : [];
    const recentClaims = claims && Array.isArray(claims.recent) ? claims.recent.slice(0, 8) : [];
    const audit = claims && Array.isArray(claims.audit) ? claims.audit.slice(0, 12) : [];
    const chainRows = chains && Array.isArray(chains.chains) ? chains.chains : [];
    const waitlistRecent = waitlist && Array.isArray(waitlist.recent) ? waitlist.recent.slice(0, 6) : [];

    panel.innerHTML = '<section class="card">' + secHead('Rails and health')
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

      + '<section class="card">' + secHead('Money')
      + '<div class="adm-kpis adm-kpis--3">'
      + '<div class="adm-kpi"><small>Fees earned</small><b>' + esc(usd(earnings && earnings.feesEarnedMicro)) + '</b><span>On-chain claims</span></div>'
      + '<div class="adm-kpi"><small>Volume claimed</small><b>' + esc(usd(earnings && earnings.volumeClaimedMicro)) + '</b><span>' + esc(String((earnings && earnings.claimsCompleted) || 0)) + ' completed</span></div>'
      + '<div class="adm-kpi"><small>Created</small><b>' + esc(String((earnings && earnings.claimsCreated) || 0)) + '</b><span>' + esc(usd(earnings && earnings.volumeCreatedMicro)) + ' total</span></div>'
      + '</div>'
      + (statusRows.length ? '<div class="adm-minirow">' + statusRows.map((r) => '<span class="chip sm">' + esc(r.status) + ' ' + esc(String(r.n)) + '</span>').join('') + '</div>' : '')
      + '</section>'

      + '<section class="card">' + secHead('Chains')
      + (chainRows.length ? '<div class="adm-q">' + chainRows.map((c) => '<div class="adm-q-row"><span class="grow"><b>' + esc(c.name || c.id) + '</b><small>' + esc(c.id) + ', ' + esc((c.asset && c.asset.symbol) || '') + ' ' + esc(String((c.asset && c.asset.decimals) != null ? (c.asset && c.asset.decimals) : '')) + ' decimals</small></span>'
        + '<span class="adm-q-acts"><span class="adm-badge ' + (c.status === 'live' ? 'ok' : c.status === 'soon' ? 'is-warn' : 'bad') + '">' + esc(c.status) + '</span>'
        + '<button class="btn sm ghost" type="button" data-chain="' + esc(c.id) + '" data-chain-status="' + esc(c.status) + '">Change</button></span></div>').join('') + '</div>'
        : '<p class="note">Chain list unavailable.</p>')
      + '</section>'

      + '<section class="card">' + secHead('Waitlist', waitlist && waitlist.count != null ? waitlist.count : null)
      + '<div class="adm-kpis adm-kpis--3">'
      + '<div class="adm-kpi"><small>Total</small><b>' + esc(String((waitlist && waitlist.count) || 0)) + '</b><span>Signups</span></div>'
      + '<div class="adm-kpi"><small>With email</small><b>' + esc(String((waitlist && waitlist.withEmail) || 0)) + '</b><span>Reachable</span></div>'
      + '<div class="adm-kpi"><small>Referred</small><b>' + esc(String((waitlist && waitlist.referred) || 0)) + '</b><span>By a code</span></div>'
      + '</div>'
      + (waitlistRecent.length ? '<div class="listcard" style="margin-top:10px">' + waitlistRecent.map((w) => '<div class="hrow"><span class="grow"><b>' + esc(w.x_handle || 'unknown') + '</b><small>' + esc(w.email || 'no email') + ', ' + esc(when(w.created_at)) + '</small></span><span class="end">' + esc(w.ref_code || '') + '</span></div>').join('') + '</div>' : '')
      + '</section>'

      + '<section class="card">' + secHead('Recent claims', recentClaims.length || null)
      + (recentClaims.length ? '<div class="listcard">' + recentClaims.map((c) => '<div class="hrow"><span class="grow"><b>' + esc(usd(c.amount_micro)) + ' to ' + esc(c.recipient_label || 'recipient') + '</b><small>' + esc(c.status || '') + ', ' + esc(when(c.created_at)) + '</small></span></div>').join('') + '</div>' : '<p class="note">No claims yet.</p>')
      + '</section>'

      + '<section class="card">' + secHead('Content security', csp.length || null)
      + (csp.length
        ? '<div class="listcard">' + csp.slice(0, 12).map((v) => '<div class="hrow"><span class="grow"><b>' + esc(v.directive || 'unknown') + '</b><small>' + esc(v.blocked || '') + '</small></span><span class="end">' + esc(String(v.count)) + '</span></div>').join('') + '</div>'
        : emptyState('Nothing blocked', 'No browser request has been refused by the content security policy.'))
      + '</section>'

      + '<section class="card">' + secHead('Operator actions')
      + '<div class="adm-actions"><button class="btn sm ghost" type="button" id="sys-backfill">Dry run ledger backfill</button></div>'
      + '<p class="note" id="sys-bf-note" hidden></p>'
      + (audit.length ? '<div class="adm-det-wrap">' + audit.map((a) => '<div class="adm-kv"><span>' + esc(String(a.action || '').replace(/^admin\./, '')) + '</span><b>' + esc(String(a.actor || '').replace(/^admin:/, '#')) + ', ' + esc(when(a.ts)) + '</b></div>').join('') + '</div>' : '')
      + '</section>';

    panel.querySelectorAll('[data-chain]').forEach((b) => b.addEventListener('click', () => changeChain(b.dataset.chain, b.dataset.chainStatus)));
    const bf = panel.querySelector('#sys-backfill');
    if (bf) bf.addEventListener('click', async () => {
      bf.disabled = true; bf.textContent = 'Checking...';
      const note = panel.querySelector('#sys-bf-note');
      try {
        const r = await api('/api/admin/ledger-backfill', { method: 'POST', body: { dryRun: true } });
        note.hidden = false;
        note.textContent = 'Dry run: ' + (r.totalPosted || 0) + ' ' + plural(Number(r.totalPosted || 0), 'entry', 'entries') + ' would be posted, ' + ((r.errors && r.errors.length) || 0) + ' errors.';
      } catch (e) { note.hidden = false; note.textContent = e.message; }
      finally { bf.disabled = false; bf.textContent = 'Dry run ledger backfill'; }
    });
  }

  function changeChain(id, current) {
    const options = ['live', 'soon', 'off'].map((s) => '<option value="' + s + '"' + (s === current ? ' selected' : '') + '>' + s + '</option>').join('');
    const s = sheet('<h2>Change ' + esc(id) + ' status?</h2>'
      + '<p class="note">This controls what the app says about the chain. A chain can only go live when it is verified and on mainnet.</p>'
      + '<label class="field" for="ch-status">Status</label><select class="input" id="ch-status">' + options + '</select>'
      + '<div class="ann-acts"><button class="btn mint" type="button" data-yes>Save status</button><button class="btn ghost" type="button" data-no>Cancel</button></div>', { label: 'Change chain status' });
    s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
    s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; btn.disabled = true;
      try {
        await api('/api/admin/chain', { method: 'POST', body: { id, status: s.el.querySelector('#ch-status').value } });
        s.close();
        toast({ title: 'Chain status saved', icon: '\u2713' });
        await loadSystem();
        if (tab === 'system') renderSystemTab();
      } catch (e) { btn.disabled = false; toast({ title: 'Refused', body: e.message, tone: 'bad', icon: '!' }); }
    });
  }

  /* ---------- loaders ---------- */

  async function loadOverview() {
    try { S.ov = await api('/api/admin/overview'); paintHero(); paintTabs(); } catch { /* the panel says what failed */ }
  }
  async function loadAnnounce() {
    try { const r = await api('/api/admin/announce'); S.ann = { users: r.users || 0, banner: r.banner || null, recent: r.recent || [] }; } catch { /* ignore */ }
  }
  async function loadQueue() {
    const [rec, data, x] = await Promise.all([
      api('/api/admin/recovery').catch(() => null),
      api('/api/admin/data-requests').catch(() => null),
      api('/api/admin/x-outbox').catch(() => null),
    ]);
    S.queue = {
      recovery: (rec && rec.requests) || [],
      data: (data && data.requests) || [],
      x: { queued: (x && x.queued) || [], mentions: (x && x.mentions) || [] },
    };
    paintTabs(); paintHero();
  }

  tabBtns().forEach((b, i, all) => {
    b.addEventListener('click', () => goTab(b.dataset.tab));
    b.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'Home' ? -all.length : e.key === 'End' ? all.length : 0;
      if (!step) return;
      e.preventDefault();
      const next = all[(i + step + all.length) % all.length];
      next.focus();
      goTab(next.dataset.tab);
    });
  });

  root.querySelector('#adm-refresh').addEventListener('click', async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true; btn.textContent = 'Refreshing...';
    S.sys = null;
    await Promise.all([loadOverview(), loadAnnounce(), loadQueue()]);
    render();
    toast({ title: 'Admin data refreshed', ms: 1600 });
    btn.disabled = false; btn.textContent = 'Refresh';
  });

  paintTabs();
  render();
  await Promise.all([loadOverview(), loadAnnounce(), loadQueue()]);
  if (tab === 'overview' || tab === 'queue') render();
}
