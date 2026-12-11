'use strict';
// Admin announcements to every user's notifications, in small chunks off the request path.
// Each chunk writes its rows in one transaction and yields to the event loop, and pushes go through a capped queue,
// so a broadcast never holds the database or opens thousands of sockets at once.
const crypto = require('node:crypto');

const CHUNK = 200;

// the screen that shows the full text; '/app' alone opened the home screen and looked like nothing happened
const NEWS_HREF = '/app#news';

function refFor(text) { return 'news:' + crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 16); }

function broadcast(ctx, { text, linkUrl = null, linkLabel = null, actor, chunk = CHUNK, schedule = (fn) => setImmediate(fn) }) {
  const ref = refFor(text + (linkUrl ? '|' + linkUrl : ''));
  const total = Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n);
  const href = linkUrl || NEWS_HREF;
  const label = linkUrl ? (linkLabel || 'Open') : 'Read';
  const evt = { type: 'announcement', title: 'News from DOVI', privateTitle: 'News from DOVI', body: String(text), ref, action: { label, href } };
  const stats = { ref, users: total, notified: 0, skipped: 0, done: false, ...(linkUrl ? { linkUrl, linkLabel: label } : {}) };
  let after = 0;
  /* a start row first, so a broadcast cut short by a restart still shows up in Recent as unfinished */
  try { require('./audit').audit(ctx.db, { actor, action: 'admin.announce.start', data: { ref, users: total, text: String(text).slice(0, 200), ...(linkUrl ? { linkUrl, linkLabel: label } : {}) } }); } catch { /* best effort */ }
  const step = () => {
    let rows;
    try { rows = ctx.db.prepare('SELECT id FROM users WHERE id > ? ORDER BY id LIMIT ?').all(after, chunk); } catch { rows = []; }
    if (!rows.length) {
      stats.done = true;
      try { require('./audit').audit(ctx.db, { actor, action: 'admin.announce', data: stats }); } catch { /* the announcement itself went out */ }
      return;
    }
    after = rows[rows.length - 1].id;
    ctx.db.exec('BEGIN IMMEDIATE');
    try {
      for (const u of rows) {
        try { if (ctx.notify && ctx.notify(u.id, evt)) stats.notified++; else stats.skipped++; } catch { stats.skipped++; }
      }
      ctx.db.exec('COMMIT');
    } catch { try { ctx.db.exec('ROLLBACK'); } catch { /* nothing */ } }
    schedule(step);
  };
  schedule(step);
  return stats;
}

module.exports = { broadcast, refFor, CHUNK, NEWS_HREF };
