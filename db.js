'use strict';
// renatel.shop database on MySQL / MariaDB (Hostinger). Same functions, arguments and answers as the Supabase
// functions it replaces, so server.js and store.js call it exactly like before.
//
// Turned on by environment variables (without DB_NAME the server keeps using Supabase):
//   DB_NAME, DB_USER, DB_PASSWORD      from hPanel -> Databases (the same database as Tessa POS; own rs_ tables)
//   DB_HOST (default 127.0.0.1), DB_PORT (default 3306)
// site_secrets is shared with Tessa POS, as it was on Supabase (mail, SMS and Paystack accounts).
// Nothing is read or saved before the data has been copied and checked (see copy.js): a half-filled shop is never shown.
const crypto = require('crypto');
const zlib = require('zlib');

const on = () => !!(process.env.DB_NAME && process.env.DB_USER && process.env.DB_PASSWORD);

const OPT = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin';
const TABLES = {
  rs_meta: `k VARCHAR(40) NOT NULL PRIMARY KEY, n BIGINT NOT NULL`,
  rs_docs: `c VARCHAR(60) NOT NULL, id VARCHAR(190) NOT NULL, d LONGTEXT NULL, x TINYINT NOT NULL, rev BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (c, id), KEY rs_docs_rev (rev)`,
  rs_backups: `id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, created_at BIGINT NOT NULL, device VARCHAR(80) NOT NULL, device_name VARCHAR(80) NULL, sha256 VARCHAR(64) NULL, size_bytes BIGINT NULL, counts TEXT NULL, data LONGBLOB NOT NULL, KEY rs_backups_at (device, created_at)`,
  rs_photos: `k VARCHAR(80) NOT NULL PRIMARY KEY, mime VARCHAR(40) NOT NULL, data LONGTEXT NOT NULL, created_at BIGINT NOT NULL`,
  rs_accounts: `phone VARCHAR(40) NOT NULL PRIMARY KEY, data LONGTEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL`,
  rs_otp: `k VARCHAR(190) NOT NULL PRIMARY KEY, h TEXT NOT NULL, exp BIGINT NOT NULL, tries INT NOT NULL, sent BIGINT NOT NULL`,
  rs_jobs: `k VARCHAR(200) NOT NULL PRIMARY KEY, at BIGINT NOT NULL`,
  site_secrets: `name VARCHAR(60) NOT NULL PRIMARY KEY, value TEXT NOT NULL, updated_at BIGINT NOT NULL`
};

// ---- connection ----
let pool = null, ready = null;
function getPool() {
  if (!pool) pool = require('mysql2/promise').createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    charset: 'utf8mb4_bin', connectionLimit: +process.env.DB_POOL || 3, maxIdle: 2, idleTimeout: 60000, enableKeepAlive: true, connectTimeout: 15000, decimalNumbers: true
  });
  return pool;
}
async function setup() {
  if (!ready) ready = (async () => { for (const [n, cols] of Object.entries(TABLES)) await getPool().query('CREATE TABLE IF NOT EXISTS ' + n + ' (' + cols + ') ' + OPT); })().catch((e) => { ready = null; throw e; });
  return ready;
}
const RETRY = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
// Everything inside fn is saved together or not at all. A deadlock is rolled back by MySQL, so it is safe to run again.
async function tx(fn) {
  for (let t = 1; ; t++) {
    const con = await getPool().getConnection(); let bad = false;
    try {
      await con.beginTransaction();
      const out = await fn(wrap(con)); await con.commit(); return out;
    } catch (e) {
      try { await con.rollback(); } catch (e2) { bad = true; }
      if (t < 4 && RETRY.has(e.code)) { await new Promise((r) => setTimeout(r, 30 * t + Math.random() * 50)); continue; }
      throw e;
    } finally { if (bad) con.destroy(); else con.release(); }
  }
}
const clean = (a) => (a || []).map((v) => (v === undefined ? null : typeof v === 'boolean' ? +v : v));
const wrap = (c) => ({
  all: async (sql, a) => (await c.execute(sql, clean(a)))[0],
  one: async (sql, a) => (await c.execute(sql, clean(a)))[0][0] || null,
  run: async (sql, a) => (await c.execute(sql, clean(a)))[0]
});
const db = () => wrap(getPool());

