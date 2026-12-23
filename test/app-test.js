'use strict';
// Starts the real server on the new database: sign up, log in, sell, restart, log in again.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessa-')), PORT = 34567, U = 'http://127.0.0.1:' + PORT; let p, log = '';
const env = Object.assign({}, process.env, { PORT, DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't', FAKE_DB: path.join(dir, 'db'), SUPABASE_BACKUP_TOKEN: 'test-only', BACKUP_DIR: path.join(dir, 'bk'), HOME: dir, NODE_NO_WARNINGS: '1' }); delete env.SUPABASE_URL; delete env.SUPABASE_KEY;
const start = async () => { p = spawn('node', ['-r', path.join(__dirname, 'fake-mysql.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env }); p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d)); for (let i = 0; i < 50; i++) { try { await fetch(U + '/api/platform/info'); return; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } } throw new Error('server did not start\n' + log); };
const stop = () => new Promise((r) => { p.on('exit', r); p.kill(); });
const req = async (m, u, b, h) => { const r = await fetch(U + u, { method: m, headers: Object.assign({ 'Content-Type': 'application/json', Origin: U }, h), body: b && JSON.stringify(b) }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 200); } return { s: r.status, j, c: (r.headers.getSetCookie() || []).map((x) => x.split(';')[0]).join('; ') }; };
(async () => {
  try {
    const PW = 'Test-' + require('crypto').randomBytes(6).toString('hex') + 'A1!';
    await start();
    const su = await req('POST', '/api/platform/signup', { shopName: 'Kofi Mart', slug: 'kofi-mart', ownerName: 'Kofi Mensah', email: 'kofi@example.com', phone: '0241234567', password: PW }); assert.equal(su.s, 200, JSON.stringify(su.j));
    assert.equal((await req('POST', '/api/platform/signup', { shopName: 'Kofi Mart', slug: 'kofi-mart', ownerName: 'Kofi Mensah', email: 'kofi@example.com', password: PW })).s, 409);
    const login = async (pw) => req('POST', '/api/platform/login', { email: 'kofi@example.com', password: pw });
    assert.notEqual((await login('wrong')).s, 200); const a = await login(PW); assert.equal(a.s, 200, JSON.stringify(a.j)); console.log('login answer has:', Object.keys(a.j).join(', '), a.c ? '+ cookie' : '');
    const tok = a.j.token || (a.j.shops && a.j.shops[0] && a.j.shops[0].token) || su.j.token, H = Object.assign({}, tok && { Authorization: 'Bearer ' + tok, 'X-Session': tok }, a.c && { Cookie: a.c }), S = '/kofi-mart';
    const put = (c, i, d) => req('POST', S + '/api/db/put', { c, id: i, d }, H);
    let r = await req('GET', S + '/api/db?since=0', null, H); assert.equal(r.s, 200, JSON.stringify(r)); const before = r.j.docs.length;
    r = await put('products', 'p1', { id: 1, name: 'Milk', price: 10, stock: 5 }); assert.equal(r.s, 200, JSON.stringify(r)); 
    const ids = await req('GET', S + '/api/ids', null, H); assert.equal(ids.j.ids.length, 50);
    r = await req('GET', S + '/api/db?since=0', null, H); assert.ok(r.j.docs.some((d) => d.c === 'products' && d.d.name === 'Milk')); assert.ok(r.j.docs.length > before - 1);
    r = await req('POST', S + '/api/backup/now', {}, H); console.log('backup now:', r.s, JSON.stringify(r.j).slice(0, 160)); assert.equal(r.s, 200);
    await stop(); await start();
    assert.equal((await login(PW)).s, 200); r = await req('GET', S + '/api/db?since=0', null, H); assert.equal(r.s, 200); assert.ok(r.j.docs.some((d) => d.c === 'products' && d.d.stock === 5));
    r = await req('GET', S + '/api/backups', null, H); console.log('backups:', (r.j.backups || []).map((x) => x.source).join(', '), '| error:', r.j.supabaseError);
    console.log('sign-up, login, product, backup, restart, login again: all passed');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await stop(); console.log('server log:', log.trim().split('\n').slice(0, 12).join('\n').slice(0, 900)); fs.rmSync(dir, { recursive: true, force: true }); }
})();
