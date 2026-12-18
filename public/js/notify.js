import { api } from './api.js?v=dbf246e27a';
import { esc, safeHref, timeAgo } from './format.js?v=dbf246e27a';
import { toast, sheet } from './ui.js?v=dbf246e27a';

const ICON = { payment_received: '↙', claim_created: '✉', claim_opened: '👀', claim_completed: '✓', claim_expiring: '⏳', claim_returned: '↩', request_received: '✋', send_confirmed: '✓', send_failed: '!', swap_completed: '⇄', cap_reached: '!', security_login: '🔒', system: 'i', dm_failed: '!', dm_skipped: '✉', recovery: '🔒', intent_updated: '⇄', invoice_paid: '🧾', withdraw_failed: '!', giveaway_drawn: '🎁', new_address: '🔒', announcement: '📣', naira_rate: '₦', stock_bought: '↗', stock_sold: '↙', stock_note: '⇄' };
const TONE = { send_failed: 'bad', dm_failed: 'bad', cap_reached: 'warn-t', claim_expiring: 'warn-t', security_login: 'warn-t', recovery: 'warn-t', withdraw_failed: 'bad', new_address: 'warn-t' };
const INBOUND = ['payment_received', 'claim_completed', 'send_confirmed', 'claim_returned', 'invoice_paid', 'naira_rate', 'stock_bought'];

let unread = 0; let es = null; let poll = null; let bellEl = null;

// announcements always open the news screen, including older rows that stored plain /app
function hrefOf(n) { return n.type === 'announcement' ? '/app#news' : safeHref(n.action.href); }

/* A row opens the claim sheet only when its own destination carries a claim id. Not every notice
   uses ref for one: a stock fill or a swap puts a transaction hash there, and a modal that went
   looking for a claim under it answered "not available" on a trade that had just gone through. */
function claimOf(n) {
  if (!n.action || !n.action.href) return null;
  try {
    const u = new URL(n.action.href, location.origin);
    const id = u.searchParams.get('claim') || u.searchParams.get('tclaim');
    return id && /^0x[0-9a-f]{64}$/i.test(id) ? id : null;
  } catch { return null; }
}

export function iconFor(type) { return ICON[type] || 'i'; }

function paintBadge() {
  if (!bellEl) return;
  let b = bellEl.querySelector('.badge');
  if (unread > 0) {
    if (!b) { b = document.createElement('span'); b.className = 'badge'; bellEl.appendChild(b); }
    b.textContent = unread > 9 ? '9+' : String(unread);
    bellEl.setAttribute('aria-label', 'Notifications, ' + unread + ' unread');
  } else { if (b) b.remove(); bellEl.setAttribute('aria-label', 'Notifications'); }
}

function onNotification(n) {
  unread++;
  paintBadge();
  toast({ title: n.title, body: n.body, icon: iconFor(n.type), tone: TONE[n.type] || '', action: n.action ? { label: n.action.label, href: hrefOf(n), claim: claimOf(n) } : null });
  document.dispatchEvent(new CustomEvent('dovi:notification', { detail: n }));
}

export function startNotifications(bell) {
  bellEl = bell;
  if (es) { es.close(); es = null; }
  if (poll) { clearInterval(poll); poll = null; }
  api('/api/notifications?limit=1').then((r) => { unread = r.unread; paintBadge(); }).catch(() => {});
  if (typeof EventSource === 'undefined') { poll = setInterval(pollOnce, 20000); return; }
  es = new EventSource('/api/notifications/stream');
  es.addEventListener('notification', (e) => { try { onNotification(JSON.parse(e.data)); } catch { /* ignore bad frame */ } });
  es.onerror = () => { /* the browser reconnects and sends Last-Event-ID, missed items replay */ };
}

let lastSeen = 0;
async function pollOnce() {
  try {
    const r = await api('/api/notifications?limit=5');
    for (const n of r.notifications.slice().reverse()) if (n.id > lastSeen && lastSeen !== 0) onNotification(n);
    if (r.notifications[0]) lastSeen = Math.max(lastSeen, r.notifications[0].id);
    unread = r.unread; paintBadge();
  } catch { /* offline */ }
}


/* The whole row is the target, not a small button inside it: a notification is a thing to open, so
   tapping anywhere on it goes where it points. Rows with no action still fall back to the app root,
   because a row you cannot tap is a row you have to squint at. */
/* The amount is the point of a money notification, so it is lifted out of the sentence and set
   large, the way the rate card sets its own figure. Only a dollar figure gets this: a stock claim
   carries units, not dollars, and those keep their plain wording. */
