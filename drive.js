'use strict';
// Daily backup to the owner's Google Drive. A small script in the owner's own Google account (made on /admin) fetches it with a
// secret code; only a hash of the code is kept here. Left out on purpose: Paystack, SMS and mail keys, login codes, the admin password.
const crypto = require('crypto'), zlib = require('zlib'), fsp = require('fs/promises'), path = require('path');
const mysql = require('./db');
const DATA = ['mt_shops', 'mt_seq', 'mt_docs', 'mt_accounts', 'mt_jobs', 'mt_sms', 'mt_sms_orders', 'mt_msgs', 'mt_msg_seen', 'rs_meta', 'rs_docs', 'rs_accounts', 'rs_jobs'];
// Mictobystar has its own database; it is added when MICTO_DB_NAME, MICTO_DB_USER and MICTO_DB_PASSWORD are set (only read, never changed).
const MICTO = ['mc_meta', 'mc_docs', 'mc_accounts', 'mc_photos', 'mc_jobs'];
const mictoOn = () => !!(process.env.MICTO_DB_NAME && process.env.MICTO_DB_USER && process.env.MICTO_DB_PASSWORD);
async function micto() {
  const con = await require('mysql2/promise').createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: +process.env.DB_PORT || 3306, user: process.env.MICTO_DB_USER.trim(), password: process.env.MICTO_DB_PASSWORD, database: process.env.MICTO_DB_NAME.trim(), charset: 'utf8mb4_bin', connectTimeout: 15000, decimalNumbers: true });
  try {
    await con.query('START TRANSACTION READ ONLY'); const out = {}; for (const t of MICTO) out[t] = (await con.execute('SELECT * FROM ' + t))[0].map((r) => Object.assign({}, r)); await con.query('COMMIT');
    if (!out.mc_docs.some((r) => r.c === 'shop' && r.id === 'main')) throw new Error('the shop record is missing'); return out;
  } finally { await con.end().catch(() => {}); }
}
const KVS = ['shared_sms', 'shared_pay', 'nudge'], BATCH = 12 * 1024 * 1024;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const row = async (sql, a) => (await mysql.getPool().execute(sql, a || []))[0];
const setKv = (k, v) => row('REPLACE INTO mt_kv (k, v, updated_at) VALUES (?, ?, ?)', [k, v, Date.now()]);
const getKv = async (k) => { const r = (await row('SELECT v FROM mt_kv WHERE k = ?', [k]))[0]; return r ? r.v : null; };

async function newCode() { await mysql.setup(); const c = crypto.randomBytes(32).toString('hex'); await setKv('drive_code', sha(c)); return c; }
async function codeOK(c) { await mysql.setup(); const want = await getKv('drive_code'), got = sha(String(c || '')); return !!want && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got)); }
const stop = async () => { await mysql.setup(); await row("DELETE FROM mt_kv WHERE k = 'drive_code'"); };
async function status() { await mysql.setup(); const l = await getKv('drive_last'); return { on: !!(await getKv('drive_code')), micto: mictoOn(), last: l ? JSON.parse(l) : null }; }

// Every table at one and the same moment.
async function data() {
  await mysql.setup();
  // A problem with this one shop must not stop the backup of all the others; the admin page shows it.
  let mc = null, mcErr = ''; if (mictoOn()) try { mc = await micto(); } catch (e) { mcErr = e.code || e.message; console.error('drive backup: Mictobystar left out: ' + mcErr); }
  return mysql.tx(async (q) => {
    const have = new Set(); for (const t of DATA) { try { await q.all('SELECT 1 FROM ' + t + ' LIMIT 1'); have.add(t); } catch (e) { if (e.code !== 'ER_NO_SUCH_TABLE' && !/no such table/.test(e.message)) throw e; } }
    const tables = {}, counts = {};
    for (const t of DATA) if (have.has(t)) { tables[t] = (await q.all('SELECT * FROM ' + t)).map((r) => Object.assign({}, r)); counts[t] = tables[t].length; }
    tables.mt_kv = (await q.all('SELECT * FROM mt_kv')).filter((r) => KVS.includes(r.k)).map((r) => Object.assign({}, r)); counts.mt_kv = tables.mt_kv.length;
    if (mc) for (const t of MICTO) { tables[t] = mc[t]; counts[t] = mc[t].length; }
    return { micto: mc ? mc.mc_docs.length : mictoOn() ? 'failed' : null, gz: zlib.gzipSync(JSON.stringify({ format: 'tessa-drive-1', at: new Date().toISOString(), counts, tables })), counts };
  });
}
// Photos never change, so each one is sent once: those added after the last one fetched ("time|name"), about 12 MB at a time.
async function photos(dir, after) {
  const [at, id] = [Number(String(after || '0').split('|')[0]) || 0, String(after || '').split('|').slice(1).join('|')], L = [];
  for (const d of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory() || !/^[A-Za-z0-9-]+$/.test(d.name)) continue;
    for (const f of await fsp.readdir(path.join(dir, d.name)).catch(() => [])) { if (!/\.(jpg|png|webp)$/.test(f)) continue; const s = await fsp.stat(path.join(dir, d.name, f)).catch(() => null); if (s) L.push({ t: Math.floor(s.mtimeMs), id: d.name + '/' + f, n: s.size, file: path.join(dir, d.name, f) }); }
  }
  try { for (const r of await row('SELECT k, mime, created_at, LENGTH(data) AS n FROM rs_photos')) L.push({ t: Number(r.created_at), id: 'renatel.shop/' + r.k, n: Number(r.n), k: r.k, mime: r.mime }); } catch (e) { if (!/exist|no such table/.test(e.message)) throw e; }
  // The newest minute waits for tomorrow, so a photo saved at the same moment is never skipped.
  const todo = L.filter((x) => (x.t > at || (x.t === at && x.id > id)) && x.t < Date.now() - 60000).sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1)), out = []; let size = 0;
  for (const x of todo) { if (out.length && size + x.n > BATCH) break; size += x.n; out.push({ id: x.id, t: x.t, mime: x.mime, data: x.k ? (await row('SELECT data FROM rs_photos WHERE k = ?', [x.k]))[0].data : (await fsp.readFile(x.file)).toString('base64') }); }
  if (!out.length) return null;
  const last = out[out.length - 1]; return { gz: zlib.gzipSync(JSON.stringify({ format: 'tessa-photos-1', photos: out })), n: out.length, next: last.t + '|' + last.id, more: out.length < todo.length };
}
const done = (d) => setKv('drive_last', JSON.stringify(Object.assign({ at: Date.now() }, d)));

