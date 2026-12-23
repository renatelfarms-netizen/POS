'use strict';
// The test site: same code and database as the live one, but it can never contact anybody.
// It is on when TEST_SITE=1, or by itself on any free *.hostingersite.com address (so a forgotten setting can't text customers).
const crypto = require('crypto');
const on = process.env.TEST_SITE === '1' || /hostingersite\.com/i.test(__dirname + ' ' + process.cwd() + ' ' + (process.env.PLATFORM_HOST || ''));
const CA_URL = 'https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt'; // from Supabase's documentation
if (on) {
  const real = globalThis.fetch;
  // SMS, email and Paystack all go through fetch: refuse everything.
  globalThis.fetch = async () => { throw new Error('This is the test site: nothing is sent.'); };
  if (!process.env.SUPABASE_BACKUP_TOKEN && process.env.DB_PASSWORD) process.env.SUPABASE_BACKUP_TOKEN = crypto.createHash('sha256').update('test-site:' + process.env.DB_PASSWORD).digest('hex'); // logins on the test site only
  module.exports.copy = () => copy(real);
}
// Tries the database login on each address and says what kind of problem it is. Never shows the password.
async function probe(log) {
  const pw = process.env.DB_PASSWORD, my = require('mysql2/promise'); if (!my.createConnection) return true;
  if (/^\s|\s$/.test(pw)) log('DB_PASSWORD has a space at the start or end');
  if (/^["'].*["']$/.test(pw)) log('DB_PASSWORD has quotes around it');
  log('DB_PASSWORD is ' + (/^[A-Za-z0-9]+$/.test(pw) ? 'only letters and numbers' : 'not only letters and numbers') + (pw === process.env.PG_PASSWORD ? ', and the same as PG_PASSWORD' : ''));
  let ok = false;
  for (const host of [process.env.DB_HOST || '127.0.0.1', 'localhost', '::1']) {
    try { const c = await my.createConnection({ host, port: +process.env.DB_PORT || 3306, user: process.env.DB_USER, password: pw, database: process.env.DB_NAME, connectTimeout: 8000 }); if (c.end) await c.end(); log('database login on ' + host + ': works'); if (!ok) { ok = true; if (host !== (process.env.DB_HOST || '127.0.0.1')) { process.env.DB_HOST = host; } } break; }
    catch (e) { log('database login on ' + host + ': ' + (e.code || e.message)); }
  }
  return ok;
}
// Copies Supabase to MySQL once (migrate.js), when PG_URL and PG_PASSWORD are set. One server process does it; the lock goes away if that process stops.
async function copy(real) {
  const db = require('./db'); if (!db.on() || !process.env.PG_URL) return;
  const log = (m) => console.log('copy: ' + m); let con, pg;
  try {
    if (!(await probe(log))) return;
    await db.setup(); con = await db.getPool().getConnection();
    const [[l]] = await con.query("SELECT GET_LOCK('tessa_copy', 0) AS ok"); if (Number(l.ok) !== 1) return log('another server process is doing it');
    const [[done]] = await con.query("SELECT v FROM mt_kv WHERE k = 'round:copied'"); if (done) { log('already finished: ' + done.v); return await require('./selftest')(db, (m) => console.log('self-test: ' + m)); }
    // The address from PG_URL; if that can't be read, this project's own session pooler (the address is not secret, the password is).
    // Values pasted into each other's box are put right. Only the kind of mistake is logged, never a value.
    let purl = process.env.PG_URL.trim(), ppw = (process.env.PG_PASSWORD || '').trim();
    const isUrl = (v) => /^["']?postgres(ql)?:\/\//.test(v);
    log('PG_URL ' + (isUrl(purl) ? 'is a connection string' : /pooler\.supabase\.com/.test(purl) ? 'has the address but is not a full connection string' : /\s/.test(purl) ? 'is text with spaces' : 'looks like something else, maybe a password'));
    log('PG_PASSWORD ' + (!ppw ? 'is empty' : isUrl(ppw) ? 'is a connection string' : /^[A-Za-z0-9]+$/.test(ppw) ? 'is only letters and numbers' : 'has symbols or spaces') + (ppw && ppw === process.env.DB_PASSWORD ? ', and the same as DB_PASSWORD' : '') + (process.env.PG_PASSWORD !== ppw ? ', with a space at the start or end' : ''));
    if (isUrl(ppw) && !isUrl(purl)) { [purl, ppw] = [ppw, purl]; log('the two were swapped: using them the right way round'); }
    const L = [];
    try { const u = new URL(purl.replace(/^["']|["']$/g, '').replace(/\[[^\]]*\]/, 'x')); if (/\.pooler\.supabase\.com$/.test(u.hostname) && u.username) L.push({ host: u.hostname, port: 5432, user: decodeURIComponent(u.username), database: 'postgres', password: ppw || decodeURIComponent(u.password) }); } catch (e) {}
    if (!L.length) { log('PG_URL can not be used, trying the usual addresses'); for (const password of [ppw].concat(!isUrl(purl) && !/\s/.test(purl) && purl.length < 100 && !purl.includes('supabase') ? [purl] : [])) L.push({ host: 'aws-0-eu-west-2.pooler.supabase.com', port: 5432, user: 'postgres.wjpihbyegdybnteiypcf', database: 'postgres', password }); }
    const r = await real(CA_URL, { signal: AbortSignal.timeout(20000) }); if (!r.ok) return log('STOPPED: could not get the Supabase certificate (' + r.status + ')');
    const { Client } = require('pg'), ca = await r.text();
    for (const c of L) {
      const p = new Client(Object.assign({}, c, { ssl: { ca }, connectionTimeoutMillis: 20000 })); p.on('error', (e) => log('connection: ' + e.message));
      try { await p.connect(); pg = p; log('Supabase login on ' + c.host + ': works'); break; } catch (e) { log('Supabase login on ' + c.host + ': ' + e.message); await p.end().catch(() => {}); }
    }
    if (!pg) return log('STOPPED: could not log in to Supabase');
    log('started'); const [[n]] = await con.query('SELECT COUNT(*) n FROM mt_shops');
    const out = await require('./migrate').run(pg, Number(n.n) ? 'again' : 'copy', log); // shops but no finished mark = an earlier copy was cut off
    if (!out.bad) await con.query("REPLACE INTO mt_kv (k, v, updated_at) VALUES ('round:copied', ?, ?)", [new Date().toISOString(), Date.now()]);
  } catch (e) { log('STOPPED: ' + e.message); }
  finally { if (pg) await pg.end().catch(() => {}); if (con) { await con.query("SELECT RELEASE_LOCK('tessa_copy')").catch(() => {}); con.release(); } }
}
module.exports.on = on;
