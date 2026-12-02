'use strict';
// Demo mode (DEMO_MODE=1 on the hosting, e.g. demo.renatel.shop): a try-it-out copy of the POS and online shop.
// - The shop lives only in this server's memory. The demo never has Supabase keys, so it can never reach a real shop.
// - It opens with a made-up sample shop (products, a fortnight of sales, customers, expenses, staff) and goes back
//   to a fresh sample every night at midnight (Ghana time = UTC) and whenever the server restarts.
// - Secrets (Paystack, SMS, email) can't be saved, so no real payments, texts or emails ever go out.
// This file stands in for the Supabase database functions the server and online shop call (same names and answers).
const crypto = require('crypto');

const PW = 'demo1234'; // password of the sample staff, shown on the demo login screen
const STAFF = [
  { id: 1, name: 'Ama Owner', role: 'owner', phone: '0200000001' },
  { id: 2, name: 'Kofi Manager', role: 'manager', phone: '0200000002' },
  { id: 3, name: 'Esi Cashier', role: 'cashier', phone: '0200000003' },
  { id: 4, name: 'Yaw Rider', role: 'delivery', phone: '0200000004' }
];
const SEED_IDS = new Set(STAFF.map((s) => s.id));
const pinHash = (p) => { const salt = crypto.randomBytes(16).toString('hex'); return 'p2$' + salt + '$' + crypto.pbkdf2Sync(p, salt, 150000, 32, 'sha256').toString('hex'); };
let PIN = null; // hashed once per process (slow on purpose)

// ---- in-memory tables ----
let docs = new Map(); // 'col/id' -> { c, id, d, x, rev }
let rev = 0, nextId = 1000;
const otps = new Map(), jobs = new Set(), accts = new Map(), photos = new Map(), backups = [];

const key = (c, id) => c + '/' + id;
function put(c, id, d) {
  const k = key(c, id), cur = docs.get(k);
  if (cur && !cur.x && JSON.stringify(cur.d) === JSON.stringify(d)) return { ok: true, rev: cur.rev, same: true };
  const r = ++rev; docs.set(k, { c, id, d: JSON.parse(JSON.stringify(d)), x: false, rev: r }); return { ok: true, rev: r };
}
function del(c, id) { const cur = docs.get(key(c, id)); if (!cur || cur.x) return { ok: true, rev: null }; cur.x = true; cur.d = null; cur.rev = ++rev; return { ok: true, rev: cur.rev }; }
const get = (c, id) => { const v = docs.get(key(c, id)); return v && !v.x ? JSON.parse(JSON.stringify(v.d)) : null; };