// ---- helpers ----
const parse = (s) => (s === null || s === undefined ? null : JSON.parse(s));
const iso = (n) => new Date(Number(n)).toISOString();
const int = (v, d) => { const n = Math.trunc(Number(v)); return v === null || v === undefined || !Number.isFinite(n) ? d : n; };
const cut = (s, n) => [...String(s)].slice(0, n).join('');
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const DAY = 864e5;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// Same content, whatever the order of the keys.
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const k = Object.keys(a); return k.length === Object.keys(b).length && k.every((x) => Object.prototype.hasOwnProperty.call(b, x) && same(a[x], b[x]));
}
// One change at a time: the counter row is locked until the change is saved.
async function next(q) { const r = Number((await q.one("SELECT n FROM rs_meta WHERE k = 'rev' FOR UPDATE")).n) + 1; await q.run("UPDATE rs_meta SET n = ? WHERE k = 'rev'", [r]); return r; }
const hold = (q) => q.one("SELECT n FROM rs_meta WHERE k = 'rev' FOR UPDATE");
const getDoc = async (q, c, id) => { const r = await q.one('SELECT d, x, rev FROM rs_docs WHERE c = ? AND id = ?', [c, id]); return r && { d: parse(r.d), x: !!r.x, rev: Number(r.rev) }; };
const setDoc = (q, c, id, d, rev) => q.run('UPDATE rs_docs SET d = ?, x = 0, rev = ?, updated_at = ? WHERE c = ? AND id = ?', [JSON.stringify(d), rev, Date.now(), c, id]);

