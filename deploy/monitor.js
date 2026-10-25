'use strict';
// Condition checks for DOVI. Exit code 1 and a printed list when anything is wrong. Run from cron through a wrapper every 5 minutes.
// Usage: node deploy/monitor.js /srv/dovi
const path = require('node:path');
const http = require('node:http');
const root = process.argv[2] || path.join(__dirname, '..');
const { DatabaseSync } = require('node:sqlite');
const problems = [];
const base = process.env.DOVI_LOCAL || 'http://127.0.0.1:3226';

function get(p) { return new Promise((res) => http.get(base + p, { timeout: 5000 }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res({ status: r.statusCode, body: d })); }).on('error', (e) => res({ status: 0, body: String(e.message) })).on('timeout', function () { this.destroy(); })); }

(async () => {
  const h = await get('/healthz');
  if (h.status !== 200) problems.push('healthz failed: ' + h.status + ' ' + h.body.slice(0, 80));
  const st = await get('/api/status');
  let s = null; try { s = JSON.parse(st.body); } catch { problems.push('status not json'); }
  if (s) {
    if (!s.live || !s.live.includes('base')) problems.push('Base is not live (paused or off)');
    if (!s.claims || !s.claims.enabled) problems.push('claims are not enabled');
  }
  let db;
  try { db = new DatabaseSync(path.join(root, 'data', 'dovi.db'), { readOnly: true }); } catch (e) { problems.push('cannot open database: ' + e.message); }
  if (db) {
    const now = Math.floor(Date.now() / 1000);
    const stuck = db.prepare("SELECT COUNT(*) AS n FROM claims WHERE status = 'funded' AND expiry < ? - 3600").get(now).n;
    if (stuck) problems.push(stuck + ' funded claim(s) are past expiry by over an hour and not swept');
    const drafts = db.prepare("SELECT COUNT(*) AS n FROM claims WHERE status = 'draft' AND created_at < ?").get(Date.now() - 24 * 3600 * 1000).n;
    if (drafts > 50) problems.push(drafts + ' stale drafts');
    const lag = db.prepare("SELECT v FROM kv WHERE k = 'idx:block'").get();
    if (!lag) problems.push('event indexer has never run');
    const fails = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'email.failed' AND ts > ?").get(Date.now() - 3600 * 1000).n;
    if (fails >= 5) problems.push(fails + ' email send failures in the last hour');
    const mism = db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'claim.fund_mismatch' AND ts > ?").get(Date.now() - 24 * 3600 * 1000).n;
    if (mism) problems.push(mism + ' claim funding mismatches in 24 hours (investigate)');
  }
  if (problems.length) { console.error('DOVI MONITOR PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
  console.log('monitor ok');
})();