// ---- the sample shop, dated around today ----
function rnd(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function seed() {
  const R = rnd(20261202), pick = (a) => a[Math.floor(R() * a.length)], now = Date.now(), D = 864e5;
  const day0 = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const dk = (t) => new Date(t).toISOString().slice(0, 10), mk = (t) => dk(t).slice(0, 7);
  let id = 100; const nid = () => ++id;
  const out = [];
  const staff = STAFF.map((s) => Object.assign({}, s, { pin: PIN, email: s.name.split(' ')[0].toLowerCase() + '@example.com', addr: 'Kumasi', setupDone: true, mustChange: false, fails: 0, locked: false },
    s.role === 'owner' ? {} : { branch: 'kum' }));
  const sup = [{ id: nid(), name: 'Aqua Supplies Ltd', phone: '0300000010' }, { id: nid(), name: 'Golden Feeds', phone: '0300000011' }];
  const P = [
    ['Goldfish (medium)', 'Fish & aquarium', 25, 12, 60], ['Tilapia fingerlings (100)', 'Fish & aquarium', 180, 110, 25], ['Catfish fingerlings (100)', 'Fish & aquarium', 200, 120, 20],
    ['Aquarium tank 60 L', 'Fish & aquarium', 650, 420, 6], ['Air pump', 'Tools', 85, 50, 15], ['Scoop net', 'Tools', 20, 11, 30], ['Water filter', 'Tools', 140, 90, 8],
    ['Fish feed 2 mm (1 kg)', 'Feed & supplements', 35, 24, 40], ['Fish feed 4 mm (15 kg)', 'Feed & supplements', 420, 330, 10], ['Layer mash (50 kg)', 'Feed & supplements', 380, 300, 4],
    ['Fish vitamins', 'Medications', 45, 25, 18], ['Antibiotic powder', 'Medications', 60, 35, 3], ['Egg incubator (64 eggs)', 'Tools', 1500, 1050, 5],
    ['Bottled water', 'Drinks', 3, 1.5, 48], ['Tank setup service', 'Services', 400, 0, 0]
  ].map(([name, cat, price, cost, stock], i) => ({ id: nid(), name, cat, price, cost, stock, min: cat === 'Services' ? -1 : 5, sku: 'DM-' + String(i + 1).padStart(4, '0'), unit: 'pcs', addBy: 1, addTs: day0 - 20 * D, ...(cat === 'Services' ? { svc: true } : {}) }));
  const C = [['Kwame Mensah', 'Ashanti', 'Kumasi'], ['Abena Boateng', 'Ashanti', 'Ejisu'], ['Yaw Asante', 'Ashanti', 'Kumasi'], ['Akosua Owusu', 'Ashanti', 'Obuasi'],
    ['Kojo Appiah', 'Bono', 'Sunyani'], ['Efua Mensima', 'Ashanti', 'Kumasi'], ['Nana Adjei Farms', 'Ashanti', 'Offinso'], ['Adwoa Sarpong', 'Eastern', 'Koforidua']]
    .map(([name, region, city], i) => ({ id: nid(), name, phone: '024000' + String(1001 + i), region, city, gps: '', owed: 0 }));
  const sales = [], exps = [], moves = [], log = [], dels = [];
  const sold = {};
  const sellers = [staff[1], staff[2]];
  for (let n = 13; n >= 0; n--) {
    const t0 = day0 - n * D, count = n === 0 ? 3 : 3 + Math.floor(R() * 4);
    for (let k = 0; k < count; k++) {
      const ts = t0 + (8 + k * 2 + R()) * 36e5, who = pick(sellers), lines = 1 + Math.floor(R() * 2), items = [];
      for (let j = 0; j < lines; j++) {
        const p = pick(P); if (items.some((x) => x.id === p.id)) continue;
        const qty = p.price > 300 ? 1 : 1 + Math.floor(R() * 4);
        items.push({ id: p.id, name: p.name, qty, price: p.price, cost: p.cost, disc: 0 });
      }
      const total = items.reduce((a, x) => a + x.qty * x.price, 0), r = R();
      const c = r < 0.45 ? pick(C) : null, credit = c && r < 0.12;
      const m = credit ? 'Credit' : r < 0.55 ? 'Cash' : r < 0.9 ? 'MoMo' : 'Card';
      const s = { id: nid(), ts, items, sub: total, disc: 0, sdisc: 0, total, method: m, pays: [{ m, amt: total }], tend: m === 'Cash' ? total : null, change: m === 'Cash' ? 0 : null,
        cust: c ? c.id : null, custName: c ? c.name : '', by: who.id, byName: who.name, tax: 0, taxRate: 0, refunds: [], dfee: 0 };
      if (credit) { s.due = dk(ts + 14 * D); c.owed += total; }
      sales.push(s);
      for (const it of items) sold[it.id] = (sold[it.id] || 0) + it.qty; // stock listed above is what is left after these sales
    }
    if (n % 2 === 0 || R() < 0.4) {
      const e = pick([['Transport', 'delivery to customer', 40], ['Utilities', 'prepaid electricity', 100], ['Airtime & data', 'shop phone data', 20], ['Transport', 'tank setup transport', 150], ['Other', 'cleaning materials', 25]]);
      exps.push({ id: nid(), ts: t0 + 12 * 36e5, cat: e[0], note: e[1], amt: e[2], by: 'Kofi Manager' });
    }
  }
  for (const p of P) if (!p.svc) moves.push({ ts: day0 - 15 * D, pid: p.id, name: p.name, qty: p.stock + (sold[p.id] || 0), reason: 'Opening stock', by: 'Ama Owner' });
  // a delivery on the way and one done
  const ds = sales.filter((s) => s.cust).slice(-2);
  ds.forEach((s, i) => { const c = C.find((x) => x.id === s.cust), d = { id: nid(), ts: s.ts, sale: s.id, name: c.name, phone: c.phone, addr: c.city + ' town centre', region: c.region, city: c.city, gps: '', note: '', items: s.items.map((x) => x.qty + ' × ' + x.name).join(', '), fee: 30, rider: 4, status: i ? 'Pending' : 'Delivered', by: s.byName, byId: s.by, when: '', cod: 0, codPaid: false }; if (!i) d.doneTs = s.ts + 3 * 36e5; s.dlv = d.id; dels.push(d); });
  log.push({ ts: day0 - 15 * D, sid: 1, who: 'Ama Owner', a: 'Shop opened', d: 'demo shop', b: 'kum' });
  const set = {
    name: 'Demo Shop', addr: 'Adum, Kumasi', phone: '0200000000', city: 'Kumasi', region: 'Ashanti', footer: 'Thank you for shopping with us!', cur: 'GH₵', tax: 0, low: 5, maxDisc: 20,
    methods: ['Cash', 'MoMo', 'Card', 'Credit'], cats: ['Rent', 'Salaries', 'Transport', 'Utilities', 'Stock purchase', 'Airtime & data', 'Other'],
    pcats: ['Drinks', 'Food & snacks', 'Provisions', 'Household', 'Other', 'Fish & aquarium', 'Feed & supplements', 'Medications', 'Tools', 'Services'],
    theme: 'light', look: { pal: 'emerald', font: 'system', size: 'md' }, skuPre: 'DM', skuAuto: true, rcpts: [], scheds: [], rq: [], invDue: 14, reqBuyer: true,
    whs: [{ k: 'main', name: 'Main warehouse' }], store: { open: true, msg: 'This is a demo shop. Payments are practice only.', pickup: true, delivery: true, dnote: '' },
    sessEpoch: now
  };
  out.push(['shop', 'main', { seq: 1, set, staff, suppliers: sup }]);
  for (const p of P) out.push(['products', 'p' + p.id, p]);
  // the Accra branch sells the same range (online customers in the south are served from Accra)
  for (const p of P) { const q = Object.assign({}, p, { id: nid(), stock: p.svc ? 0 : Math.round(p.stock * 0.6) + 2 }); out.push(['accra_products', 'p' + q.id, q]); }
  for (const c of C) out.push(['customers', 'c' + c.id, c]);
  const recs = (col, list, per) => { const g = {}; for (const r of list) { const k = (per === 'd' ? dk(r.ts) : mk(r.ts)) + '_demo_0'; r._c = k; (g[k] = g[k] || []).push(r); } for (const [k, v] of Object.entries(g)) out.push([col, k, { recs: v }]); };
  recs('sales', sales, 'd'); recs('log', log, 'd'); recs('expenses', exps, 'm'); recs('moves', moves, 'm'); recs('deliveries', dels, 'm');
  nextId = Math.max(nextId, id + 1);
  return out;
}

// Back to a fresh sample shop. Old records are marked deleted (devices that are open drop them) and everyone is signed out.
function reset() {
  if (!PIN) PIN = pinHash(PW);
  const fresh = seed(), keep = new Set(fresh.map(([c, id]) => key(c, id)));
  for (const [k, v] of docs) if (!v.x && !keep.has(k)) del(v.c, v.id);
  for (const [c, id, d] of fresh) put(c, id, d);
  otps.clear(); accts.clear(); backups.length = 0;
  console.log('demo: fresh sample shop (' + fresh.length + ' documents)');
}
function nightly() {
  const n = new Date(), next = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1);
  setTimeout(() => { try { reset(); } catch (e) { console.error('demo reset', e.message); } nightly(); }, next - n.getTime() + 1000).unref();
}

