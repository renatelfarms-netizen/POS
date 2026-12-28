'use strict';
// Tessa POS database on MySQL / MariaDB (Hostinger). Same functions, arguments and answers as the
// Supabase functions in schema*.sql, so server.js and store.js call it exactly like before.
//
// Turned on by environment variables (without DB_NAME the server keeps using Supabase):
//   DB_NAME, DB_USER, DB_PASSWORD      from hPanel -> Databases
//   DB_HOST (default 127.0.0.1), DB_PORT (default 3306)
//
// JSON documents are kept as text; times are kept as milliseconds since 1970 (UTC).
const crypto = require('crypto');
const zlib = require('zlib');

const on = () => !!(process.env.DB_NAME && process.env.DB_USER && process.env.DB_PASSWORD);

const OPT = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin';
const TABLES = {
  mt_shops: `id CHAR(36) NOT NULL PRIMARY KEY, slug VARCHAR(60) NOT NULL, name TEXT NOT NULL, owner_name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NULL,
    status VARCHAR(20) NOT NULL, created_at BIGINT NOT NULL, trial_ends BIGINT NOT NULL, paid_until BIGINT NULL, note TEXT NULL, sms_plan INT NOT NULL, sms_until BIGINT NULL, UNIQUE KEY mt_shops_slug (slug)`,
  mt_seq: `shop_id CHAR(36) NOT NULL PRIMARY KEY, rev BIGINT NOT NULL, ids BIGINT NOT NULL, snap_rev BIGINT NULL`,
  mt_docs: `shop_id CHAR(36) NOT NULL, c VARCHAR(60) NOT NULL, id VARCHAR(190) NOT NULL, d LONGTEXT NULL, x TINYINT NOT NULL, rev BIGINT NOT NULL, PRIMARY KEY (shop_id, c, id), KEY mt_docs_rev (shop_id, rev)`,
  mt_backups: `id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, shop_id CHAR(36) NOT NULL, created_at BIGINT NOT NULL, device VARCHAR(190) NULL, device_name TEXT NULL, sha256 VARCHAR(64) NULL, size_bytes BIGINT NULL, counts TEXT NULL, data LONGBLOB NULL, KEY mt_backups_shop (shop_id, created_at)`,
  mt_photos: `shop_id CHAR(36) NOT NULL, \`key\` VARCHAR(80) NOT NULL, mime VARCHAR(40) NOT NULL, data LONGTEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (shop_id, \`key\`)`,
  mt_accounts: `shop_id CHAR(36) NOT NULL, phone VARCHAR(40) NOT NULL, data LONGTEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (shop_id, phone)`,
  mt_ssecrets: `shop_id CHAR(36) NOT NULL, name VARCHAR(60) NOT NULL, value TEXT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (shop_id, name)`,
  mt_otp: `shop_id CHAR(36) NOT NULL, k VARCHAR(190) NOT NULL, h TEXT NOT NULL, exp BIGINT NOT NULL, tries INT NOT NULL, sent BIGINT NOT NULL, PRIMARY KEY (shop_id, k)`,
  mt_jobs: `shop_id CHAR(36) NOT NULL, k VARCHAR(200) NOT NULL, at BIGINT NOT NULL, PRIMARY KEY (shop_id, k), KEY mt_jobs_at (at)`,
  mt_hits: `k CHAR(64) NOT NULL PRIMARY KEY, n INT NOT NULL, at BIGINT NOT NULL, until_at BIGINT NOT NULL, KEY mt_hits_at (at)`,
  mt_msgs: `id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(20) NOT NULL, title VARCHAR(120) NOT NULL, body TEXT NOT NULL, shops LONGTEXT NULL, who VARCHAR(20) NOT NULL, popup TINYINT NOT NULL, created_at BIGINT NOT NULL, gone_at BIGINT NULL, KEY mt_msgs_at (created_at)`,
  mt_msg_seen: `shop_id CHAR(36) NOT NULL, msg_id BIGINT NOT NULL, staff_id BIGINT NOT NULL, seen_at BIGINT NOT NULL, PRIMARY KEY (shop_id, msg_id, staff_id), KEY mt_msg_seen_msg (msg_id)`,
  mt_kv: `k VARCHAR(60) NOT NULL PRIMARY KEY, v LONGTEXT NOT NULL, updated_at BIGINT NOT NULL`,
  site_secrets: `name VARCHAR(60) NOT NULL PRIMARY KEY, value TEXT NOT NULL, updated_at BIGINT NOT NULL`,
  mt_sms: `shop_id CHAR(36) NOT NULL, ym CHAR(7) NOT NULL, used INT NOT NULL, PRIMARY KEY (shop_id, ym)`,
  mt_sms_orders: `id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, shop_id CHAR(36) NOT NULL, gh DECIMAL(12,2) NOT NULL, sms INT NOT NULL, months INT NOT NULL, txid VARCHAR(60) NOT NULL, payer VARCHAR(80) NOT NULL, phone VARCHAR(20) NOT NULL, by_name VARCHAR(80) NOT NULL,
    status VARCHAR(20) NOT NULL, note VARCHAR(200) NOT NULL, at BIGINT NOT NULL, done_at BIGINT NULL, KEY mt_sms_orders_shop (shop_id, at)`
};
const SHOP_TABLES = ['mt_docs', 'mt_seq', 'mt_backups', 'mt_photos', 'mt_accounts', 'mt_ssecrets', 'mt_otp', 'mt_jobs', 'mt_sms', 'mt_sms_orders', 'mt_msg_seen'];

