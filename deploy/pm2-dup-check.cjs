#!/usr/bin/env node
'use strict';
/* Reads `pm2 jlist` on stdin. If more than one process carries the app name, the dead rows are
   removed and the online row is kept. A duplicate name means a crash loop on the same port, which
   looks like an outage while the site is still served by the live row. */

const { execFileSync } = require('node:child_process');

const NAME = process.argv[2] || 'dovi-v2';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let rows;
  try { rows = JSON.parse(raw || '[]'); } catch { console.log('pm2-dup-check: could not read the process list, skipped'); process.exit(0); }
  const mine = rows.filter((p) => p && p.name === NAME);
  if (mine.length < 2) { console.log('pm2-dup-check: one ' + NAME + ' entry, nothing to do'); process.exit(0); }

  const online = mine.filter((p) => Number(p.pid) > 0 && p.pm2_env && p.pm2_env.status === 'online');
  const dead = mine.filter((p) => !online.includes(p));
  console.log('pm2-dup-check: ' + mine.length + ' entries for ' + NAME + ', ' + online.length + ' online, ' + dead.length + ' dead');
  for (const p of dead) {
    try {
      execFileSync('pm2', ['delete', String(p.pm_id)], { stdio: 'ignore' });
      console.log('pm2-dup-check: removed dead entry ' + p.pm_id + ' (' + (p.pm2_env ? p.pm2_env.status : 'unknown') + ')');
    } catch (e) {
      console.log('pm2-dup-check: could not remove ' + p.pm_id + ': ' + String(e.message).slice(0, 80));
    }
  }
  if (online.length > 1) console.log('pm2-dup-check: WARNING two rows are online for ' + NAME + ', stop one by hand');
  process.exit(0);
});
