'use strict';
// Test stand-in for mysql2/promise: runs db.js on SQLite in memory. It checks the logic, not MySQL itself.
const { DatabaseSync } = require('node:sqlite');
const Module = require('module');
const lite = new DatabaseSync(process.env.FAKE_DB || ':memory:'); lite.exec('PRAGMA busy_timeout = 4000');
const tr = (s) => s.replace(/ FOR UPDATE/g, '').replace(/INSERT IGNORE/g, 'INSERT OR IGNORE')
  .replace(/BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY/g, 'INTEGER PRIMARY KEY AUTOINCREMENT').replace(/, UNIQUE KEY \w+ (\([^)]*\))/g, ', UNIQUE $1').replace(/, KEY \w+ \([^)]*\)/g, '').replace(/\) ENGINE=.*$/s, ')');
function exec(sql, args, on = lite) {
  if (/GET_LOCK|RELEASE_LOCK/.test(sql)) return [[{ ok: 1 }]];
  const q = tr(sql);
  if (/^CREATE/.test(q)) { on.exec(q); return [{}]; }
  const st = on.prepare(q);
  try {
    if (/^SELECT/.test(q)) return [st.all(...(args || [])).map((r) => { for (const k in r) if (r[k] instanceof Uint8Array) r[k] = Buffer.from(r[k]); return r; })];
    const r = st.run(...(args || [])); return [{ affectedRows: Number(r.changes), insertId: Number(r.lastInsertRowid) }];
  } catch (e) { if (/UNIQUE/.test(e.message)) e.code = 'ER_DUP_ENTRY'; throw e; }
}
let chain = Promise.resolve(); // one transaction at a time
const base = { execute: async (s, a) => exec(s, a), query: async (s, a) => exec(s, a) };
const pool = Object.assign({}, base, { end: async () => {}, getConnection: async () => {
  let free = () => {}; // connections are shared; only transactions wait for each other
  return Object.assign({}, base, { beginTransaction: async () => { const prev = chain; chain = new Promise((r) => (free = r)); await prev; lite.exec('BEGIN'); }, commit: async () => { lite.exec('COMMIT'); free(); }, rollback: async () => { lite.exec('ROLLBACK'); free(); }, release: () => {}, destroy: () => free() });
} });
const orig = Module._load;
Module._load = function (n, ...r) { return n === 'mysql2/promise' ? { createPool: () => pool, createConnection: async (o) => { const f = o && process.env['FAKE_DB_' + o.database]; if (!f) return pool; const d = new DatabaseSync(f), run = async (s, a) => (/^(START|COMMIT)/.test(s) ? [{}] : exec(s, a, d)); return { execute: run, query: run, end: async () => d.close() }; } } : orig.call(this, n, ...r); };
