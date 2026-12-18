// What DOVI has announced: the full text of each announcement notification, newest first.
// A push or a bell item for an announcement opens here (#news), so tapping it always shows something.
import { api } from './api.js?v=dbf246e27a';
import { esc, timeAgo } from './format.js?v=dbf246e27a';
import { iconTile } from './icons.js?v=dbf246e27a';

export async function renderNews(root) {
  root.innerHTML = '<div class="ann"><div class="ann-top"><div>' + iconTile('bell', 'gold') + '</div><div class="grow"><h2 class="sec" style="margin:0">News from DOVI</h2><p class="note" style="margin:2px 0 0">Product announcements. You can turn these off in Account, Notifications.</p></div></div><div id="news-list"><div class="skeleton" style="height:64px"></div></div></div>';
  const box = root.querySelector('#news-list');
  try {
    const r = await api('/api/notifications?limit=20&group=news');
    const rows = r.notifications || [];
    box.innerHTML = rows.length
      ? rows.map((n) => '<section class="card" data-id="' + n.id + '"><h3 class="mini">' + esc(n.title) + '</h3><p>' + esc(n.body) + '</p><p class="note">' + esc(timeAgo(n.createdAt)) + '</p></section>').join('')
      : '<div class="empty"><div class="big" aria-hidden="true">📣</div><h3>No announcements yet</h3><p>When DOVI has news, it shows up here.</p></div>';
    const unread = rows.filter((n) => !n.read).map((n) => n.id);
    if (unread.length) api('/api/notifications/read', { method: 'POST', body: { ids: unread } }).catch(() => {});
  } catch (e) { box.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
}
