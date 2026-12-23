'use strict';
// Runs the same calls on the real Supabase functions (schema*.sql in a local Postgres, PGDB) and on db.js, and compares every answer.
Object.assign(process.env, { DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't' });
require('./fake-mysql');
const { spawn } = require('child_process'), crypto = require('crypto'), my = require('../db');
const ps = spawn('psql', ['-qAt', '-v', 'ON_ERROR_STOP=0', process.env.PGDB]); let buf = '', wait = null;
ps.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\u0001END\n')) >= 0) { const o = buf.slice(0, i); buf = buf.slice(i + 5); wait(o); } });
let err = ''; ps.stderr.on('data', (d) => (err += d));
const pq = (sql) => new Promise((ok) => { err = ''; wait = (o) => ok(o.trim()); ps.stdin.write(sql + ';\n\\echo ' + "'\u0001END'" + '\n'); });
const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'object' ? "'" + JSON.stringify(v).replace(/'/g, "''") + "'::jsonb" : typeof v === 'string' ? "E'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'" : String(v);
const pg = async (fn, a) => { const o = await pq('select to_jsonb(' + fn + '(' + ["p_token => 'tok'", ...Object.entries(a).map(([k, v]) => k + ' => ' + lit(v))].join(', ') + '))'); await new Promise((r) => setTimeout(r, err ? 0 : 1)); if (err) { const e = err; err = ''; throw new Error(e.trim().split('\n')[0]); } return o === '' ? null : JSON.parse(o); };
// Times, random ids and serial numbers differ between two databases: compare their kind only.
const ids = [new Map(), new Map()], key = (v, o) => (typeof v === 'number' ? (o ? 'order#' : 'backup#') + v : v);
const norm = (v, s) => { if (Array.isArray(v)) return v.map((x) => norm(x, s)); if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[ids[s].get(k) || k] = ['created_at', 'trial_ends', 'sent', 'exp', 'at', 'done_at', 'created'].includes(k) && v[k] !== null ? 'TIME' + Math.round((typeof v[k] === 'number' ? v[k] : Date.parse(v[k])) / 864e5) : k === 'until' || /_until$/.test(k) ? (v[k] ? Date.parse(v[k]) : null) : k === 'id' && typeof v[k] === 'number' ? (ids[s].get(key(v[k], 'txid' in v)) || v[k]) : norm(v[k], s); return Object.fromEntries(Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : 1))); } return typeof v === 'string' ? ids[s].get(v) || v : v; };
let n = 0, bad = 0, errs = 0; const seen = {};
async function both(fn, a, shop, order) {
  const A = shop === undefined ? Object.assign({}, a) : Object.assign({ p_shop: shop && shop[0] }, a), B = shop === undefined ? Object.assign({}, a) : Object.assign({ p_shop: shop && shop[1] }, a); let x, y, ex, ey;
  if (a.p_id && Array.isArray(a.p_id)) { A.p_id = a.p_id[0]; B.p_id = a.p_id[1]; }
  try { x = await pg(fn, A); } catch (e) { ex = e; } try { y = await my.call(fn, B); } catch (e) { ey = e; }
  n++; seen[fn] = (seen[fn] || 0) + 1; if (ex) errs++;
  if (/_create$|_add$|backup_save$/.test(fn) && x && y && x.id && y.id) { ids[0].set(key(x.id, 'txid' in x), 'new' + n); ids[1].set(key(y.id, 'txid' in y), 'new' + n); }
  const f = (v, s) => { let r = norm(JSON.parse(JSON.stringify(v === undefined ? null : v)), s); if (order && Array.isArray(r)) r = r.map((q) => JSON.stringify(q)).sort(); return JSON.stringify(r); };
  if (!!ex !== !!ey || (!ex && f(x, 0) !== f(y, 1))) { bad++; if (bad < 15) console.log('DIFF', fn, JSON.stringify(a).slice(0, 300), '\n  pg', ex ? ex.message : f(x, 0).slice(0, 400), '\n  my', ey ? ey.message : f(y, 1).slice(0, 400)); }
  return [x, y];
}
let seed = 7; const R = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % k; }, pick = (L) => L[R(L.length)];
(async () => {
  const shops = [], T = 'Ɛyɛ "quoted" \\ \' GH₵ 😀\nline';
  for (const s of ['alpha', 'beta-shop', 'gamma', 'alpha']) { const [x, y] = await both('mt_shop_create', { p_slug: s, p_name: 'Shop ' + T, p_owner: 'O', p_email: 'a@b.c', p_phone: null, p_trial_days: pick([365, 0, 999]) }); if (x.id) { ids[0].set(key(x.id, 'txid' in x), s); ids[1].set(key(y.id, 'txid' in y), s); shops.push([x.id, y.id]); } }
  const day = Date.now();
  const doc = (c) => c === 'shop' ? pick([{ staff: [], set: {} }, null, { set: { a: 1 } }, { staff: [{ id: 1, n: T }, { id: 2 }], set: { biz: 'school', branches: pick(['2', 2, 1]), store: { open: pick([true, false]) }, cur: '$', city: T } }])
    : /products/.test(c) ? pick([{ stock: R(20) / 4, n: T }, { n: 'x' }, { stock: String(R(9)) }]) : c === 'webOrders' ? { status: pick(['pending', 'paid', 'x']), z: 1, a: [1, { b: 2 }] }
    : c === 'platWd' ? pick([{ recs: [{ id: 1 }] }, { recs: 3 }]) : pick([{ recs: [{ total: R(100) / 4, ts: day + R(1e6), who: pick(['A', 'Platform', '—', null]) }, { total: 'x', ts: 'bad' }] }, { recs: null }, { b: 1, a: [T, null, true, 1.5] }, { a: [T, null, true, 1.5], b: 1 }, {}, []]);
  for (let i = 0; i < 2500; i++) {
    const s = pick(shops), c = pick(['shop', 'products', 'accra_products', 'webOrders', 'sales', 'log', 'customers', 'students', 'kot', 'platWd']), id = c === 'shop' ? 'main' : c === 'platWd' ? 'list' : pick(['a', 'A', 'b ', 'b', 'é', 'e']), k = R(20);
    if (k < 8) await both('mt_db_put', { p_col: c, p_id: id, p_data: doc(c) }, s);
    else if (k < 10) await both('mt_db_del', { p_col: c, p_id: id }, s);
    else if (k < 11) await both('mt_db_get', { p_col: c, p_id: id }, s);
    else if (k < 13) await both('mt_db_pull', { p_since: pick([0, null, R(300)]) }, s);
    else if (k < 14) await both('mt_ids', { p_n: pick([1, 3, 0, 500, null]) }, s);
    else if (k < 16) await both('mt_stock_take', { p_col: pick(['products', 'accra_products', 'sales']), p_id: id, p_qty: pick([1, 2.5, -1.25, 0]) }, s);
    else if (k < 18) await both('mt_order_claim', { p_ref: id }, s);
    else await both('mt_revs', {});
  }
  for (let i = 0; i < 510; i++) await both('mt_db_put', { p_col: 'notes', p_id: 'n' + i, p_data: { i } }, shops[2]);
  await both('mt_db_pull', { p_since: 0 }, shops[2]); await both('mt_shop_stats', {}, undefined, true); await both('mt_wd_list', {}, undefined, true);
  for (let i = 0; i < 300; i++) {
    const s = pick(shops), ph = pick(['0241111111', '0242222222']);
    await both('mt_acct_put', { p_phone: ph, p_data: pick([{ name: 'K', orders: [1, 2], blocked: true }, { name: 'Z', email: 'q@q' }, {}]), p_new: pick([true, false]) }, s); await both('mt_acct_get', { p_phone: ph }, s);
    if (R(4) === 0) await both('mt_acct_del', { p_phone: ph }, s); await both('mt_acct_list', {}, s, true);
    await both('mt_job_once', { p_k: pick(['a', 'b', 'c' + i, 'x'.repeat(250)]) }, s);
    await both('mt_otp_set', { p_k: 'staff:' + R(3), p_h: 'h' + i, p_minutes: pick([15, 0, 100]) }, s); await both('mt_otp_mark', { p_k: 'staff:' + R(3), p_try: pick([true, true, false]) }, s); await both('mt_otp_get', { p_k: 'staff:' + R(3) }, s);
    await both('mt_sms_take', { p_n: pick([1, 0, 3, -2, 30]) }, s);
    if (i % 9 === 0) { await both('mt_shop_set', { p_patch: pick([{ status: 'suspended' }, { status: 'active', note: T }, { sms_plan: 25, sms_until: new Date(day + 5 * 864e5).toISOString() }, { sms_plan: 0, sms_until: null }, { paid_until: null }, { trial_ends: '2027-01-02T03:04:05Z' }, {}]), p_id: s }); await both('mt_shop_list', {}, undefined, true); await both('mt_sms_usage', {}); await both('mt_shop_by_slug', { p_slug: pick(['alpha', 'ALPHA', 'none']) }); }
    if (i % 5 === 0) { const [x, y] = await both('mt_sms_order_add', { p_o: { gh: 30.5, sms: 300, months: pick([1, 20, undefined]), txid: 'TX' + R(12), payer: T, phone: '024', by: 'me' } }, s); if (x && x.id) { ids[0].set(key(x.id, 'txid' in x), 'ord' + i); ids[1].set(key(y.id, 'txid' in y), 'ord' + i); if (R(2)) for (let j = 0; j < 2; j++) await both('mt_sms_order_set', { p_id: [x.id, y.id], p_status: pick(['approved', 'declined']), p_note: null }); } await both('mt_sms_order_list', {}, pick([s, null]), true); }
    if (i % 6 === 0) { const d = { v: R(4) }, sha = crypto.createHash('sha256').update(JSON.stringify(d)).digest('hex'); const [x, y] = await both('mt_backup_save', { p_device: 'shop', p_name: 'Automatic', p_sha: sha, p_size: 5, p_counts: { products: 1 }, p_data: d }, s); if (x.id) { ids[0].set(key(x.id, 'txid' in x), 'bk' + i); ids[1].set(key(y.id, 'txid' in y), 'bk' + i); const g = [await pg('mt_backup_get', { p_shop: s[0], p_id: x.id }), await my.call('mt_backup_get', { p_shop: s[1], p_id: y.id })]; if (JSON.stringify(g[0]) !== JSON.stringify(g[1])) { bad++; console.log('DIFF backup_get'); } } await both('mt_backup_list', {}, s, true); }
  }
  for (const v of ['sk_test_' + 'a'.repeat(24), 'nope', '']) { await both('mt_ssecret_set', { p_name: 'paystack_secret', p_value: v }, shops[0]); await both('mt_ssecret_get', { p_name: 'paystack_secret' }, shops[0]); }
  await both('mt_ssecret_set', { p_name: 'other', p_value: 'x' }, shops[0]); await both('mt_secret_get', { p_name: 'mail_from' }); await both('mt_secret_get', { p_name: 'paystack_secret' });
  for (const v of [null, { on: true, off: ['a'], free: 3 }, { on: false, plans: [{ gh: 1, sms: 2 }] }]) for (const k of ['shared_sms', 'shared_pay']) { if (v) await both('mt_kv_set', { p_k: k, p_v: JSON.stringify(v) }); await both('mt_kv_get', { p_k: k }); await both('mt_shared_sms', {}); await both('mt_shared_pay', {}); await both('mt_sms_take', { p_n: 1 }, shops[1]); }
  await both('mt_kv_set', { p_k: 'zzz', p_v: '1' }); await both('mt_kv_get', { p_k: 'zzz' });
  for (const [m, d] of [['image/png', 'QUJD'], ['image/gif', 'QUJD'], ['image/png', 'x']]) await both('mt_photo_put', { p_key: 'a'.repeat(24), p_mime: m, p_data: d }, shops[0]);
  await both('mt_photo_get', { p_key: 'a'.repeat(24) }, shops[0]); await both('mt_photo_get', { p_key: 'none' }, shops[0]); await both('mt_photo_dump', { p_src: 'live', p_after: '', p_limit: 10 }); await both('mt_photo_dump', { p_src: 'orig', p_after: '', p_limit: 10 }); await both('mt_photo_count', {});
  await both('mt_shop_delete', { p_id: shops[0] }); await both('mt_shop_list', {}, undefined, true); await both('mt_db_pull', { p_since: 0 }, shops[0]); await both('mt_revs', {}); await both('mt_db_put', { p_col: 'x', p_id: 'y', p_data: {} }, shops[0]);
  const extra = ['mt_snap_due', 'mt_snap_done', 'mt_round'];
  console.log('calls', n, 'errors expected on both', errs, 'differences', bad); console.log('not tested:', my.names.filter((f) => !seen[f] && f !== 'mt_backup_get').join(', ') || 'none', '(new:', extra.join(', ') + ')');
  ps.stdin.end(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
