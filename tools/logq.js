'use strict';
// Query the request log. Usage: node tools/logq.js [--file logs/requests.jsonl] [--since 1h] [--status 5xx|404|...] [--path text] [--top 10]
const fs = require('node:fs');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const file = arg('file', 'logs/requests.jsonl');
const m = /^(\d+)([mhd])$/.exec(arg('since', '24h')) || [null, '24', 'h'];
const since = Date.now() - Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2]];
const status = arg('status', ''); const needle = arg('path', ''); const top = Number(arg('top', 10));
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && Date.parse(r.ts) >= since)
  .filter((r) => !status || (/^\dxx$/.test(status) ? String(r.s)[0] === status[0] : String(r.s) === status)).filter((r) => !needle || r.p.includes(needle));
const by = new Map();
for (const r of rows) { const k = r.m + ' ' + r.p + ' ' + r.s; const e = by.get(k) || { n: 0, ms: [] }; e.n++; e.ms.push(r.ms); by.set(k, e); }
const p95 = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.max(0, Math.ceil(s.length * 0.95) - 1)]; };
console.log(rows.length + ' requests since ' + new Date(since).toISOString());
for (const [k, v] of [...by].sort((a, b) => b[1].n - a[1].n).slice(0, top)) console.log(String(v.n).padStart(6) + '  p95 ' + String(p95(v.ms)).padStart(5) + 'ms  ' + k);
