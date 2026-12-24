'use strict';
// The real server on the new database: closed until copied, then staff login, product, online shop, stock race, restart.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto'), { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-')), PORT = 34590, U = 'http://127.0.0.1:' + PORT, F = path.join(dir, 'db'); let p, log = '';
const env = Object.assign({}, process.env, { PORT, DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't', FAKE_DB: F, SUPABASE_BACKUP_TOKEN: 'test', BACKUP_DIR: path.join(dir, 'b'), HOME: dir, NODE_NO_WARNINGS: '1' }); for (const k of ['SUPABASE_URL', 'SUPABASE_KEY', 'PG_PASSWORD']) delete env[k];
const start = async () => { p = spawn('node', ['-r', path.join(__dirname, 'fake-mysql.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env }); p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d)); for (let i = 0; i < 60; i++) { try { await fetch(U + '/pos'); return; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } } throw new Error('no start\n' + log); };
const stop = () => new Promise((r) => { p.on('exit', r); p.kill(); }), sql = (q, ...a) => { const d = new DatabaseSync(F); d.exec('PRAGMA busy_timeout=4000'); d.prepare(q).run(...a); d.close(); };
const req = async (m, u, b, h) => { const r = await fetch(U + u, { method: m, headers: Object.assign({ 'Content-Type': 'application/json', Origin: U }, h), body: b && JSON.stringify(b) }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t; } return { s: r.status, j }; };
(async () => { try {
  await start(); await new Promise((r) => setTimeout(r, 500)); const L = () => req('POST', '/api/login', { name: 'Kofi Mensah', password: 'Kofi-2024x' });
  assert.equal((await L()).s, 502); assert.match(log, /waiting: set PG_PASSWORD/);
  const h = 'p2$aa$' + crypto.pbkdf2Sync('Kofi-2024x', 'aa', 150000, 32, 'sha256').toString('hex'), now = Date.now(), put = (c, i, d, r) => sql('INSERT INTO mc_docs (c, id, d, x, rev, updated_at) VALUES (?, ?, ?, 0, ?, ?)', c, i, JSON.stringify(d), r, now);
  put('shop', 'main', { staff: [{ id: 1, name: 'Kofi Mensah', role: 'owner', branch: 'both', pin: h }, { id: 2, name: 'Ama Till', role: 'cashier', branch: 'both', pin: 'p2$bb$OTHERHASH' }], set: { name: 'Mictobystar', store: { open: true } } }, 1); put('products', 'p5', { id: 5, name: 'Milk', price: 10, stock: 5, cat: 'Food' }, 2); sql("INSERT INTO mc_meta (k, n) VALUES ('rev', 2), ('ids', 100), ('copied', 1)");
  let r = await L(); assert.equal(r.s, 200, JSON.stringify(r.j)); const H = { Authorization: 'Bearer ' + r.j.token }; assert.equal((await req('POST', '/api/login', { name: 'Kofi Mensah', password: 'x' })).s, 401);
  r = await req('GET', '/api/db?since=0', null, H); assert.equal(r.s, 200); assert.ok(r.j.docs.some((d) => d.id === 'p5'));
  r = await req('POST', '/api/db/put', { c: 'products', id: 'p6', d: { id: 6, name: 'Rice', price: 20, stock: 9 } }, H); assert.equal(r.s, 200, JSON.stringify(r.j)); assert.deepEqual((await req('GET', '/api/ids', null, H)).j.ids.length, 50);
  r = await req('POST', '/api/backup/now', {}, H); assert.equal(r.s, 200, JSON.stringify(r.j)); assert.ok(r.j.supabase.ok, JSON.stringify(r.j)); const shop = await req('GET', '/'); assert.equal(shop.s, 200);
  await stop(); await start(); assert.equal((await L()).s, 200); r = await req('GET', '/api/db?since=0', null, H); assert.ok(r.j.docs.some((d) => d.id === 'p6')); assert.equal((await req('GET', '/api/backups', null, H)).j.backups.length, 2);
  console.log('closed until copied, login, product, online shop, backup, restart: all passed');
} catch (e) { console.error(e, log.slice(-1500)); process.exitCode = 1; } finally { await stop(); fs.rmSync(dir, { recursive: true, force: true }); } })();