const F = {
  // ---- documents ----
  async shop_db_pull(a) {
    const since = int(a.p_since, 0), L = await db().all('SELECT c, id, d, x, rev FROM rs_docs WHERE rev > ? ORDER BY rev LIMIT 500', [since]);
    return { docs: L.map((r) => ({ c: r.c, id: r.id, d: r.x ? null : parse(r.d), x: !!r.x, rev: Number(r.rev) })), rev: L.length ? Number(L[L.length - 1].rev) : since, more: L.length === 500 };
  },
  async shop_db_get(a) { const r = await getDoc(db(), a.p_col, a.p_id); return r && !r.x ? r.d : null; },
  shop_db_put(a) {
    const data = JSON.parse(JSON.stringify(a.p_data === undefined ? null : a.p_data));
    if (!/^[a-zA-Z_]{1,40}$/.test(a.p_col) || !/^[A-Za-z0-9_.-]{1,120}$/.test(a.p_id) || !isObj(data)) throw new Error('bad document');
    return tx(async (q) => {
      await hold(q); const cur = await getDoc(q, a.p_col, a.p_id);
      if (cur && !cur.x && same(cur.d, data)) return { ok: true, rev: cur.rev, same: true };
      const r = await next(q);
      if (cur) await setDoc(q, a.p_col, a.p_id, data, r);
      else await q.run('INSERT INTO rs_docs (c, id, d, x, rev, updated_at) VALUES (?, ?, ?, 0, ?, ?)', [a.p_col, a.p_id, JSON.stringify(data), r, Date.now()]);
      return { ok: true, rev: r };
    });
  },
  shop_db_del(a) {
    return tx(async (q) => {
      await hold(q); const cur = await getDoc(q, a.p_col, a.p_id); if (!cur || cur.x) return { ok: true, rev: null };
      const r = await next(q); await q.run('UPDATE rs_docs SET x = 1, d = NULL, rev = ?, updated_at = ? WHERE c = ? AND id = ?', [r, Date.now(), a.p_col, a.p_id]); return { ok: true, rev: r };
    });
  },
  shop_ids(a) {
    const n = clamp(int(a.p_n, 1), 1, 200);
    return tx(async (q) => { const v = Number((await q.one("SELECT n FROM rs_meta WHERE k = 'ids' FOR UPDATE")).n); await q.run("UPDATE rs_meta SET n = ? WHERE k = 'ids'", [v + n]); return Array.from({ length: n }, (_, i) => v + 1 + i); });
  },
  web_order_claim(a) {
    return tx(async (q) => {
      await hold(q); const cur = await getDoc(q, 'webOrders', a.p_ref); if (!cur || cur.x || cur.d.status !== 'pending') return false;
      await setDoc(q, 'webOrders', a.p_ref, Object.assign(cur.d, { status: 'processing' }), await next(q)); return true;
    });
  },
  web_stock_take(a) {
    if (!['products', 'accra_products'].includes(a.p_col)) throw new Error('bad collection');
    const qty = Number(a.p_qty); if (!Number.isFinite(qty)) throw new Error('bad quantity');
    return tx(async (q) => {
      await hold(q); const cur = await getDoc(q, a.p_col, a.p_id); if (!cur || cur.x) return null;
      const st = Number(cur.d.stock === undefined || cur.d.stock === null ? 0 : cur.d.stock); if (!Number.isFinite(st)) throw new Error('bad stock');
      if (!(qty < 0 || st >= qty)) return null;
      cur.d.stock = Math.round((st - qty) * 1e6) / 1e6; await setDoc(q, a.p_col, a.p_id, cur.d, await next(q)); return cur.d;
    });
  },

  // ---- backups (kept compressed) ----
  site_backup_save(a) {
    const raw = a.raw !== undefined ? a.raw : JSON.stringify(a.p_data), now = Date.now(); if (!a.p_device || !raw) throw new Error('missing device or data');
    return tx(async (q) => {
      await hold(q); const last = await q.one('SELECT sha256 FROM rs_backups WHERE device = ? ORDER BY created_at DESC, id DESC LIMIT 1', [a.p_device]);
      if (last && last.sha256 === a.p_sha) return { ok: true, skipped: true };
      const r = await q.run('INSERT INTO rs_backups (created_at, device, device_name, sha256, size_bytes, counts, data) VALUES (?, ?, ?, ?, ?, ?, ?)', [now, cut(a.p_device, 80), a.p_name === null || a.p_name === undefined ? null : cut(a.p_name, 80), a.p_sha, a.p_size, JSON.stringify(a.p_counts === undefined ? null : a.p_counts), zlib.gzipSync(raw)]);
      // keep everything from the last 2 days, then the newest of each day for 90 days
      const seen = new Set();
      for (const b of await q.all('SELECT id, created_at FROM rs_backups WHERE device = ? ORDER BY created_at DESC, id DESC', [a.p_device])) {
        const at = Number(b.created_at), k = iso(at).slice(0, 10), first = !seen.has(k); seen.add(k);
        if (at < now - 2 * DAY && (at < now - 90 * DAY || !first)) await q.run('DELETE FROM rs_backups WHERE id = ?', [b.id]);
      }
      return { ok: true, id: Number(r.insertId) };
    });
  },
  async site_backup_list() {
    return (await db().all('SELECT id, created_at, device, device_name, sha256, size_bytes, counts FROM rs_backups ORDER BY created_at DESC, id DESC LIMIT 300'))
      .map((r) => ({ id: Number(r.id), created_at: iso(r.created_at), device: r.device, device_name: r.device_name, sha256: r.sha256, size_bytes: r.size_bytes === null ? null : Number(r.size_bytes), counts: parse(r.counts) }));
  },
  async site_backup_get(a) { const r = await db().one('SELECT data FROM rs_backups WHERE id = ?', [a.p_id]); return r ? JSON.parse(zlib.gunzipSync(r.data).toString('utf8')) : null; },

  // ---- photos, customer accounts ----
  async shop_photo_put(a) {
    if (!/^[a-f0-9]{24}$/.test(a.p_key) || !['image/jpeg', 'image/png', 'image/webp'].includes(a.p_mime) || String(a.p_data).length > 1500000) throw new Error('bad photo');
    await db().run('INSERT IGNORE INTO rs_photos (k, mime, data, created_at) VALUES (?, ?, ?, ?)', [a.p_key, a.p_mime, a.p_data, Date.now()]); return { ok: true, key: a.p_key };
  },
  async shop_photo_get(a) { const r = await db().one('SELECT mime, data FROM rs_photos WHERE k = ?', [a.p_key]); return r && { mime: r.mime, data: r.data }; },
  async web_acct_get(a) { const r = await db().one('SELECT data FROM rs_accounts WHERE phone = ?', [a.p_phone]); return r ? parse(r.data) : null; },
  async web_acct_put(a) {
    const ok = isObj(a.p_data) && /^0[0-9]{9}$/.test(a.p_phone); if (a.p_new && !ok) throw new Error('bad account');
    const now = Date.now(), d = JSON.stringify(a.p_data);
    if (a.p_new) return (await db().run('INSERT IGNORE INTO rs_accounts (phone, data, created_at, updated_at) VALUES (?, ?, ?, ?)', [a.p_phone, d, now, now])).affectedRows > 0 ? { ok: true } : { ok: false, exists: true };
    return tx(async (q) => {
      if (!(await q.one('SELECT phone FROM rs_accounts WHERE phone = ? FOR UPDATE', [a.p_phone]))) return { ok: false, missing: true };
      if (!ok) throw new Error('bad account');
      await q.run('UPDATE rs_accounts SET data = ?, updated_at = ? WHERE phone = ?', [d, now, a.p_phone]); return { ok: true };
    });
  },
  async web_acct_list() {
    return (await db().all('SELECT phone, data, created_at FROM rs_accounts ORDER BY created_at DESC')).map((r) => { const d = parse(r.data) || {};
      return { phone: r.phone, name: d.name === undefined ? null : d.name, email: d.email || '', region: d.region || '', branch: d.branch || '', created: iso(r.created_at), orders: Array.isArray(d.orders) ? d.orders.length : 0, blocked: d.blocked === true || d.blocked === 'true' }; });
  },

  // ---- private keys, codes, one-time jobs ----
  async site_secret_get(a) { const r = await db().one('SELECT value FROM site_secrets WHERE name = ?', [a.p_name]); return r ? r.value : null; },
  async site_secret_set(a) {
    const rule = { paystack_secret: [/^sk_(test|live)_[A-Za-z0-9]{20,100}$/, 'bad key'], usms_token: [/^[0-9]+\|[A-Za-z0-9]{20,120}$/, 'bad token'], usms_sender: [/^[A-Za-z0-9 ]{2,11}$/, 'bad sender'] }[a.p_name];
    if (!rule) throw new Error('not allowed');
    if (!a.p_value) await db().run('DELETE FROM site_secrets WHERE name = ?', [a.p_name]);
    else { if (!rule[0].test(a.p_value)) throw new Error(rule[1]); await db().run('REPLACE INTO site_secrets (name, value, updated_at) VALUES (?, ?, ?)', [a.p_name, a.p_value, Date.now()]); }
    return { ok: true };
  },
  async otp_set(a) {
    const now = Date.now(); await db().run('DELETE FROM rs_otp WHERE exp < ?', [now - DAY]);
    await db().run('REPLACE INTO rs_otp (k, h, exp, tries, sent) VALUES (?, ?, ?, 0, ?)', [a.p_k, a.p_h, now + clamp(int(a.p_minutes, 1), 1, 60) * 60000, now]); return { ok: true };
  },
  async otp_get(a) { const r = await db().one('SELECT h, exp, tries, sent FROM rs_otp WHERE k = ?', [a.p_k]); return r && { h: r.h, exp: Number(r.exp), tries: r.tries, sent: Number(r.sent) }; },
  async otp_mark(a) { await db().run(a.p_try ? 'UPDATE rs_otp SET tries = tries + 1 WHERE k = ?' : 'DELETE FROM rs_otp WHERE k = ?', [a.p_k]); return { ok: true }; },
  async job_once(a) {
    if (Math.random() < 0.01) await db().run('DELETE FROM rs_jobs WHERE at < ?', [Date.now() - 120 * DAY]);
    return (await db().run('INSERT IGNORE INTO rs_jobs (k, at) VALUES (?, ?)', [cut(a.p_k, 200), Date.now()])).affectedRows > 0;
  }
};

let copied = false;
async function isCopied() { await setup(); if (!copied) copied = !!(await db().one("SELECT n FROM rs_meta WHERE k = 'copied'")); return copied; }
async function call(fn, args) {
  const f = Object.prototype.hasOwnProperty.call(F, fn) ? F[fn] : null; if (!f) throw new Error('Unknown database function ' + fn);
  if (!(await isCopied())) throw new Error('The shop data has not been copied from Supabase yet.');
  const v = await f(args || {}); return v === undefined ? null : v;
}
module.exports = { on, call, setup, tx, getPool, isCopied, same, TABLES, names: Object.keys(F) };
