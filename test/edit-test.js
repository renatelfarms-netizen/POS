'use strict';
// Editing a receipt: a service is never held back by stock; real products still are. Runs the real page in a phone-sized browser.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto'), { DatabaseSync } = require('node:sqlite');
const root = path.join(__dirname, '..'), PRE = /mt_docs/.test(fs.readFileSync(root + '/db.js', 'utf8')) ? 'mt' : /rs_docs/.test(fs.readFileSync(root + '/db.js', 'utf8')) ? 'rs' : 'mc';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-')), PORT = 34650, U = 'http://127.0.0.1:' + PORT, F = path.join(dir, 'db'), PWD = 'Kofi-2024x'; let log = '';
const env = Object.assign({}, process.env, { PORT, DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't', FAKE_DB: F, SUPABASE_BACKUP_TOKEN: 'x', PLATFORM_ADMIN_PASSWORD: 'Admin-test-1', BACKUP_DIR: path.join(dir, 'b'), HOME: dir, NODE_NO_WARNINGS: '1' }); delete env.PG_PASSWORD;
const p = spawn('node', ['-r', path.join(__dirname, 'fake-mysql.js'), 'server.js'], { cwd: root, env }); p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d));
const sql = (q, ...a) => { const d = new DatabaseSync(F); d.exec('PRAGMA busy_timeout=4000'); try { d.prepare(q).run(...a); } finally { d.close(); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => { let br; try {
  for (let i = 0; i < 80; i++) { try { await fetch(U + '/'); break; } catch (e) { await sleep(100); } } await sleep(600);
  br = await require('/opt/npm-tools/node_modules/playwright').chromium.launch(); const g = await (await br.newContext({ viewport: { width: 390, height: 844 } })).newPage(), errs = []; g.on('pageerror', (e) => errs.push(e.message));
  if (PRE === 'mt') {
    assert.equal((await fetch(U + '/api/platform/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopName: 'Kofi Mart', slug: 'kofi', ownerName: 'Kofi Mensah', email: 'k@example.com', phone: '0241234567', password: PWD }) })).status, 200);
    await g.goto(U + '/login'); await g.fill('#em', 'k@example.com'); await g.fill('#pw', PWD); await g.click('#lb');
  } else {
    const h = 'p2$aa$' + crypto.pbkdf2Sync(PWD, 'aa', 150000, 32, 'sha256').toString('hex');
    sql('INSERT INTO ' + PRE + "_docs (c, id, d, x, rev, updated_at) VALUES ('shop', 'main', ?, 0, 1, 1)", JSON.stringify({ staff: [{ id: 1, name: 'Kofi Mensah', role: 'owner', branch: 'both', pin: h, setupDone: true }], set: { name: 'Shop' } })); sql('INSERT INTO ' + PRE + "_meta (k, n) VALUES ('rev', 1), ('ids', 100), ('copied', 1)");
    await g.goto(U + '/pos'); await g.getByPlaceholder('Your name').fill('Kofi Mensah'); await g.locator('input[type=password]').first().fill(PWD); await g.getByRole('button', { name: 'Log in' }).click();
  }
  await g.waitForSelector('#who:visible', { timeout: 20000 }); await sleep(1500);
  const r = await g.evaluate(async () => {
    const now = Date.now(), I = (id, name, price, qty, x) => Object.assign({ id, name, price, cost: 0, qty, disc: 0 }, x), out = {}; me.role = 'owner'; if (!db.set.methods) db.set.methods = ['Cash', 'MoMo', 'Credit'];
    db.products.push({ id: 901, name: 'Rice', sku: '', cat: 'Food', price: 10, cost: 5, stock: 3, min: 1 }, { id: 902, name: 'Repairs', sku: '', cat: 'Services', price: 20, cost: 0, stock: 0, min: -1, svc: true });
    const items = [I(77001, 'Ginger compost', 30, 10, { svc: true }), I(901, 'Rice', 10, 1), I(902, 'Repairs', 20, 1), I(77002, 'Deleted thing', 5, 1)], total = 335;
    db.sales.push({ id: 5001, ts: now, items, sub: total, disc: 0, sdisc: 0, total, pays: [{ m: 'Cash', amt: total }], method: 'Cash', cust: null, by: me.id, byName: me.name });
    const go = (q, add) => { editDlg(5001); if (add) { $('#ed_add').value = '902'; edAdd(); } q.forEach((v, k) => { ed.items[k].qty = v; }); ed.reason = 'mistake'; ed.pays = [{ m: 'Cash', amt: edCalc().total }]; edSave(); const m = document.querySelector('#ed_err'), open = !!ed; const t = open && m ? m.textContent : 'saved'; ed = null; $('#dlg').classList.remove('on'); $('#modal').classList.remove('on'); return t; };
    const st = (i) => db.products.find((p) => p.id === i).stock, mv = () => db.moves.length, m0 = mv();
    out.svc = go([100, 1, 1, 1]); out.svcQty = sale(5001).items[0].qty; out.flag = sale(5001).items[0].svc; out.total = sale(5001).total; out.saved = go([100, 1, 50, 1]); out.svcStock = st(902); out.moves = mv() - m0;
    out.tooMany = go([100, 9, 50, 1]); out.gone = go([100, 1, 50, 4]); out.ok = go([100, 3, 50, 1]); out.rice = st(901); out.down = go([5, 1, 2, 1]); out.rice2 = st(901);
    refundDlg(5001); [...document.querySelectorAll('[id^=rq_]')].forEach((e) => { e.value = 1; }); const m1 = mv(), w = doRefund(5001); for (let i = 0; i < 40 && !document.querySelector('#ask.on #ask_ok'); i++) await new Promise((k) => setTimeout(k, 100)); document.querySelector('#ask_ok').click(); await w; out.refMoves = db.moves.slice(m1).map((x) => x.name).join(); out.rice3 = st(901); $('#modal').classList.remove('on'); return out;
  });
  console.log(JSON.stringify(r)); assert.equal(r.svc, 'saved'); assert.equal(r.svcQty, 100); assert.equal(r.flag, true); assert.equal(r.total, 3035); assert.equal(r.saved, 'saved'); assert.equal(r.svcStock, 0); assert.equal(r.moves, 0, 'a service made a stock move');
  assert.equal(r.tooMany, 'Not enough Rice in stock for that quantity (3 left).'); assert.match(r.gone, /Deleted thing is no longer/); assert.equal(r.ok, 'saved'); assert.equal(r.rice, 1); assert.equal(r.down, 'saved'); assert.equal(r.rice2, 3); assert.equal(r.refMoves, 'Rice'); assert.equal(r.rice3, 4); assert.deepEqual(errs, []);
  console.log('receipt editing (services and stock): all passed');
} catch (e) { console.error(e); console.error(log.slice(-600)); process.exitCode = 1; } finally { if (br) await br.close(); p.kill(); fs.rmSync(dir, { recursive: true, force: true }); } })();
