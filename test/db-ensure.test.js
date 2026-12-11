'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../server/db');

test('migration 049: boots on a fresh DB, and on a DB that already has the new columns and table', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dovi-mig-'));
  const f = path.join(dir, 'a.db');
  const db = openDb(f);
  const cols = () => db.prepare('PRAGMA table_info(notification_prefs)').all().map((c) => c.name);
  for (const c of ['push_amounts', 'links', 'news']) assert.ok(cols().includes(c), c);
  db.close();
  // simulate a restored DB where the columns exist but 049 is not recorded as applied
  const db2 = openDb(f);
  db2.prepare('DELETE FROM schema_version WHERE version = 49').run();
  db2.close();
  const db3 = openDb(f);
  assert.ok(db3.prepare('SELECT 1 FROM schema_version WHERE version = 49').get(), '049 re-applied without a duplicate column error');
  for (const c of ['push_amounts', 'links', 'news']) assert.equal(cols3(db3).filter((x) => x === c).length, 1, c);
  db3.close();
});
const cols3 = (db) => db.prepare('PRAGMA table_info(notification_prefs)').all().map((c) => c.name);
