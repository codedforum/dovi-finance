'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = path.join(__dirname, 'migrations');

// columns this release needs, added only when missing, so a database that already has them (a restore) still boots
const PREF_COLUMNS = [
  ['push_amounts', 'INTEGER NOT NULL DEFAULT 0'],
  ['links', 'INTEGER NOT NULL DEFAULT 1'],
  ['news', 'INTEGER NOT NULL DEFAULT 1'],
];
function ensureColumns(db, table, cols) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) return;
  const have = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map((c) => c.name));
  for (const [name, decl] of cols) if (!have.has(name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + decl);
}

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set(db.prepare('SELECT version FROM schema_version').all().map((r) => r.version));
  const files = fs.readdirSync(MIGRATIONS).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  for (const f of files) {
    const v = Number(f.split('_')[0]);
    if (applied.has(v)) continue;
    db.exec('BEGIN');
    try {
      db.exec(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(v, Date.now());
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  ensureColumns(db, 'notification_prefs', PREF_COLUMNS);
  return db;
}

const txDepth = new WeakMap();

function begin(db) {
  const d = txDepth.get(db) || 0;
  if (d === 0) db.exec('BEGIN IMMEDIATE');
  else db.exec('SAVEPOINT dovi_tx_' + d);
  txDepth.set(db, d + 1);
}

function commit(db) {
  const d = txDepth.get(db) || 0;
  if (d <= 0) return;
  if (d === 1) db.exec('COMMIT');
  else db.exec('RELEASE dovi_tx_' + (d - 1));
  txDepth.set(db, d - 1);
}

function rollback(db) {
  const d = txDepth.get(db) || 0;
  if (d <= 0) return;
  if (d === 1) db.exec('ROLLBACK');
  else {
    try { db.exec('ROLLBACK TO dovi_tx_' + (d - 1)); } catch { /* already rolled back */ }
    try { db.exec('RELEASE dovi_tx_' + (d - 1)); } catch { /* already released */ }
  }
  txDepth.set(db, d - 1);
}

function tx(db, fn) {
  begin(db);
  try { const r = fn(); commit(db); return r; } catch (e) { rollback(db); throw e; }
}

async function txAsync(db, fn) {
  begin(db);
  try { const r = await fn(); commit(db); return r; } catch (e) { rollback(db); throw e; }
}

module.exports = { ensureColumns, openDb, tx, txAsync, begin, commit, rollback };