// ---- connection ----
let pool = null, ready = null;
function getPool() {
  if (!pool) pool = require('mysql2/promise').createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    charset: 'utf8mb4_bin', connectionLimit: +process.env.DB_POOL || 4, maxIdle: 2, idleTimeout: 60000, enableKeepAlive: true, connectTimeout: 15000, decimalNumbers: true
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
const iso = (n) => (n === null || n === undefined ? null : new Date(Number(n)).toISOString());
const ms = (v) => { if (v === null || v === undefined || v === '') return null; const n = Date.parse(v); if (!Number.isFinite(n)) throw new Error('bad date'); return n; };
const int = (v, d) => { const n = Math.trunc(Number(v)); return v === null || v === undefined || !Number.isFinite(n) ? d : n; };
const cut = (s, n) => [...String(s === null || s === undefined ? '' : s)].slice(0, n).join('');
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
const hasStaff = (d) => !!d && Array.isArray(d.staff) && d.staff.length > 0;
const plain = (d) => JSON.parse(JSON.stringify(d === undefined ? null : d));
const shopRow = (r) => r && ({ id: r.id, slug: r.slug, name: r.name, owner_name: r.owner_name, email: r.email, phone: r.phone, status: r.status, created_at: iso(r.created_at), trial_ends: iso(r.trial_ends), paid_until: iso(r.paid_until), note: r.note, sms_plan: r.sms_plan, sms_until: iso(r.sms_until) });
const orderRow = (r) => r && ({ id: Number(r.id), shop_id: r.shop_id, gh: Number(r.gh), sms: r.sms, months: r.months, txid: r.txid, payer: r.payer, phone: r.phone, by_name: r.by_name, status: r.status, note: r.note, at: iso(r.at), done_at: iso(r.done_at) });

// One change at a time per shop: the shop's row in mt_seq is locked until the change is saved.
async function lock(q, shop) {
  let s = await q.one('SELECT rev, ids FROM mt_seq WHERE shop_id = ? FOR UPDATE', [shop]);
  if (!s) {
    if (!(await q.one('SELECT id FROM mt_shops WHERE id = ?', [shop]))) throw new Error('no such shop');
    await q.run('INSERT IGNORE INTO mt_seq (shop_id, rev, ids) VALUES (?, 0, 100)', [shop]);
    s = await q.one('SELECT rev, ids FROM mt_seq WHERE shop_id = ? FOR UPDATE', [shop]);
  }
  let rev = Number(s.rev);
  return { ids: Number(s.ids), next: async () => { rev++; await q.run('UPDATE mt_seq SET rev = ? WHERE shop_id = ?', [rev, shop]); return rev; } };
}
const getDoc = async (q, shop, c, id) => { const r = await q.one('SELECT d, x, rev FROM mt_docs WHERE shop_id = ? AND c = ? AND id = ?', [shop, c, id]); return r && { d: parse(r.d), x: !!r.x, rev: Number(r.rev) }; };
const setDoc = (q, shop, c, id, d, rev) => q.run('UPDATE mt_docs SET d = ?, x = 0, rev = ? WHERE shop_id = ? AND c = ? AND id = ?', [JSON.stringify(d), rev, shop, c, id]);
const touch = (q, shop, c, id, rev) => q.run('UPDATE mt_docs SET rev = ? WHERE shop_id = ? AND c = ? AND id = ?', [rev, shop, c, id]);
const kv = async (k) => { const r = await db().one('SELECT v FROM mt_kv WHERE k = ?', [k]); return r ? r.v : null; };
const siteSecret = async (n) => { const r = await db().one('SELECT value FROM site_secrets WHERE name = ?', [n]); return r ? r.value : null; };
const hitKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
const KV = new Set(['admin_2fa', 'admin_pw', 'shared_sms', 'shared_pay', 'nudge']);
const smsFree = async () => { const c = parse(await kv('shared_sms')) || {}; return Math.max(0, int(c.free, 10)); };
const month = () => new Date().toISOString().slice(0, 7);

const F = {
  // ---- shops ----
  async mt_shop_create(a) {
    const id = crypto.randomUUID(), now = Date.now();
    try {
      return await tx(async (q) => {
        if (await q.one('SELECT id FROM mt_shops WHERE slug = ?', [a.p_slug])) return { error: 'taken' };
        await q.run('INSERT INTO mt_shops (id, slug, name, owner_name, email, phone, status, created_at, trial_ends, paid_until, note, sms_plan, sms_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, NULL)',
          [id, a.p_slug, a.p_name, a.p_owner, a.p_email, a.p_phone || '', 'active', now, now + clamp(int(a.p_trial_days, 1), 1, 365) * DAY, '']);
        await q.run('INSERT INTO mt_seq (shop_id, rev, ids) VALUES (?, 0, 100)', [id]);
        return shopRow(await q.one('SELECT * FROM mt_shops WHERE id = ?', [id]));
      });
    } catch (e) { if (e.code === 'ER_DUP_ENTRY') return { error: 'taken' }; throw e; } // two sign-ups for the same link at once
  },
  async mt_shop_by_slug(a) { return shopRow(await db().one('SELECT * FROM mt_shops WHERE slug = ?', [a.p_slug])); },
  async mt_shop_list() { return (await db().all('SELECT * FROM mt_shops ORDER BY created_at DESC, id')).map(shopRow); },
  mt_shop_set(a) {
    const p = a.p_patch || {}, set = [], v = [], put = (k, x) => { set.push(k + ' = ?'); v.push(x); };
    if ('status' in p) { if (!['active', 'suspended'].includes(p.status)) throw new Error('bad status'); put('status', p.status); }
    if ('trial_ends' in p) put('trial_ends', ms(p.trial_ends));
    if ('paid_until' in p) put('paid_until', ms(p.paid_until));
    if ('note' in p) put('note', p.note);
    if ('sms_plan' in p) put('sms_plan', Math.max(0, int(p.sms_plan, 0)));
    if ('sms_until' in p) put('sms_until', ms(p.sms_until));
    return tx(async (q) => {
      if (set.length) await q.run('UPDATE mt_shops SET ' + set.join(', ') + ' WHERE id = ?', [...v, a.p_id]);
      return shopRow(await q.one('SELECT * FROM mt_shops WHERE id = ?', [a.p_id]));
    });
  },
  mt_shop_delete(a) {
    return tx(async (q) => { for (const t of SHOP_TABLES) await q.run('DELETE FROM ' + t + ' WHERE shop_id = ?', [a.p_id]); await q.run('DELETE FROM mt_shops WHERE id = ?', [a.p_id]); return { ok: true }; });
  },
  async mt_revs() { const o = {}; for (const r of await db().all('SELECT shop_id, rev FROM mt_seq')) o[r.shop_id] = Number(r.rev); return o; },

  // ---- documents ----
  async mt_db_pull(a) {
    const since = int(a.p_since, 0), L = await db().all('SELECT c, id, d, x, rev FROM mt_docs WHERE shop_id = ? AND rev > ? ORDER BY rev LIMIT 500', [a.p_shop, since]);
    return { docs: L.map((r) => ({ c: r.c, id: r.id, d: r.x ? null : parse(r.d), x: !!r.x, rev: Number(r.rev) })), rev: L.length ? Number(L[L.length - 1].rev) : since, more: L.length === 500 };
  },
  async mt_db_get(a) { const r = await getDoc(db(), a.p_shop, a.p_col, a.p_id); return r && !r.x ? r.d : null; },
  mt_db_put(a) {
    const data = plain(a.p_data);
    return tx(async (q) => {
      const L = await lock(q, a.p_shop), cur = await getDoc(q, a.p_shop, a.p_col, a.p_id);
      if (cur && !cur.x && same(cur.d, data)) return { ok: true, rev: cur.rev, same: true };
      // Guard: never let a blank/default shop record replace one that has staff accounts.
      if (a.p_col === 'shop' && a.p_id === 'main' && cur && !cur.x && hasStaff(cur.d) && !hasStaff(data)) {
        const r = await L.next(); await touch(q, a.p_shop, a.p_col, a.p_id, r); return { ok: true, rev: r, kept: true }; // devices re-pull the good copy
      }
      const r = await L.next();
      if (cur) await setDoc(q, a.p_shop, a.p_col, a.p_id, data, r);
      else await q.run('INSERT INTO mt_docs (shop_id, c, id, d, x, rev) VALUES (?, ?, ?, ?, 0, ?)', [a.p_shop, a.p_col, a.p_id, JSON.stringify(data), r]);
      return { ok: true, rev: r };
    });
  },
  mt_db_del(a) {
    return tx(async (q) => {
      const L = await lock(q, a.p_shop), cur = await getDoc(q, a.p_shop, a.p_col, a.p_id);
      if (!cur || cur.x) return { ok: true, rev: null };
      const r = await L.next();
      // Guard: never delete a shop record that still has staff accounts.
      if (a.p_col === 'shop' && a.p_id === 'main' && hasStaff(cur.d)) { await touch(q, a.p_shop, a.p_col, a.p_id, r); return { ok: true, rev: r, kept: true }; }
      await q.run('UPDATE mt_docs SET x = 1, d = NULL, rev = ? WHERE shop_id = ? AND c = ? AND id = ?', [r, a.p_shop, a.p_col, a.p_id]);
      return { ok: true, rev: r };
    });
  },
  mt_ids(a) {
    const n = clamp(int(a.p_n, 1), 1, 200);
    return tx(async (q) => { const L = await lock(q, a.p_shop); await q.run('UPDATE mt_seq SET ids = ? WHERE shop_id = ?', [L.ids + n, a.p_shop]); return Array.from({ length: n }, (_, i) => L.ids + 1 + i); });
  },
  mt_order_claim(a) {
    return tx(async (q) => {
      const L = await lock(q, a.p_shop), cur = await getDoc(q, a.p_shop, 'webOrders', a.p_ref);
      if (!cur || cur.x || !cur.d || cur.d.status !== 'pending') return false;
      await setDoc(q, a.p_shop, 'webOrders', a.p_ref, Object.assign(cur.d, { status: 'processing' }), await L.next()); return true;
    });
  },
  mt_stock_take(a) {
    if (!['products', 'accra_products'].includes(a.p_col)) throw new Error('bad collection');
    const qty = Number(a.p_qty); if (!Number.isFinite(qty)) throw new Error('bad quantity');
    return tx(async (q) => {
      const L = await lock(q, a.p_shop), cur = await getDoc(q, a.p_shop, a.p_col, a.p_id);
      if (!cur || cur.x || !isObj(cur.d)) return null;
      const st = Number(cur.d.stock === undefined || cur.d.stock === null ? 0 : cur.d.stock);
      if (!Number.isFinite(st)) throw new Error('bad stock');
      if (!(qty < 0 || st >= qty)) return null;
      cur.d.stock = Math.round((st - qty) * 1e6) / 1e6;
      await setDoc(q, a.p_shop, a.p_col, a.p_id, cur.d, await L.next()); return cur.d;
    });
  },

  // ---- backups (kept compressed) ----
  mt_backup_save(a) {
    const raw = a.raw !== undefined ? a.raw : JSON.stringify(a.p_data), now = Date.now();
    return tx(async (q) => {
      await lock(q, a.p_shop);
      const last = await q.one('SELECT sha256 FROM mt_backups WHERE shop_id = ? AND device = ? ORDER BY created_at DESC, id DESC LIMIT 1', [a.p_shop, a.p_device]);
      if (last && last.sha256 === a.p_sha) return { ok: true, skipped: true };
      const r = await q.run('INSERT INTO mt_backups (shop_id, created_at, device, device_name, sha256, size_bytes, counts, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [a.p_shop, now, a.p_device, a.p_name, a.p_sha, a.p_size, JSON.stringify(a.p_counts === undefined ? null : a.p_counts), zlib.gzipSync(raw)]);
      // keep everything from the last 2 days, then the newest of each day for 90 days (per device)
      const seen = new Set(), old = [];
      for (const b of await q.all('SELECT id, device, created_at FROM mt_backups WHERE shop_id = ? ORDER BY created_at DESC, id DESC', [a.p_shop])) {
        const at = Number(b.created_at), k = b.device + '|' + iso(at).slice(0, 10), first = !seen.has(k); seen.add(k);
        if (at < now - 2 * DAY && (at < now - 90 * DAY || !first)) old.push(b.id);
      }
      for (const id of old) await q.run('DELETE FROM mt_backups WHERE id = ?', [id]);
      return { ok: true, id: Number(r.insertId) };
    });
  },
  async mt_backup_list(a) {
    return (await db().all('SELECT id, created_at, device, device_name, sha256, size_bytes, counts FROM mt_backups WHERE shop_id = ? ORDER BY created_at DESC, id DESC', [a.p_shop]))
      .map((r) => ({ id: Number(r.id), created_at: iso(r.created_at), device: r.device, device_name: r.device_name, sha256: r.sha256, size_bytes: r.size_bytes === null ? null : Number(r.size_bytes), counts: parse(r.counts) }));
  },
  async mt_backup_get(a) { const r = await db().one('SELECT data FROM mt_backups WHERE shop_id = ? AND id = ?', [a.p_shop, a.p_id]); return r && r.data ? JSON.parse(zlib.gunzipSync(r.data).toString('utf8')) : null; },
  // Which shops changed since their last backup. Kept in the database, so a restarted server does not back every shop up again.
  async mt_snap_due() { return (await db().all('SELECT shop_id, rev FROM mt_seq WHERE snap_rev IS NULL OR snap_rev <> rev')).reduce((o, r) => { o[r.shop_id] = Number(r.rev); return o; }, {}); },
  async mt_snap_done(a) { await db().run('UPDATE mt_seq SET snap_rev = ? WHERE shop_id = ?', [a.p_rev, a.p_shop]); return { ok: true }; },

  // ---- photos ----
  async mt_photo_put(a) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(a.p_mime) || String(a.p_data).length > 1500000) throw new Error('bad photo');
    await db().run('INSERT IGNORE INTO mt_photos (shop_id, `key`, mime, data, created_at) VALUES (?, ?, ?, ?, ?)', [a.p_shop, a.p_key, a.p_mime, a.p_data, Date.now()]); return { ok: true, key: a.p_key };
  },
  async mt_photo_get(a) { const r = await db().one('SELECT mime, data FROM mt_photos WHERE shop_id = ? AND `key` = ?', [a.p_shop, a.p_key]); return r && { mime: r.mime, data: r.data }; },
  async mt_photo_count() { return { live: Number((await db().one('SELECT COUNT(*) n FROM mt_photos')).n), orig: 0 }; },
  async mt_photo_dump(a) {
    if (a.p_src !== 'live') return [];
    const [s, k] = [...String(a.p_after || '').split('/'), '', ''], n = clamp(int(a.p_limit, 20), 1, 50);
    return (await db().all('SELECT shop_id s, `key` k, mime m, data d FROM mt_photos WHERE shop_id > ? OR (shop_id = ? AND `key` > ?) ORDER BY shop_id, `key` LIMIT ' + n, [s, s, k])).map((r) => ({ s: r.s, k: r.k, m: r.m, d: r.d }));
  },

  // ---- customer accounts of the online shops ----
  async mt_acct_get(a) { const r = await db().one('SELECT data FROM mt_accounts WHERE shop_id = ? AND phone = ?', [a.p_shop, a.p_phone]); return r ? parse(r.data) : null; },
  mt_acct_put(a) {
    const now = Date.now(), d = JSON.stringify(a.p_data);
    return tx(async (q) => {
      await lock(q, a.p_shop); const cur = await q.one('SELECT phone FROM mt_accounts WHERE shop_id = ? AND phone = ?', [a.p_shop, a.p_phone]);
      if (a.p_new) { if (cur) return { ok: false, exists: true }; await q.run('INSERT INTO mt_accounts (shop_id, phone, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [a.p_shop, a.p_phone, d, now, now]); }
      else { if (!cur) return { ok: false, missing: true }; await q.run('UPDATE mt_accounts SET data = ?, updated_at = ? WHERE shop_id = ? AND phone = ?', [d, now, a.p_shop, a.p_phone]); }
      return { ok: true };
    });
  },
  async mt_acct_del(a) { return { ok: (await db().run('DELETE FROM mt_accounts WHERE shop_id = ? AND phone = ?', [a.p_shop, a.p_phone])).affectedRows > 0 }; },
  async mt_acct_list(a) {
    return (await db().all('SELECT phone, data, created_at FROM mt_accounts WHERE shop_id = ? ORDER BY created_at DESC', [a.p_shop])).map((r) => {
      const d = parse(r.data) || {};
      return { phone: r.phone, name: d.name === undefined ? null : d.name, email: d.email || '', region: d.region || '', branch: d.branch || '', created: iso(r.created_at), orders: Array.isArray(d.orders) ? d.orders.length : 0, blocked: d.blocked === true || d.blocked === 'true' };
    });
  },

  // ---- private keys, codes, one-time jobs, settings ----
  async mt_ssecret_get(a) { const r = await db().one('SELECT value FROM mt_ssecrets WHERE shop_id = ? AND name = ?', [a.p_shop, a.p_name]); return r ? r.value : null; },
  async mt_ssecret_set(a) {
    const rule = { paystack_secret: [/^sk_(test|live)_[A-Za-z0-9]{20,100}$/, 'bad key'], usms_token: [/^[0-9]+\|[A-Za-z0-9]{20,120}$/, 'bad token'], usms_sender: [/^[A-Za-z0-9 ]{2,11}$/, 'bad sender'] }[a.p_name];
    if (!rule) throw new Error('not allowed');
    if (!a.p_value) await db().run('DELETE FROM mt_ssecrets WHERE shop_id = ? AND name = ?', [a.p_shop, a.p_name]);
    else { if (!rule[0].test(a.p_value)) throw new Error(rule[1]); await db().run('REPLACE INTO mt_ssecrets (shop_id, name, value, updated_at) VALUES (?, ?, ?, ?)', [a.p_shop, a.p_name, a.p_value, Date.now()]); }
    return { ok: true };
  },
  async mt_secret_get(a) { return ['mail_api_token', 'mail_mailbox_id', 'mail_from'].includes(a.p_name) ? siteSecret(a.p_name) : null; },
  async mt_otp_set(a) {
    const now = Date.now(); await db().run('DELETE FROM mt_otp WHERE exp < ?', [now - DAY]);
    await db().run('REPLACE INTO mt_otp (shop_id, k, h, exp, tries, sent) VALUES (?, ?, ?, ?, 0, ?)', [a.p_shop, a.p_k, a.p_h, now + clamp(int(a.p_minutes, 1), 1, 60) * 60000, now]); return { ok: true };
  },
  async mt_otp_get(a) { const r = await db().one('SELECT h, exp, tries, sent FROM mt_otp WHERE shop_id = ? AND k = ?', [a.p_shop, a.p_k]); return r && { h: r.h, exp: Number(r.exp), tries: r.tries, sent: Number(r.sent) }; },
  async mt_otp_mark(a) { await db().run(a.p_try ? 'UPDATE mt_otp SET tries = tries + 1 WHERE shop_id = ? AND k = ?' : 'DELETE FROM mt_otp WHERE shop_id = ? AND k = ?', [a.p_shop, a.p_k]); return { ok: true }; },
  // Checks a code in one step, so many guesses at once can't get past the limit of 5. p_use = the code is used up when right.
  mt_otp_check(a) {
    return tx(async (q) => {
      const w = [a.p_shop, a.p_k], r = await q.one('SELECT h, exp, tries FROM mt_otp WHERE shop_id = ? AND k = ? FOR UPDATE', w);
      if (!r || Number(r.exp) < Date.now()) return 'expired';
      if (r.tries >= 5) { await q.run('DELETE FROM mt_otp WHERE shop_id = ? AND k = ?', w); return 'locked'; }
      if (r.h !== a.p_h) { await q.run('UPDATE mt_otp SET tries = tries + 1 WHERE shop_id = ? AND k = ?', w); return 4 - r.tries; }
      if (a.p_use) await q.run('DELETE FROM mt_otp WHERE shop_id = ? AND k = ?', w);
      return 'ok';
    });
  },
  // Limits on tries (logins, codes), shared by every server process and kept when the server sleeps.
  // p_keys: [{ k, max, win, lock }]: at most max tries in win ms, then closed for lock ms. Counted BEFORE the password is
  // checked; if any key is closed nothing is counted. Answer: how many ms to wait (0 = go on). Keys are stored as hashes.
  async mt_hit(a) {
    if (Math.random() < 0.01) await db().run('DELETE FROM mt_hits WHERE at < ? AND until_at < ?', [Date.now() - 2 * DAY, Date.now()]);
    const L = a.p_keys.map((x) => Object.assign({}, x, { h: hitKey(x.k) })).sort((x, y) => (x.h < y.h ? -1 : 1));
    for (const x of L) await db().run('INSERT IGNORE INTO mt_hits (k, n, at, until_at) VALUES (?, 0, ?, 0)', [x.h, Date.now()]);
    return tx(async (q) => {
      const now = Date.now(); let wait = 0; const set = [];
      for (const x of L) {
        const r = (await q.one('SELECT n, at, until_at FROM mt_hits WHERE k = ? FOR UPDATE', [x.h])) || { n: 0, at: now, until_at: 0 };
        if (Number(r.until_at) > now) { wait = Math.max(wait, Number(r.until_at) - now); continue; }
        const fresh = Number(r.until_at) > 0 || Number(r.at) + x.win <= now, n = (fresh ? 0 : r.n) + 1;
        if (n > x.max) { wait = Math.max(wait, x.lock); await q.run('UPDATE mt_hits SET n = 0, until_at = ? WHERE k = ?', [now + x.lock, x.h]); }
        else set.push([n, fresh ? now : Number(r.at), x.h]);
      }
      if (!wait) for (const s of set) await q.run('UPDATE mt_hits SET n = ?, at = ?, until_at = 0 WHERE k = ?', s);
      return wait;
    });
  },
  // A right password: p_clear starts these from zero, p_back takes the last try back.
  async mt_unhit(a) {
    for (const k of a.p_clear || []) await db().run('DELETE FROM mt_hits WHERE k = ?', [hitKey(k)]);
    for (const k of a.p_back || []) await db().run('UPDATE mt_hits SET n = n - 1 WHERE k = ? AND n > 0', [hitKey(k)]);
    return { ok: true };
  },
  async mt_job_once(a) {
    if (Math.random() < 0.01) await db().run('DELETE FROM mt_jobs WHERE at < ?', [Date.now() - 120 * DAY]);
    return (await db().run('INSERT IGNORE INTO mt_jobs (shop_id, k, at) VALUES (?, ?, ?)', [a.p_shop, cut(a.p_k, 200), Date.now()])).affectedRows > 0;
  },
  // True for one server process only, and at most once every p_ms: background rounds are not repeated when the server restarts.
  async mt_round(a) {
    const k = 'round:' + a.p_k, now = Date.now();
    if ((await db().run('INSERT IGNORE INTO mt_kv (k, v, updated_at) VALUES (?, ?, ?)', [k, '', now])).affectedRows > 0) return true;
    return (await db().run('UPDATE mt_kv SET updated_at = ? WHERE k = ? AND updated_at <= ?', [now, k, now - a.p_ms])).affectedRows > 0;
  },
  async mt_kv_get(a) { return KV.has(a.p_k) ? kv(a.p_k) : null; },
  async mt_kv_set(a) { if (!KV.has(a.p_k)) throw new Error('unknown key'); await db().run('REPLACE INTO mt_kv (k, v, updated_at) VALUES (?, ?, ?)', [a.p_k, a.p_v, Date.now()]); return { ok: true }; },
  async mt_shared_pay() {
    const cfg = parse(await kv('shared_pay')) || { on: false, off: [], pct: 5 }, key = await siteSecret('paystack_secret');
    return Object.assign({}, cfg, { ready: key !== null, live: !!key && key.startsWith('sk_live_'), key: cfg.on === true || cfg.on === 'true' ? key : null });
  },
  async mt_shared_sms() {
    const cfg = parse(await kv('shared_sms')) || {}, tok = await siteSecret('usms_token'), snd = await siteSecret('usms_sender'), isOn = cfg.on === true || cfg.on === 'true';
    return { on: isOn, off: cfg.off || [], sender: snd || '', ready: tok !== null && snd !== null, free: Math.max(0, int(cfg.free, 10)), plans: cfg.plans || [{ gh: 30, sms: 300 }, { gh: 60, sms: 700 }, { gh: 120, sms: 1500 }], token: isOn ? tok : null };
  },

  // ---- SMS allowance ----
  async mt_sms_take(a) {
    const free = await smsFree(), n = int(a.p_n, 0), ym = month();
    return tx(async (q) => {
      const s = await q.one('SELECT sms_plan, sms_until FROM mt_shops WHERE id = ?', [a.p_shop]); if (!s) return { ok: false, error: 'no shop' };
      const plan = s.sms_until !== null && Number(s.sms_until) > Date.now() ? s.sms_plan : 0, limit = free + plan; let ok = true;
      await lock(q, a.p_shop);
      await q.run('INSERT IGNORE INTO mt_sms (shop_id, ym, used) VALUES (?, ?, 0)', [a.p_shop, ym]);
      let used = (await q.one('SELECT used FROM mt_sms WHERE shop_id = ? AND ym = ? FOR UPDATE', [a.p_shop, ym])).used;
      if (n > 0 && used + n > limit) ok = false;
      else if (n !== 0) { used = Math.max(0, used + n); await q.run('UPDATE mt_sms SET used = ? WHERE shop_id = ? AND ym = ?', [used, a.p_shop, ym]); }
      return { ok, used, limit, free, plan, until: iso(s.sms_until) };
    });
  },
  async mt_sms_usage() {
    const free = await smsFree(), now = Date.now(), o = {};
    for (const r of await db().all('SELECT s.id, s.sms_plan, s.sms_until, u.used FROM mt_shops s LEFT JOIN mt_sms u ON u.shop_id = s.id AND u.ym = ?', [month()])) {
      const plan = r.sms_until !== null && Number(r.sms_until) > now ? r.sms_plan : 0;
      o[r.id] = { used: r.used || 0, plan, limit: free + plan, until: iso(r.sms_until), planSet: r.sms_plan };
    }
    return o;
  },
  mt_sms_order_add(a) {
    const o = a.p_o || {};
    return tx(async (q) => {
      // One order at a time over all shops, so the same transaction ID can't be used twice.
      await q.run("INSERT IGNORE INTO mt_kv (k, v, updated_at) VALUES ('lock:sms_orders', '', 0)"); await q.one("SELECT k FROM mt_kv WHERE k = 'lock:sms_orders' FOR UPDATE");
      if (Number((await q.one("SELECT COUNT(*) n FROM mt_sms_orders WHERE shop_id = ? AND status = 'pending'", [a.p_shop])).n) >= 3) return { error: 'You already have 3 orders waiting. Wait until they are confirmed.' };
      if (await q.one("SELECT id FROM mt_sms_orders WHERE LOWER(txid) = ? AND status <> 'declined' LIMIT 1", [cut(o.txid, 60).toLowerCase()])) return { error: 'This transaction ID was already sent.' };
      const r = await q.run("INSERT INTO mt_sms_orders (shop_id, gh, sms, months, txid, payer, phone, by_name, status, note, at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, NULL)",
        [a.p_shop, Number(o.gh), int(o.sms, null), clamp(int(o.months, 1), 1, 12), cut(o.txid, 60), cut(o.payer, 80), cut(o.phone, 20), cut(o.by, 80), Date.now()]);
      return orderRow(await q.one('SELECT * FROM mt_sms_orders WHERE id = ?', [Number(r.insertId)]));
    });
  },
  async mt_sms_order_list(a) {
    const one = a.p_shop || null;
    return (await db().all('SELECT o.*, s.name shop_name, s.slug, s.phone shop_phone FROM mt_sms_orders o JOIN mt_shops s ON s.id = o.shop_id WHERE ' + (one ? 'o.shop_id = ?' : "(o.status = 'pending' OR o.at > ?)") + ' ORDER BY o.at DESC, o.id DESC LIMIT 200', [one || Date.now() - 60 * DAY]))
      .map((r) => Object.assign(orderRow(r), { shop_name: r.shop_name, slug: r.slug, shop_phone: r.shop_phone }));
  },
  async mt_sms_order_set(a) {
    if (!['approved', 'declined'].includes(a.p_status)) throw new Error('bad status');
    const r = await db().run("UPDATE mt_sms_orders SET status = ?, note = ?, done_at = ? WHERE id = ? AND status = 'pending'", [a.p_status, cut(a.p_note, 200), Date.now(), a.p_id]);
    if (!r.affectedRows) return { error: 'This order was already handled.' };
    return orderRow(await db().one('SELECT * FROM mt_sms_orders WHERE id = ?', [a.p_id]));
  },

  // ---- messages from the platform to the shops (pop-up and bell menu) ----
  // shops = null means every shop. A message that is taken back keeps its row with gone_at.
  async mt_msg_list(a) {
    return (await db().all('SELECT * FROM mt_msgs WHERE gone_at IS NULL AND created_at > ? ORDER BY id DESC LIMIT 200', [Date.now() - int(a.p_days, 90) * DAY]))
      .map((r) => ({ id: Number(r.id), kind: r.kind, title: r.title, body: r.body, shops: parse(r.shops), who: r.who, popup: !!r.popup, at: Number(r.created_at) }));
  },
  async mt_msg_add(a) {
    const r = await db().run('INSERT INTO mt_msgs (kind, title, body, shops, who, popup, created_at, gone_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)', [a.p_kind, a.p_title, a.p_body, a.p_shops ? JSON.stringify(a.p_shops) : null, a.p_who, a.p_popup ? 1 : 0, Date.now()]);
    return { ok: true, id: Number(r.insertId) };
  },
  async mt_msg_gone(a) { return { ok: (await db().run('UPDATE mt_msgs SET gone_at = ? WHERE id = ? AND gone_at IS NULL', [Date.now(), a.p_id])).affectedRows > 0 }; },
  async mt_msg_seen(a) { for (const id of a.p_ids) await db().run('INSERT IGNORE INTO mt_msg_seen (shop_id, msg_id, staff_id, seen_at) VALUES (?, ?, ?, ?)', [a.p_shop, id, a.p_staff, Date.now()]); return { ok: true }; },
  async mt_msg_mine(a) { return (await db().all('SELECT msg_id FROM mt_msg_seen WHERE shop_id = ? AND staff_id = ?', [a.p_shop, a.p_staff])).map((r) => Number(r.msg_id)); },
  // Which shops opened which message, and when they first did.
  async mt_msg_seen_by() { return (await db().all('SELECT msg_id, shop_id, MIN(seen_at) AS first_at FROM mt_msg_seen GROUP BY msg_id, shop_id')).map((r) => ({ msg: Number(r.msg_id), shop: r.shop_id, at: Number(r.first_at) })); },
  async mt_msg_counts() { const o = {}; for (const r of await db().all('SELECT msg_id, COUNT(DISTINCT shop_id) AS shops, COUNT(*) AS people FROM mt_msg_seen GROUP BY msg_id')) o[r.msg_id] = { shops: Number(r.shops), people: Number(r.people) }; return o; },

  // ---- platform admin ----
  async mt_wd_list() {
    return (await db().all("SELECT s.id, s.name, s.slug, s.phone, d.d FROM mt_docs d JOIN mt_shops s ON s.id = d.shop_id WHERE d.c = 'platWd' AND d.id = 'list' AND d.x = 0 ORDER BY s.name"))
      .map((r) => ({ id: r.id, name: r.name, slug: r.slug, phone: r.phone, recs: (parse(r.d) || {}).recs })).filter((r) => Array.isArray(r.recs));
  },
  async mt_shop_stats() {
    const S = new Map(), num = (v) => (typeof v === 'number' ? v : null), big = (a, b) => (b === null ? a : a === null || b > a ? b : a);
    for (const s of await db().all('SELECT id FROM mt_shops')) S.set(s.id, { main: null, products: 0, customers: 0, students: 0, other: 0, web: 0, paid: 0, sales: 0, total: 0, lastSale: null, lastAct: null });
    for (const r of await db().all("SELECT shop_id, c, COUNT(*) n FROM mt_docs WHERE x = 0 AND c IN ('products','accra_products','customers','accra_customers','students','att','marks','kot','jobs') GROUP BY shop_id, c")) {
      const o = S.get(r.shop_id); if (!o) continue; const k = r.c.replace(/^accra_/, ''); o[k === 'products' || k === 'customers' || k === 'students' ? k : 'other'] += Number(r.n);
    }
    // One shop at a time, so the server never holds every shop's sales in memory at once.
    for (const [id, o] of S) for (const r of await db().all("SELECT c, id, d FROM mt_docs WHERE shop_id = ? AND x = 0 AND (c IN ('sales','accra_sales','log','webOrders') OR (c = 'shop' AND id = 'main'))", [id])) {
      const d = parse(r.d) || {};
      if (r.c === 'shop') o.main = d;
      else if (r.c === 'webOrders') { o.web++; if (d.status === 'paid') o.paid++; }
      else for (const x of Array.isArray(d.recs) ? d.recs : []) {
        if (!isObj(x)) { if (r.c !== 'log') o.sales++; continue; }
        if (r.c === 'log') { if (!['—', 'Platform'].includes(x.who === undefined || x.who === null ? '—' : x.who)) o.lastAct = big(o.lastAct, num(x.ts)); }
        else { o.sales++; o.total += num(x.total) || 0; o.lastSale = big(o.lastSale, num(x.ts)); }
      }
    }
    return [...S].map(([id, o]) => { const m = o.main || {}, s = m.set || {}, t = (k, d) => (s[k] === undefined || s[k] === null ? d : String(s[k]));
      return { id, biz: t('biz', 'retail'), cur: t('cur', 'GH₵'), city: t('city', ''), region: t('region', ''), addr: t('addr', ''), branches: t('branches', '') === '2' ? 2 : 1, staff: Array.isArray(m.staff) ? m.staff.length : 0,
        store: !!s.store && String(s.store.open) === 'true', products: o.products, customers: o.customers, students: o.students, otherUse: o.other, webOrders: o.web, webPaid: o.paid,
        sales: o.sales, salesTotal: Math.round(o.total * 1e6) / 1e6, lastSale: o.lastSale, lastAct: big(o.lastAct, o.lastSale) }; });
  }
};

async function call(fn, args) {
  const f = Object.prototype.hasOwnProperty.call(F, fn) ? F[fn] : null; if (!f) throw new Error('Unknown database function ' + fn);
  await setup();
  const v = await f(args || {}); return v === undefined ? null : v;
}
module.exports = { on, call, setup, tx, getPool, TABLES, names: Object.keys(F) };
