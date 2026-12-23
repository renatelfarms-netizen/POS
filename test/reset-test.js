'use strict';
// Password reset from the login page, with a pretend email and SMS provider: the easy path, and the attacks.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessa-')), PORT = 34570, U = 'http://127.0.0.1:' + PORT, DBF = path.join(dir, 'db'); let p, log = '', balance = '50', sent = [];
const prov = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { const j = b ? JSON.parse(b) : {}; r.setHeader('content-type', 'application/json');
  if (q.url === '/balance') return r.end(JSON.stringify({ status: 'success', data: { remaining_balance: balance } }));
  if (q.url === '/sms/send') sent.push({ to: j.recipient, text: j.message }); else sent.push({ to: j.to[0], text: j.subject + '\n' + j.text }); r.end('{"status":"success"}'); }); });
const env = Object.assign({}, process.env, { PORT, DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't', FAKE_DB: DBF, SUPABASE_BACKUP_TOKEN: 'test-only', PLATFORM_ADMIN_PASSWORD: 'Admin-test-1', BACKUP_DIR: path.join(dir, 'bk'), HOME: dir, NODE_NO_WARNINGS: '1' });
const start = async () => { p = spawn('node', ['-r', path.join(__dirname, 'fake-mysql.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env }); p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d)); for (let i = 0; i < 80; i++) { try { await fetch(U + '/api/platform/info'); return; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } } throw new Error('no start ' + log); };
const stop = () => new Promise((r) => { p.on('exit', r); p.kill(); });
let ipn = 1; const post = async (u, b, h, ip) => { const r = await fetch(U + u, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', 'X-Forwarded-For': ip || '10.0.0.' + (ipn++ % 250) }, h), body: JSON.stringify(b) }); return { s: r.status, j: await r.json() }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), sql = (q, ...a) => { const d = new DatabaseSync(DBF); d.exec('PRAGMA busy_timeout = 4000'); try { return /^select/i.test(q) ? d.prepare(q).all(...a) : d.prepare(q).run(...a); } finally { d.close(); } };
const code = async (id) => { sql('DELETE FROM mt_hits'); sent = []; const r = await post('/api/platform/reset/code', { id }); assert.equal(r.s, 200, JSON.stringify(r.j)); await sleep(500); const m = sent.map((x) => /code[^0-9]*(\d{6})/.exec(x.text)).find(Boolean); return m && m[1]; };
const shopDoc = (slug) => { const r = sql("SELECT d.shop_id, d.d FROM mt_docs d JOIN mt_shops s ON s.id = d.shop_id WHERE s.slug = ? AND d.c = 'shop'", slug)[0]; return { id: r.shop_id, d: JSON.parse(r.d) }; };
const setDoc = (o) => sql("UPDATE mt_docs SET d = ? WHERE shop_id = ? AND c = 'shop'", JSON.stringify(o.d), o.id);
(async () => {
  await new Promise((r) => prov.listen(0, '127.0.0.1', r)); env.USMS_API = env.MAIL_API_BASE = 'http://127.0.0.1:' + prov.address().port;
  try {
    await start(); const A = 'Kofi-2024x', N = 'Newpass99';
    const mk = (slug, email, phone) => post('/api/platform/signup', { shopName: slug + ' Mart', slug, ownerName: 'Owner ' + slug, email, phone, password: A });
    assert.equal((await post('/api/platform/signup', { shopName: 'X Mart', slug: 'xx-mart', ownerName: 'X Y', email: 'x@y.com', password: 'abc1234' })).s, 400, 'short owner password');
    assert.equal((await mk('kofi', 'kofi@example.com', '0241234567')).s, 200); assert.equal((await mk('evil', 'evil@example.com', '0209999999')).s, 200);
    sql("INSERT OR REPLACE INTO site_secrets (name, value, updated_at) VALUES ('mail_api_token','t',0),('mail_mailbox_id','b',0),('usms_token','1|abc',0),('usms_sender','Tessa',0)"); sql("INSERT OR REPLACE INTO mt_kv (k, v, updated_at) VALUES ('shared_sms','{\"on\":true}',0)");
    await stop(); await start();
    assert.deepEqual(await (await fetch(U + '/api/platform/reset/ways')).json(), { sms: true });
    const login = (e, pw, ip) => post('/api/platform/login', { email: e, password: pw }, {}, ip), reset = (id, c, pw, pick) => post('/api/platform/reset', { id, code: c, password: pw, pick });
    // same answer for strangers
    sent = []; const none = await post('/api/platform/reset/code', { id: 'nobody@example.com' }), real = await post('/api/platform/reset/code', { id: 'kofi@example.com' }); assert.deepEqual(none, real); await sleep(400); assert.deepEqual(sent.map((x) => x.to), ['kofi@example.com']);
    // easy path by email, code survives a server sleep, works once, other devices signed out, notice sent
    const old = (await login('kofi@example.com', A)).j.shops[0].token; let c = await code('Kofi@Example.com ');
    await stop(); await start(); assert.equal((await reset('kofi@example.com', c, 'short1')).s, 400); let r = await reset('kofi@example.com', c, N); assert.equal(r.s, 200, JSON.stringify(r.j)); assert.equal(r.j.shops[0].slug, 'kofi');
    await sleep(300); assert.ok(sent.some((x) => /was changed/.test(x.text))); assert.equal((await reset('kofi@example.com', c, N)).s, 400); assert.equal((await login('kofi@example.com', N)).s, 200); assert.equal((await login('kofi@example.com', A)).s, 401);
    assert.equal((await fetch(U + '/kofi/api/db?since=0', { headers: { Authorization: 'Bearer ' + old } })).status, 401); assert.equal((await fetch(U + '/kofi/api/db?since=0', { headers: { Authorization: 'Bearer ' + r.j.shops[0].token } })).status, 200);
    // by phone, written differently
    c = await code('+233 24 123 4567'); assert.equal(sent[0].to, '233241234567'); assert.equal((await reset('0241234567', c, 'Another88')).s, 200);
    // attack: a stranger adds the victim's email with the stranger's phone, and the victim's phone with the stranger's email
    const ev = shopDoc('evil'); ev.d.staff.push({ id: 7, name: 'Trap A', role: 'cashier', email: 'kofi@example.com', phone: '0209999999', pin: '' }, { id: 8, name: 'Trap B', role: 'cashier', email: 'evil2@example.com', phone: '0241234567', pin: '' }); setDoc(ev); await stop(); await start();
    await code('kofi@example.com'); assert.ok(sent.every((x) => x.to === 'kofi@example.com')); c = await code('0209999999'); const ch = await reset('0209999999', c, 'Hacked123'); assert.ok(ch.j.choose);
    const trap = ch.j.choose.find((x) => x.staff === 'Trap A'); await reset('0209999999', c, 'Hacked123', trap.pick); assert.equal((await login('kofi@example.com', 'Hacked123')).j.shops?.some((x) => x.slug === 'kofi') || false, false, 'takeover'); assert.equal((await login('kofi@example.com', 'Another88')).s, 200);
    c = await code('0241234567'); assert.ok(sent.every((x) => x.to === '233241234567'));
    // someone else's record can't be picked
    const kd = shopDoc('kofi'); r = await reset('0241234567', c, 'Hacked123', kd.id + ':999'); assert.ok(r.j.choose);
    // 5 guesses, all at once, and never the right one after
    c = await code('kofi@example.com'); const bad = String((+c + 1) % 1000000).padStart(6, '0'); const g = await Promise.all(Array.from({ length: 15 }, () => reset('kofi@example.com', bad, N))); assert.equal(g.filter((x) => x.s === 401).length, 5); assert.notEqual((await reset('kofi@example.com', c, N)).s, 200);
    // old code stops working when a new one is sent; expired codes
    const c1 = await code('kofi@example.com'), c2 = await code('kofi@example.com'); if (c1 !== c2) assert.equal((await reset('kofi@example.com', c1, N)).s, 401); sql("UPDATE mt_otp SET exp = 1"); assert.equal((await reset('kofi@example.com', c2, N)).s, 400);
    // one code a minute
    sql('DELETE FROM mt_hits'); assert.equal((await post('/api/platform/reset/code', { id: 'kofi@example.com' })).s, 200); assert.equal((await post('/api/platform/reset/code', { id: 'kofi@example.com' })).s, 429);
    // wrong passwords: closed after 6, from changing addresses, all at once, also after a restart
    sql('DELETE FROM mt_hits'); let w = await Promise.all(Array.from({ length: 20 }, () => login('kofi@example.com', 'wrong'))); assert.equal(w.filter((x) => x.s === 401).length, 6); await stop(); await start(); assert.equal((await login('kofi@example.com', 'Another88')).s, 429);
    c = await (async () => { sql("DELETE FROM mt_hits WHERE until_at = 0"); sent = []; await post('/api/platform/reset/code', { id: 'kofi@example.com' }); await sleep(500); return /code[^0-9]*(\d{6})/.exec(sent[0].text)[1]; })(); assert.equal((await reset('kofi@example.com', c, N)).s, 200); assert.equal((await login('kofi@example.com', N)).s, 200, 'a reset opens a closed login');
    // recovery code: owners only
    const pk = require('crypto').pbkdf2Sync('rc:ABCDEFGHJKLM', 'aa', 150000, 32, 'sha256').toString('hex'), k2 = shopDoc('kofi'); k2.d.set.rc = 'p2$aa$' + pk; k2.d.staff.push({ id: 5, name: 'Ama Staff', role: 'manager', email: 'ama@example.com', pin: '' }); setDoc(k2); await stop(); await start();
    assert.equal((await post('/kofi/api/reset', { name: 'ama@example.com', code: 'ABCD-EFGH-JKLM', password: 'Goodpass1' })).s, 401); assert.equal((await post('/kofi/api/reset', { name: 'kofi@example.com', code: 'ABCD-EFGH-JKLM', password: 'Goodpass1' })).s, 200);
    // admin login closes too
    w = []; for (let i = 0; i < 8; i++) w.push((await post('/api/platform/admin/login', { password: 'no' }, {}, '9.9.9.9')).s); assert.deepEqual(w, [401, 401, 401, 401, 401, 401, 429, 429]); assert.equal((await post('/api/platform/admin/login', { password: 'Admin-test-1' }, {}, '9.9.9.8')).s, 200);
    // SMS credit finished: texts are not offered
    balance = '2'; await stop(); await start(); assert.deepEqual(await (await fetch(U + '/api/platform/reset/ways')).json(), { sms: false }); assert.equal((await post('/api/platform/reset/code', { id: '0241234567' })).j.nosms, true);
    console.log('password reset: all passed');
  } catch (e) { console.error(e); console.error(log.slice(-1500)); process.exitCode = 1; } finally { await stop(); prov.close(); fs.rmSync(dir, { recursive: true, force: true }); }
})();
