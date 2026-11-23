'use strict';
/* Usage: node tools/backfill-ledger.js [--apply]
   Without --apply it only counts what it would post. Safe to run more than once. */

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { loadConfig } = require('../server/config');
const { openDb } = require('../server/db');
const backfill = require('../server/backfill');
const ledger = require('../server/ledger');

const apply = process.argv.includes('--apply');
const cfg = loadConfig(process.env);
const db = openDb(cfg.dbPath);
const ctx = { db, cfg, env: process.env, now: () => Date.now() };

const out = backfill.run(ctx, { dryRun: !apply });
console.log(JSON.stringify(out, null, 2));

const users = db.prepare('SELECT user_id FROM ledger_accounts GROUP BY user_id LIMIT 2000').all();
let drift = 0;
for (const u of users) if (!ledger.trialBalance(ctx, u.user_id).balanced) drift++;
console.log('trial balance: ' + (drift ? drift + ' of ' + users.length + ' accounts have drift' : 'clean across ' + users.length + ' accounts'));
process.exit(out.errors.length ? 1 : 0);
