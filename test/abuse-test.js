'use strict';
// Emails shops write themselves (who may send, plain text, PDF only, confirmed sender), and the admin login staying open for the real admin.
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto'), assert = require('assert'), { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abuse-')), PORT = 34651, U = 'http://127.0.0.1:' + PORT, F = path.join(dir, 'db'), mails = []; let log = '';
const box = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { try { mails.push(JSON.parse(b)); } catch (e) {} r.end('{}'); }); }).listen(PORT + 1);
const env = Object.assign({}, process.env, { PORT, DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't', FAKE_DB: F, SUPABASE_BACKUP_TOKEN: 'x', PLATFORM_ADMIN_PASSWORD: 'Admin-test-1', BACKUP_DIR: path.join(dir, 'b'), HOME: dir, NODE_NO_WARNINGS: '1', MAIL_API_BASE: 'http://127.0.0.1:' + (PORT + 1), MAIL_CONFIRM_FROM: '2020-01-01T00:00:00Z' });
const p = spawn('node', ['-r', path.join(__dirname, 'fake-mysql.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env }); p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d));
const sql = (q, ...a) => { const d = new DatabaseSync(F); d.exec('PRAGMA busy_timeout=4000'); try { return /^select/i.test(q) ? d.prepare(q).all(...a) : d.prepare(q).run(...a); } finally { d.close(); } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const req = async (m, u, b, t, h) => { const r = await fetch(U + u, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, t && { Authorization: 'Bearer ' + t }, h), body: b && JSON.stringify(b) }); return { s: r.status, j: await r.json(), h: r.headers }; };
const PDF = { filename: 'report.pdf', content: Buffer.from('%PDF-1.4 test').toString('base64') }, codeOf = (m) => m.text.match(/\b\d{6}\b/)[0];
(async () => { let br; try {
  for (let i = 0; i < 80; i++) { try { await fetch(U + '/api/platform/info'); break; } catch (e) { await sleep(100); } }
  const A = {}; for (const [s, n] of [['kofi', 'Kofi Mart'], ['ama', 'Tessa POS Support'], ['yaa', 'Yaa Mart']]) { const r = await req('POST', '/api/platform/signup', { shopName: n, slug: s, ownerName: 'Owner ' + s, email: s + '@example.com', phone: '0241234567', password: 'Kofi-2024x' }); assert.equal(r.s, 200); A[s] = r.j.token; }
  for (const [k, v] of [['mail_api_token', 't'], ['mail_mailbox_id', 'b'], ['mail_from', 'x@example.com']]) sql("INSERT OR REPLACE INTO site_secrets VALUES(?, ?, 0)", k, v);
  const id = sql("SELECT id FROM mt_shops WHERE slug = 'kofi'")[0].id, pin = 'p2$aa$' + crypto.pbkdf2Sync('Staff-2024', 'aa', 150000, 32, 'sha256').toString('hex');
  const D = JSON.parse(sql("SELECT d FROM mt_docs WHERE shop_id = ? AND c = 'shop'", id)[0].d); for (const [i, r] of [[2, 'cashier'], [3, 'accountant'], [4, 'stock']]) D.staff.push({ id: i, name: 'S' + i + ' ' + r, role: r, branch: 'both', email: r + '@example.com', emailOK: true, setupDone: true, pin }); sql("UPDATE mt_docs SET d = ? WHERE shop_id = ? AND c = 'shop'", JSON.stringify(D), id); await sleep(16000);
  const tok = async (e) => (await req('POST', '/api/platform/login', { email: e + '@example.com', password: 'Staff-2024' })).j.shops[0].token;
  const mail = (s, t, b) => req('POST', '/' + s + '/api/mail/send', Object.assign({ to: ['boss@example.org'], subject: 'Report', body: 'Sales today' }, b), t), conf = (s, t, b) => req('POST', '/' + s + '/api/mail/confirm', b || {}, t);
  for (const r of ['cashier', 'stock']) { const t = await tok(r); assert.equal((await mail('kofi', t)).s, 403); assert.equal((await conf('kofi', t)).s, 403); }
  mails.length = 0; let r = await mail('ama', A.ama); assert.equal(r.s, 403); assert.equal(r.j.confirm, true); assert.equal(mails.length, 0, 'an unconfirmed shop sent an email');
  // the mark can't be planted or read by a device
  assert.equal((await req('POST', '/ama/api/db/put', { c: 'platMail', id: 'main', d: { ok: ['ama@example.com'] } }, A.ama)).s, 400);
  r = await conf('ama', A.ama); assert.equal(r.s, 200); assert.equal(mails.length, 1); assert.deepEqual(mails[0].to, ['ama@example.com']); assert.equal(mails[0].displayName, 'Tessa POS'); const code = codeOf(mails[0]);
  assert.equal((await conf('ama', A.ama)).j.again, true); assert.equal(mails.length, 1);
  assert.equal((await conf('ama', A.ama, { code: code === '111111' ? '222222' : '111111' })).s, 401); assert.equal((await conf('kofi', A.kofi, { code })).s, 400, 'a code worked in another shop'); assert.equal((await conf('ama', A.ama, { code })).j.confirmed, true); assert.equal((await conf('ama', A.ama, { code })).s, 400, 'a code worked twice');
  assert.ok(!(await req('GET', '/ama/api/db?since=0', null, A.ama)).j.docs.some((d) => d.c === 'platMail'));
  mails.length = 0; r = await mail('ama', A.ama, { subject: 'Suspended http://evil.example/x', body: 'Tap https://evil.example/login now or www.evil.example', html: '<a href="http://evil.example">Verify</a>', attachments: [PDF] }); assert.equal(r.s, 200);
  const m = mails[0]; assert.equal(m.html, undefined); assert.ok(!/evil/.test(JSON.stringify(m)), 'a link got through'); assert.equal(m.displayName, 'A shop using Tessa POS'); assert.match(m.text, /never asks for your password/); assert.equal(m.attachments[0].contentType, 'application/pdf');
  for (const a of [{ filename: 'x.exe', content: PDF.content }, { filename: 'x.pdf', content: Buffer.from('MZ evil').toString('base64') }, { filename: 'x.html', content: 'PGI+' }, null]) assert.equal((await mail('ama', A.ama, { attachments: [a] })).s, 400);
  // people are counted, not emails: a new shop reaches 20 a day
  r = await mail('ama', A.ama, { to: Array.from({ length: 10 }, (_, i) => 'a' + i + '@example.org') }); assert.equal(r.s, 200); r = await mail('ama', A.ama, { to: Array.from({ length: 10 }, (_, i) => 'b' + i + '@example.org') }); assert.equal(r.s, 429);
  // an accountant (Reports screen) can send once their own email is confirmed
  const acc = await tok('accountant'); mails.length = 0; assert.equal((await mail('kofi', acc)).j.confirm, true); await conf('kofi', acc); assert.deepEqual(mails[0].to, ['accountant@example.com']); await conf('kofi', acc, { code: codeOf(mails[0]) }); assert.equal((await mail('kofi', acc)).s, 200); assert.equal(mails[1].displayName, 'Kofi Mart'); assert.equal((await mail('kofi', A.kofi)).j.confirm, true, 'one person confirmed for another');
  console.log('emails: who, confirmed sender, no links, PDF only, limits: passed');

  // ---- admin login ----
  const adm = (pw, h) => req('POST', '/api/platform/admin/login', { password: pw }, null, h); r = await adm('Admin-test-1', { 'X-Forwarded-For': '5.5.5.5' }); assert.equal(r.s, 200); const set = r.h.get('set-cookie'); assert.match(set, /HttpOnly; Secure; SameSite=Strict/); const Cookie = set.split(';')[0];
  assert.equal((await req('GET', '/api/platform/admin/shops', null, null, { Cookie })).s, 401, 'the mark alone opened the admin page');
  let shut = 0; for (let i = 0; i < 40; i++) if ((await adm('bad' + i, { 'X-Forwarded-For': '9.9.8.' + i })).s === 429) { shut = i; break; } assert.ok(shut > 0 && shut <= 31); assert.equal((await adm('Admin-test-1', { 'X-Forwarded-For': '7.7.7.7' })).s, 429);
  assert.equal((await adm('Admin-test-1', { 'X-Forwarded-For': '5.5.5.5', Cookie })).s, 200, 'the real admin was locked out');
  assert.equal((await adm('Admin-test-1', { 'X-Forwarded-For': '7.7.7.8', Cookie: Cookie.slice(0, -2) + 'xx' })).s, 429, 'a forged mark worked');
  let own = 0; for (let i = 0; i < 12; i++) if ((await adm('bad' + i, { Cookie })).s === 429) { own = i; break; } assert.equal(own, 8, 'a known browser can guess without a limit');
  console.log('admin login: strangers cannot close it for the real admin: passed');

  // ---- real pages ----
  let pw; try { pw = require('/opt/npm-tools/node_modules/playwright'); } catch (e) { return; } br = await pw.chromium.launch(); const errs = [], g = await (await br.newContext({ viewport: { width: 390, height: 844 } })).newPage(); g.on('pageerror', (e) => errs.push(e.message));
  await g.goto(U + '/login'); await g.fill('#em', 'yaa@example.com'); await g.fill('#pw', 'Kofi-2024x'); await g.click('#lb'); await g.waitForSelector('#bell:visible', { timeout: 20000 }); await g.waitForTimeout(1500); mails.length = 0;
  await g.evaluate(() => { window.R1 = gmailSend(['boss@example.org'], 'Yaa Mart - Daily', 'Sales today', new Blob(['%PDF-1.4 x'], { type: 'application/pdf' }), 'daily.pdf').then(() => 'ok', (e) => 'no: ' + e.message); });
  await g.waitForSelector('#ask.on input', { timeout: 10000 }); await g.waitForTimeout(300); await g.screenshot({ path: '/tmp/e1.png' });
  await g.fill('#ask input', '000000'); await g.keyboard.press('Enter'); await g.waitForTimeout(900); assert.match(await g.textContent('#ask'), /not right/); await g.fill('#ask input', codeOf(mails[0])); await g.keyboard.press('Enter');
  assert.equal(await g.evaluate(() => window.R1), 'ok'); assert.equal(mails[1].attachments[0].filename, 'daily.pdf'); assert.equal(mails[1].displayName, 'Yaa Mart'); assert.equal(await g.evaluate(() => gmailText('b@example.org', 'Test', 'hi').then(() => 'ok', (e) => e.message)), 'ok', 'asked twice');
  assert.deepEqual(errs, []); console.log('app: first email asks for the code once, then sends: passed');
} catch (e) { console.error(e); console.error(log.slice(-800)); process.exitCode = 1; } finally { if (br) await br.close(); p.kill(); box.close(); fs.rmSync(dir, { recursive: true, force: true }); } })();
