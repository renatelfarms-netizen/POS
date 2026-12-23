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
// Copies Supabase to MySQL once (migrate.js), when PG_URL and PG_PASSWORD are set. One server process does it; the lock goes away if that process stops.
async function copy(real) {
  const db = require('./db'); if (!db.on() || !process.env.PG_URL) return;
  const log = (m) => console.log('copy: ' + m); let con, pg;
  try {
    await db.setup(); con = await db.getPool().getConnection();
    const [[l]] = await con.query("SELECT GET_LOCK('tessa_copy', 0) AS ok"); if (Number(l.ok) !== 1) return log('another server process is doing it');
    const [[done]] = await con.query("SELECT v FROM mt_kv WHERE k = 'round:copied'"); if (done) return log('already finished: ' + done.v);
    let c = {}; try { const u = new URL(process.env.PG_URL.trim().replace(/\[[^\]]*\]/, 'x')); c = { host: u.hostname, port: +u.port || 5432, user: decodeURIComponent(u.username), database: u.pathname.slice(1) || 'postgres', password: process.env.PG_PASSWORD || decodeURIComponent(u.password) }; } catch (e) { return log('STOPPED: PG_URL is not a connection string'); }
    if (!/\.(supabase\.com|supabase\.co)$/.test(c.host)) return log('STOPPED: PG_URL is not a Supabase address');
    const r = await real(CA_URL, { signal: AbortSignal.timeout(20000) }); if (!r.ok) return log('STOPPED: could not get the Supabase certificate (' + r.status + ')');
    const { Client } = require('pg'); pg = new Client(Object.assign(c, { ssl: { ca: await r.text() }, connectionTimeoutMillis: 20000 })); pg.on('error', (e) => log('connection: ' + e.message)); await pg.connect();
    log('started'); const [[n]] = await con.query('SELECT COUNT(*) n FROM mt_shops');
    const out = await require('./migrate').run(pg, Number(n.n) ? 'again' : 'copy', log); // shops but no finished mark = an earlier copy was cut off
    if (!out.bad) await con.query("REPLACE INTO mt_kv (k, v, updated_at) VALUES ('round:copied', ?, ?)", [new Date().toISOString(), Date.now()]);
  } catch (e) { log('STOPPED: ' + e.message); }
  finally { if (pg) await pg.end().catch(() => {}); if (con) { await con.query("SELECT RELEASE_LOCK('tessa_copy')").catch(() => {}); con.release(); } }
}
module.exports.on = on;
