'use strict';
Object.assign(process.env, { DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't' });
require('./fake-mysql');
const { execFileSync } = require('child_process'), db = require('../db'), { run } = require('../migrate'), assert = require('assert');
const pg = { query: async (s) => ({ rows: /^(BEGIN|COMMIT)/.test(s) ? [] : execFileSync('psql', ['-qAt', process.env.PGDB, '-c', s], { maxBuffer: 1e9 }).toString().split('\n').filter(Boolean).map((j) => ({ j })) }) };
const quiet = () => {};
(async () => {
  assert.equal((await run(pg, 'copy', console.log)).bad, 0);
  await assert.rejects(run(pg, 'copy', quiet), /already has/); assert.equal((await run(pg, 'again', quiet)).bad, 0); assert.equal((await run(pg, 'check', quiet)).bad, 0);
  const s = (await db.call('mt_shop_list'))[0].id;
  // backup marks
  assert.ok(s in await db.call('mt_snap_due')); const rev = (await db.call('mt_revs'))[s]; await db.call('mt_snap_done', { p_shop: s, p_rev: rev }); assert.ok(!(s in await db.call('mt_snap_due')));
  await db.call('mt_db_put', { p_shop: s, p_col: 'sales', p_id: 'new', p_data: { recs: [] } }); assert.ok(s in await db.call('mt_snap_due'));
  // rounds: once per period
  assert.equal(await db.call('mt_round', { p_k: 'r', p_ms: 200 }), true); assert.equal(await db.call('mt_round', { p_k: 'r', p_ms: 200 }), false); await new Promise((r) => setTimeout(r, 230)); assert.equal(await db.call('mt_round', { p_k: 'r', p_ms: 200 }), true);
  // a change on MySQL is noticed, and never overwritten
  assert.ok((await run(pg, 'check', quiet)).bad > 0); await assert.rejects(run(pg, 'again', quiet), /newer changes/);
  // 40 till sales at once: no lost stock, no repeated numbers
  await db.call('mt_db_put', { p_shop: s, p_col: 'products', p_id: 'p1', p_data: { stock: 30 } });
  const got = await Promise.all(Array.from({ length: 40 }, () => db.call('mt_stock_take', { p_shop: s, p_col: 'products', p_id: 'p1', p_qty: 1 }))); assert.equal(got.filter(Boolean).length, 30);
  const ids = (await Promise.all(Array.from({ length: 40 }, () => db.call('mt_ids', { p_shop: s, p_n: 3 })))).flat(); assert.equal(new Set(ids).size, 120);
  // backup retention
  const day = 864e5, now = Date.now(), pool = db.getPool();
  for (const [a, h] of [[1, 0], [1, 1], [3, 0], [3, 1], [100, 0]]) await pool.execute('INSERT INTO mt_backups (shop_id, created_at, device, sha256) VALUES (?, ?, ?, ?)', [s, Math.floor((now - a * day) / day) * day + (12 + h) * 36e5, 'keep', 'q' + a + h]);
  await db.call('mt_backup_save', { p_shop: s, p_device: 'keep', p_sha: 'zz', p_data: {} }); const L = (await db.call('mt_backup_list', { p_shop: s })).filter((x) => x.device === 'keep').map((x) => x.sha256); assert.ok(!L.includes('q1000') && !L.includes('q30') && L.includes('q31') && L.includes('zz'), L.join());
  console.log('migration, backup marks, rounds, stock and retention: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
