'use strict';
// Copies the Tessa POS data from Supabase to MySQL, then reads it all back and compares every record.
// It only reads from Supabase. Keys and passwords are copied but never printed.
//   Needs: DB_NAME, DB_USER, DB_PASSWORD (MySQL) and PG_URL (Supabase -> Connect -> Session pooler, with the database password),
//   and PG_CA: path of the certificate from Supabase -> Database settings -> SSL (so the connection is checked).
//   node migrate.js           first copy (stops if MySQL already has shops)
//   node migrate.js --again   empties the MySQL copy and copies again (stops if anything was changed on MySQL since)
//   node migrate.js --check   only compares
// Old backups are not copied: the hosting has its own copies, and Supabase keeps them.
const db = require('./db');
const ms = (v) => (v === null || v === undefined ? null : Date.parse(v));
const js = (v) => (v === null || v === undefined ? null : JSON.stringify(v));
const same = (a, b) => { // key order does not matter
  if (a === b) return true; if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const k = Object.keys(a); return k.length === Object.keys(b).length && k.every((x) => x in b && same(a[x], b[x]));
};
// table -> [primary key, { column: how to convert it }] ; columns not listed are copied as they are
const J = 'json', D = 'time', B = 'bool', N = 'number';
const PLAN = {
  mt_shops: [['id'], { id: 0, slug: 0, name: 0, owner_name: 0, email: 0, phone: 0, status: 0, created_at: D, trial_ends: D, paid_until: D, note: 0, sms_plan: N, sms_until: D }],
  mt_seq: [['shop_id'], { shop_id: 0, rev: N, ids: N }],
  mt_docs: [['shop_id', 'c', 'id'], { shop_id: 0, c: 0, id: 0, d: J, x: B, rev: N }],
  mt_accounts: [['shop_id', 'phone'], { shop_id: 0, phone: 0, data: J, created_at: D, updated_at: D }],
  mt_ssecrets: [['shop_id', 'name'], { shop_id: 0, name: 0, value: 0, updated_at: D }],
  mt_jobs: [['shop_id', 'k'], { shop_id: 0, k: 0, at: D }],
  mt_kv: [['k'], { k: 0, v: 0, updated_at: D }],
  site_secrets: [['name'], { name: 0, value: 0, updated_at: D }],
  mt_sms: [['shop_id', 'ym'], { shop_id: 0, ym: 0, used: N }],
  mt_sms_orders: [['id'], { id: N, shop_id: 0, gh: N, sms: N, months: N, txid: 0, payer: 0, phone: 0, by_name: 0, status: 0, note: 0, at: D, done_at: D }],
  mt_photos: [['shop_id', 'key'], { shop_id: 0, key: 0, mime: 0, data: 0, created_at: D }]
};
const qn = (n) => '`' + n + '`';
const conv = (t, v) => (t === D ? ms(v) : t === J ? js(v) : t === B ? (v ? 1 : 0) : v === undefined ? null : v);
const eq = (t, src, got) => (t === J ? same(src === undefined ? null : src, got === null ? null : JSON.parse(got)) : t === D ? ms(src) === (got === null ? null : Number(got)) : t === B ? !!src === !!got : t === N ? (src === null ? got === null : Number(src) === Number(got)) : (src === undefined ? null : src) === got);

async function run(pg, mode, log) {
  await db.setup();
  const my = db.getPool(), all = async (sql, a) => (await my.execute(sql, a || []))[0];
  const q = async (sql) => (await pg.query(sql)).rows.map((r) => (typeof r.j === 'string' ? JSON.parse(r.j) : r.j));
  await pg.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); // one consistent moment
  if (mode !== 'check') {
    const have = Number((await all('SELECT COUNT(*) n FROM mt_shops'))[0].n);
    if (have && mode !== 'again') throw new Error('MySQL already has ' + have + ' shops. Use --check, or --again to copy again.');
    if (have) {
      const src = new Map((await q('select jsonb_build_object(\'s\', shop_id, \'r\', rev) j from mt_seq')).map((r) => [r.s, Number(r.r)]));
      const newer = (await all('SELECT shop_id, rev FROM mt_seq')).filter((r) => !(Number(r.rev) <= (src.has(r.shop_id) ? src.get(r.shop_id) : -1)));
      if (newer.length) throw new Error('Stopped: ' + newer.length + ' shops have newer changes on MySQL. Copying again would lose them.');
      for (const t of Object.keys(PLAN).concat('mt_otp', 'mt_backups')) await my.query('DELETE FROM ' + t);
    }
  }
  let bad = 0; const total = {};
  for (const [t, [pk, cols]] of Object.entries(PLAN)) {
    const names = Object.keys(cols), size = t === 'mt_photos' ? 10 : 200, ord = pk.map((k) => '"' + k + '"').join(', '); let n = 0, off = 0;
    for (;;) {
      const rows = await q('select to_jsonb(t) j from ' + t + ' t order by ' + ord + ' limit ' + size + ' offset ' + off); if (!rows.length) break; off += rows.length;
      if (mode !== 'check') await db.tx(async (c) => { for (const r of rows) await c.run('INSERT INTO ' + t + ' (' + names.map(qn).join(', ') + ') VALUES (' + names.map(() => '?').join(', ') + ')', names.map((k) => conv(cols[k], r[k]))); });
      for (const r of rows) { // read back and compare
        const got = (await all('SELECT ' + names.map(qn).join(', ') + ' FROM ' + t + ' WHERE ' + pk.map((k) => qn(k) + ' = ?').join(' AND '), pk.map((k) => r[k])))[0]; n++;
        const diff = got ? names.filter((k) => !eq(cols[k], r[k], got[k])) : ['missing'];
        if (diff.length) { bad++; if (bad <= 10) log('  DIFFERENT in ' + t + ': ' + diff.join(', ')); }
      }
    }
    const have = Number((await all('SELECT COUNT(*) n FROM ' + t + (t === 'mt_kv' ? " WHERE k NOT LIKE 'round:%' AND k NOT LIKE 'lock:%'" : '')))[0].n);
    if (have !== n) { bad++; log('  COUNT differs in ' + t + ': Supabase ' + n + ', MySQL ' + have); }
    total[t] = n; log(t.padEnd(14) + n + ' records');
  }
  await pg.query('COMMIT');
  log(bad ? 'NOT OK: ' + bad + ' problems. Do not switch over.' : 'OK: every record on MySQL is the same as on Supabase.');
  return { bad, total };
}
module.exports = { run };
if (require.main === module) (async () => {
  if (!db.on() || !process.env.PG_URL || !process.env.PG_CA) throw new Error('Set DB_NAME, DB_USER, DB_PASSWORD, PG_URL and PG_CA first.');
  const { Client } = require('pg'), pg = new Client({ connectionString: process.env.PG_URL, ssl: { ca: require('fs').readFileSync(process.env.PG_CA, 'utf8') } }); await pg.connect();
  const out = await run(pg, process.argv.includes('--check') ? 'check' : process.argv.includes('--again') ? 'again' : 'copy', console.log);
  await pg.end(); await db.getPool().end(); process.exit(out.bad ? 1 : 0);
})().catch((e) => { console.error('Stopped: ' + e.message); process.exit(1); });