// The script for the owner's Google account. Its first function is the only one to run by hand.
const script = (site, code) => `// Tessa POS backup to Google Drive. KEEP THIS PRIVATE: the code below opens a copy of every shop's data.
var SITE = '${site}', CODE = '${code}', FOLDER = 'Tessa POS backups';

function START_BACKUP() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(2).inTimezone('Africa/Accra').create();
  dailyBackup();
  Logger.log('ALL DONE. A backup is made every night. Look in the Drive folder "' + FOLDER + '".');
}

function dailyBackup() {
  var P = PropertiesService.getScriptProperties(), dir = folder_(P), day = Utilities.formatDate(new Date(), 'Africa/Accra', 'yyyy-MM-dd');
  var r = get_('data', ''), name = 'shops-' + day + '.json.gz', old = dir.getFilesByName(name), olds = [];
  while (old.hasNext()) olds.push(old.next());
  dir.createFile(r.getBlob().setName(name)); olds.forEach(function (f) { f.setTrashed(true); });
  Logger.log('Saved ' + name);
  for (var i = 0; i < 20; i++) {
    var p = get_('photos', P.getProperty('photos') || ''); if (p.getResponseCode() == 204) break;
    var next = head_(p, 'x-next'); dir.createFile(p.getBlob().setName('photos-' + day + '-' + next.split('|')[0] + '.json.gz')); P.setProperty('photos', next);
    Logger.log('Saved ' + head_(p, 'x-count') + ' photos'); if (head_(p, 'x-more') != '1') break;
  }
  clean_(dir);
}

function get_(part, after) {
  for (var t = 1; ; t++) {
    var r = UrlFetchApp.fetch(SITE + '/api/platform/drive-backup?part=' + part + '&after=' + encodeURIComponent(after), { headers: { Authorization: 'Bearer ' + CODE }, muteHttpExceptions: true }), c = r.getResponseCode();
    if (c == 204) return r;
    if (c == 200) {
      var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, r.getContent()).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
      if (d == head_(r, 'x-sha256')) return r; c = 'damaged on the way';
    }
    if (c == 401) throw new Error('The backup code is no longer valid. Make a new script on the admin page.');
    if (t >= 3) throw new Error('Tessa POS backup failed (' + c + ')');
    Utilities.sleep(20000);
  }
}
function head_(r, n) { var h = r.getAllHeaders(); for (var k in h) if (k.toLowerCase() == n) return String(h[k]); return ''; }
function folder_(P) {
  var id = P.getProperty('folder'); if (id) { try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  var n = DriveApp.createFolder(FOLDER); P.setProperty('folder', n.getId()); P.deleteProperty('photos'); return n;
}
// Keeps every night for 30 days, then the 1st of each month for a year. Photos are always kept. Only touches its own files.
function clean_(dir) {
  var all = dir.getFiles();
  while (all.hasNext()) {
    var f = all.next(), m = /^shops-(\\d{4})-(\\d{2})-(\\d{2})\\.json\\.gz$/.exec(f.getName()); if (!m) continue;
    var age = (new Date() - new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T00:00:00Z')) / 864e5;
    if (age > 366 || (age > 31 && m[3] != '01')) f.setTrashed(true);
  }
}
`;
module.exports = { newCode, codeOK, stop, status, data, photos, done, script };