// ---- the database functions (same names, arguments and answers as in Supabase) ----
async function call(fn, a, raw) {
  if (raw) a = JSON.parse(raw);
  a = a || {};
  switch (fn) {
    case 'shop_db_get': return get(a.p_col, a.p_id);
    case 'shop_db_put':
      if (!/^[a-zA-Z_]{1,40}$/.test(a.p_col) || !/^[A-Za-z0-9_.-]{1,120}$/.test(a.p_id) || !a.p_data || typeof a.p_data !== 'object' || Array.isArray(a.p_data)) throw new Error('Supabase 400: bad document');
      return put(a.p_col, a.p_id, a.p_data);
    case 'shop_db_del': return del(a.p_col, a.p_id);
    case 'shop_db_pull': {
      const since = +a.p_since || 0, L = [...docs.values()].filter((v) => v.rev > since).sort((x, y) => x.rev - y.rev).slice(0, 500);
      return { docs: L.map((v) => ({ c: v.c, id: v.id, d: v.x ? null : v.d, x: v.x, rev: v.rev })), rev: L.length ? L[L.length - 1].rev : since, more: L.length === 500 };
    }
    case 'shop_ids': { const n = Math.min(Math.max(+a.p_n || 1, 1), 200), o = []; for (let i = 0; i < n; i++) o.push(nextId++); return o; }
    case 'web_stock_take': {
      if (!['products', 'accra_products'].includes(a.p_col)) throw new Error('Supabase 400: bad collection');
      const d = get(a.p_col, a.p_id), q = +a.p_qty; if (!d || !(q < 0 || (+d.stock || 0) >= q)) return null;
      d.stock = (+d.stock || 0) - q; put(a.p_col, a.p_id, d); return d;
    }
    case 'web_order_claim': { const d = get('webOrders', a.p_ref); if (!d || d.status !== 'pending') return false; d.status = 'processing'; put('webOrders', a.p_ref, d); return true; }
    case 'job_once': if (jobs.has(a.p_k)) return false; jobs.add(String(a.p_k).slice(0, 200)); return true;
    case 'otp_get': { const v = otps.get(a.p_k); return v ? Object.assign({}, v) : null; }
    case 'otp_set': otps.set(a.p_k, { h: a.p_h, exp: Date.now() + Math.max(1, Math.min(+a.p_minutes || 15, 60)) * 60000, tries: 0, sent: Date.now() }); return { ok: true };
    case 'otp_mark': { const v = otps.get(a.p_k); if (a.p_try) { if (v) v.tries++; } else otps.delete(a.p_k); return { ok: true }; }
    case 'web_acct_get': return accts.has(a.p_phone) ? JSON.parse(JSON.stringify(accts.get(a.p_phone).data)) : null;
    case 'web_acct_put': {
      const cur = accts.get(a.p_phone);
      if (a.p_new) { if (cur) return { ok: false, exists: true }; accts.set(a.p_phone, { data: a.p_data, created: new Date().toISOString() }); return { ok: true }; }
      if (!cur) return { ok: false, missing: true }; cur.data = a.p_data; return { ok: true };
    }
    case 'web_acct_list': return [...accts.entries()].map(([phone, v]) => ({ phone, name: v.data.name, email: v.data.email || '', region: v.data.region || '', branch: v.data.branch || '', created: v.created, orders: (v.data.orders || []).length, blocked: !!v.data.blocked })).sort((x, y) => y.created.localeCompare(x.created));
    case 'shop_photo_get': return photos.get(a.p_key) || null;
    case 'shop_photo_put': if (photos.size < 300 && !photos.has(a.p_key)) photos.set(a.p_key, { mime: a.p_mime, data: a.p_data }); return { ok: true, key: a.p_key };
    case 'site_secret_get': return null; // no Paystack key, SMS or email in the demo
    case 'site_secret_set': throw new Error('Supabase 403: not allowed in the demo');
    case 'site_backup_save': {
      const last = backups[0]; if (last && last.sha256 === a.p_sha) return { ok: true, skipped: true };
      const b = { id: ++rev, created_at: new Date().toISOString(), device: a.p_device, device_name: a.p_name, sha256: a.p_sha, size_bytes: a.p_size, counts: a.p_counts, data: a.p_data };
      backups.unshift(b); backups.length = Math.min(backups.length, 10); return { ok: true, id: b.id };
    }
    case 'site_backup_list': return backups.map(({ data, ...b }) => b);
    case 'site_backup_get': { const b = backups.find((x) => x.id === +a.p_id); return b ? b.data : null; }
  }
  throw new Error('Supabase 404: ' + fn + ' is not in the demo');
}

module.exports = { on: () => process.env.DEMO_MODE === '1', PW, STAFF, isSeed: (s) => !!s && SEED_IDS.has(s.id), call, start() { reset(); nightly(); } };
