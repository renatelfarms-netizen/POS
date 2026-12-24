'use strict';
// Puts a Google Drive backup back into an EMPTY MySQL database (DB_NAME, DB_USER, DB_PASSWORD), then compares every record.
//   node restore-drive.js shops-2026-12-24.json.gz [photos-....json.gz ...]   (photos go to PHOTO_DIR and rs_photos)
//   node restore-drive.js --mictobystar shops-2026-12-24.json.gz   (only Mictobystar, into its own EMPTY database)
// Afterwards enter the Paystack, SMS and mail keys again: they are never in the backup.
const fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib'), db = require('./db');
const RS = { rs_meta: 'k VARCHAR(40) NOT NULL PRIMARY KEY, n BIGINT NOT NULL', rs_docs: 'c VARCHAR(60) NOT NULL, id VARCHAR(190) NOT NULL, d LONGTEXT NULL, x TINYINT NOT NULL, rev BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (c, id), KEY rs_docs_rev (rev)',
  rs_accounts: 'phone VARCHAR(40) NOT NULL PRIMARY KEY, data LONGTEXT NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL', rs_jobs: 'k VARCHAR(200) NOT NULL PRIMARY KEY, at BIGINT NOT NULL', rs_photos: 'k VARCHAR(80) NOT NULL PRIMARY KEY, mime VARCHAR(40) NOT NULL, data LONGTEXT NOT NULL, created_at BIGINT NOT NULL' };
const MC = { mc_meta: RS.rs_meta, mc_docs: RS.rs_docs.replace('rs_docs_rev', 'mc_docs_rev'), mc_accounts: RS.rs_accounts, mc_jobs: RS.rs_jobs, mc_photos: RS.rs_photos };
async function restoreMicto(file, log) {
  const b = read(file); if (b.format !== 'tessa-drive-1' || !b.tables.mc_docs) throw new Error('Mictobystar is not in this file'); const my = db.getPool(); let n = 0;
  for (const [t, c] of Object.entries(MC)) await my.query('CREATE TABLE IF NOT EXISTS ' + t + ' (' + c + ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin');
  if (Number((await my.execute('SELECT COUNT(*) n FROM mc_docs'))[0][0].n)) throw new Error('This database already has a shop. Restore only into an empty one.');
  await db.tx(async (q) => { for (const t of Object.keys(MC)) { const rows = b.tables[t]; if (rows.length !== b.counts[t]) throw new Error('the file is damaged'); for (const r of rows) { const k = Object.keys(r); await q.run('REPLACE INTO ' + t + ' (' + k.map(col).join(', ') + ') VALUES (' + k.map(() => '?').join(', ') + ')', k.map((x) => r[x])); n++; } }
    for (const t of Object.keys(MC)) { const got = new Set((await q.all('SELECT * FROM ' + t)).map((r) => JSON.stringify(Object.assign({}, r)))); for (const r of b.tables[t]) if (!got.has(JSON.stringify(r))) throw new Error('a record in ' + t + ' is not the same after the restore'); } });
  log('OK: ' + n + ' Mictobystar records restored from ' + b.at); return n;
}
const read = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8')), OK = /^(mt|rs)_[a-z_]+$/, col = (c) => { if (!/^[a-z0-9_]+$/.test(c)) throw new Error('bad column'); return '`' + c + '`'; };
async function restore(file, photoFiles, photoDir, log) {
  const b = read(file); if (b.format !== 'tessa-drive-1') throw new Error('not a Tessa POS backup'); for (const t of Object.keys(b.tables)) if (/^mc_/.test(t)) delete b.tables[t]; await db.setup(); const my = db.getPool();
  for (const [t, c] of Object.entries(RS)) await my.query('CREATE TABLE IF NOT EXISTS ' + t + ' (' + c + ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin');
  if (Number((await my.execute('SELECT COUNT(*) n FROM mt_shops'))[0][0].n)) throw new Error('This database already has shops. Restore only into an empty one.');
  let n = 0; await db.tx(async (q) => { for (const [t, rows] of Object.entries(b.tables)) { if (!OK.test(t)) throw new Error('bad table'); if (rows.length !== b.counts[t]) throw new Error('the file is damaged'); if (t !== 'mt_kv') await q.run('DELETE FROM ' + t);
    for (const r of rows) { const k = Object.keys(r); await q.run('REPLACE INTO ' + t + ' (' + k.map(col).join(', ') + ') VALUES (' + k.map(() => '?').join(', ') + ')', k.map((x) => r[x])); n++; } } });
  for (const [t, rows] of Object.entries(b.tables)) { const got = new Set((await my.execute('SELECT * FROM ' + t))[0].map((r) => JSON.stringify(Object.assign({}, r)))); for (const r of rows) if (!got.has(JSON.stringify(r))) throw new Error('a record in ' + t + ' is not the same after the restore'); }
  let p = 0; for (const f of photoFiles) for (const x of read(f).photos) { const m = /^([A-Za-z0-9.-]+)\/([A-Za-z0-9_-]+(\.(jpg|png|webp))?)$/.exec(x.id); if (!m) throw new Error('bad photo name'); p++;
    if (m[1] === 'renatel.shop') await my.execute('REPLACE INTO rs_photos (k, mime, data, created_at) VALUES (?, ?, ?, ?)', [m[2], x.mime, x.data, x.t]); else { fs.mkdirSync(path.join(photoDir, m[1]), { recursive: true }); fs.writeFileSync(path.join(photoDir, m[1], m[2]), Buffer.from(x.data, 'base64')); } }
  log('OK: ' + n + ' records and ' + p + ' photos restored from ' + b.at); return { n, p };
}
module.exports = { restore, restoreMicto };
if (require.main === module) { const mc = process.argv[2] === '--mictobystar', [f, ...p] = process.argv.slice(mc ? 3 : 2); if (!f || !db.on()) { console.error('See the top of this file.'); process.exit(1); }
  (mc ? restoreMicto(f, console.log) : restore(f, p, process.env.PHOTO_DIR || path.join(os.homedir(), 'tessa-photos'), console.log)).then(() => process.exit(0)).catch((e) => { console.error('Stopped: ' + e.message); process.exit(1); }); }
