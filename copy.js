'use strict';
// Copies renatel.shop from Supabase to MySQL once, then reads it all back and compares every record. Runs when the server
// starts with DB_* and PG_PASSWORD set (Supabase database password). Only when everything matches is the shop opened on MySQL.
// It only reads from Supabase, and never prints a value. Afterwards PG_PASSWORD can be removed.
const db = require('./db');
const CA_URL = 'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt'; // from Supabase's documentation
const PG = { host: 'aws-0-eu-west-2.pooler.supabase.com', port: 5432, user: 'postgres.wjpihbyegdybnteiypcf', database: 'postgres' };
const ms = (v) => Date.parse(v);
async function copyRows(pg, log) {
  const q = async (sql) => (await pg.query(sql)).rows.map((r) => (typeof r.j === 'string' ? JSON.parse(r.j) : r.j));
  await pg.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const docs = await q('select to_jsonb(t) j from shop_docs t'), accts = await q('select to_jsonb(t) j from web_accounts t'), photos = await q('select to_jsonb(t) j from shop_photos t'), jobs = await q('select to_jsonb(t) j from job_once t'), sec = await q('select to_jsonb(t) j from site_secrets t');
  const [seq] = await q("select jsonb_build_object('rev', (select last_value from shop_docs_rev_seq), 'ids', (select last_value from shop_id_seq)) j");
  await pg.query('COMMIT');
  if (!docs.some((d) => d.collection === 'shop' && d.doc_id === 'main' && !d.deleted)) throw new Error('the shop record was not found on Supabase');
  const rev = Math.max(+seq.rev, ...docs.map((d) => +d.rev)), problems = [];
  await db.tx(async (c) => { // all or nothing
    for (const t of ['rs_docs', 'rs_accounts', 'rs_photos', 'rs_jobs', 'rs_otp', 'rs_meta']) await c.run('DELETE FROM ' + t);
    for (const d of docs) await c.run('INSERT INTO rs_docs (c, id, d, x, rev, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [d.collection, d.doc_id, d.data === null ? null : JSON.stringify(d.data), d.deleted ? 1 : 0, +d.rev, ms(d.updated_at)]);
    for (const a of accts) await c.run('INSERT INTO rs_accounts (phone, data, created_at, updated_at) VALUES (?, ?, ?, ?)', [a.phone, JSON.stringify(a.data), ms(a.created_at), ms(a.updated_at)]);
    for (const p of photos) await c.run('INSERT INTO rs_photos (k, mime, data, created_at) VALUES (?, ?, ?, ?)', [p.key, p.mime, p.data, ms(p.created_at)]);
    for (const j of jobs) await c.run('INSERT INTO rs_jobs (k, at) VALUES (?, ?)', [j.k, ms(j.at)]);
    for (const s of sec) await c.run('INSERT IGNORE INTO site_secrets (name, value, updated_at) VALUES (?, ?, ?)', [s.name, s.value, ms(s.updated_at)]); // Tessa POS brought these already; a newer key is kept
    await c.run("INSERT INTO rs_meta (k, n) VALUES ('rev', ?), ('ids', ?)", [rev, +seq.ids]);
    for (const d of docs) { const g = await c.one('SELECT d, x, rev FROM rs_docs WHERE c = ? AND id = ?', [d.collection, d.doc_id]);
      if (!g || !!g.x !== d.deleted || Number(g.rev) !== +d.rev || !db.same(g.d === null ? null : JSON.parse(g.d), d.data)) problems.push(d.collection); }
    for (const a of accts) { const g = await c.one('SELECT data FROM rs_accounts WHERE phone = ?', [a.phone]); if (!g || !db.same(JSON.parse(g.data), a.data)) problems.push('accounts'); }
    for (const p of photos) { const g = await c.one('SELECT data FROM rs_photos WHERE k = ?', [p.key]); if (!g || g.data !== p.data) problems.push('photos'); }
    for (const [t, n] of [['rs_docs', docs.length], ['rs_accounts', accts.length], ['rs_photos', photos.length], ['rs_jobs', jobs.length]]) if (Number((await c.one('SELECT COUNT(*) n FROM ' + t)).n) !== n) problems.push('count of ' + t);
    if (problems.length) throw new Error(problems.length + ' records differ (' + [...new Set(problems)].join(', ') + '). Nothing was kept.');
    await c.run("INSERT INTO rs_meta (k, n) VALUES ('copied', ?)", [Date.now()]);
  });
  log('OK: ' + docs.length + ' records, ' + accts.length + ' customer accounts, ' + photos.length + ' photos, ' + sec.length + ' keys. Every record is the same as on Supabase.');
}
async function start(log = (m) => console.log('copy: ' + m)) {
  if (!db.on()) return; let con, pg;
  try {
    if (await db.isCopied()) return;
    if (!process.env.PG_PASSWORD) return log('waiting: set PG_PASSWORD to copy the shop from Supabase');
    con = await db.getPool().getConnection(); const [[l]] = await con.query("SELECT GET_LOCK('renatel_copy', 0) AS ok"); if (Number(l.ok) !== 1) return log('another server process is doing it');
    if (await db.isCopied()) return;
    const r = await fetch(CA_URL, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('could not get the Supabase certificate (' + r.status + ')');
    const { Client } = require('pg'); pg = new Client(Object.assign({}, PG, { password: process.env.PG_PASSWORD.trim(), ssl: { ca: await r.text() }, connectionTimeoutMillis: 20000 })); pg.on('error', (e) => log('connection: ' + e.message));
    await pg.connect(); log('started'); await copyRows(pg, log);
  } catch (e) { log('STOPPED: ' + (e.code ? e.code + ' ' : '') + e.message); }
  finally { if (pg) await pg.end().catch(() => {}); if (con) { await con.query("SELECT RELEASE_LOCK('renatel_copy')").catch(() => {}); con.release(); } }
}
module.exports = { start, copyRows };