const AMOUNT_RE = /(\$\d[\d,]*(?:\.\d{1,2})?)/;
function splitAmount(text) {
  const m = AMOUNT_RE.exec(String(text || ''));
  if (!m) return null;
  const before = text.slice(0, m.index).trim();
  const after = text.slice(m.index + m[1].length).trim();
  return { amount: m[1], before, after };
}

export function renderItem(n) {
  const href = n.action ? hrefOf(n) : '/app';
  const cid = claimOf(n);
  const claim = cid ? ' data-claim="' + esc(cid) + '"' : '';
  return '<a class="item' + (n.read ? '' : ' unread') + '" href="' + esc(href) + '"' + claim + ' data-id="' + n.id + '"><div class="ico' + (INBOUND.includes(n.type) ? ' in' : '') + '" aria-hidden="true">' + esc(iconFor(n.type)) + '</div><div class="mid">' + (() => { const am = splitAmount(n.title); return am
      ? '<div class="t">' + esc(am.before || 'You received') + '</div><div class="nd-amt">' + esc(am.amount) + '</div>' + (am.after ? '<div class="d">' + esc(am.after) + '</div>' : '')
      : '<div class="t">' + esc(n.title) + '</div>'; })() + '<div class="d">' + esc(n.body) + '</div><div class="d">' + esc(timeAgo(n.createdAt)) + '</div><div class="row-acts"><span class="btn sm mint">' + esc((n.action && n.action.label) || 'Open') + '</span></div></div></a>';
}

const TABS = [['', 'All'], ['money', 'Money'], ['links', 'Links'], ['claims', 'Claims'], ['security', 'Security'], ['news', 'News']];
export async function openPanel() {
  document.querySelectorAll('.toasts .toast').forEach((t) => t.remove()); // the drawer shows them all, so a toast would only cover its header
  const s = sheet('<div class="nd-head"><h2>Notifications</h2><button class="btn sm ghost" id="nd-all" type="button">Mark all read</button></div><div class="nd-tabs" role="tablist" aria-label="Filter notifications">' + TABS.map(([g, l], i) => '<button type="button" role="tab" class="nd-tab" data-g="' + g + '" aria-selected="' + (i ? 'false' : 'true') + '">' + l + '</button>').join('') + '</div><div class="list" id="np"><div class="skeleton" style="height:64px"></div><div class="skeleton" style="height:64px"></div></div><p style="margin-top:14px"><a class="btn ghost block" href="/notifications">See all notifications</a></p>', { label: 'Notifications', cls: 'ndrawer' });
  const box = s.el.querySelector('#np');
  const setUnread = (n) => { unread = n; paintBadge(); s.el.querySelector('#nd-all').disabled = !n; };
  const load = async (group) => {
    box.innerHTML = '<div class="skeleton" style="height:64px"></div>';
    try {
      const r = await api('/api/notifications?limit=50' + (group ? '&group=' + encodeURIComponent(group) : ''));
      const rows = r.notifications || [];
      setUnread(r.unread);
      box.innerHTML = rows.length ? rows.map(renderItem).join('') : '<div class="empty"><div class="big" aria-hidden="true">🔔</div><h3>You are all caught up</h3><p>Payments, links, claims, security and news show up here.</p></div>';
      if (rows.length === 50) box.insertAdjacentHTML('beforeend', '<p class="hint">Older updates are on the full list.</p>');
    } catch (e) { box.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
  };
  s.el.querySelectorAll('.nd-tab').forEach((b) => b.addEventListener('click', () => {
    s.el.querySelectorAll('.nd-tab').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    load(b.dataset.g);
  }));
  // tapping an unread item marks just that one read
  box.addEventListener('click', async (e) => {
    const it = e.target.closest('.item.unread'); if (!it) return;
    it.classList.remove('unread');
    try { const m = await api('/api/notifications/read', { method: 'POST', body: { ids: [Number(it.dataset.id)] } }); setUnread(m.unread); } catch { it.classList.add('unread'); /* stays unread on the server, show it that way */ }
  });
  s.el.querySelector('#nd-all').addEventListener('click', async () => {
    try { const m = await api('/api/notifications/read', { method: 'POST', body: { ids: 'all' } }); box.querySelectorAll('.item.unread').forEach((x) => x.classList.remove('unread')); setUnread(m.unread); } catch (e) { toast({ title: 'Could not mark read', body: e.message, tone: 'bad', icon: '!' }); }
  });
  await load('');
}
