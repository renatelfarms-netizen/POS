'use strict';
// Checks the real MySQL with a temporary shop, which is deleted at the end. Runs on the test site only.
const assert = require('assert'), crypto = require('crypto');
module.exports = async function (db, log) {
  const tag = crypto.randomBytes(4).toString('hex'), call = db.call, t0 = Date.now(); let id = null, step = 'create shop';
  const many = (n, f) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));
  const before = await db.call('mt_revs'), nShops = Object.keys(before).length;
  try {
    const mk = await many(5, () => call('mt_shop_create', { p_slug: 'selftest-' + tag, p_name: 'Self test Ɛyɛ 😀', p_owner: 'Test', p_email: 'test@example.com', p_phone: '', p_trial_days: 1 }));
    id = mk.find((x) => x.id).id; assert.equal(mk.filter((x) => x.id).length, 1); assert.equal(mk.filter((x) => x.error === 'taken').length, 4);
    const S = { p_shop: id }, put = (c, i, d) => call('mt_db_put', { p_shop: id, p_col: c, p_id: i, p_data: d }), get = (c, i) => call('mt_db_get', { p_shop: id, p_col: c, p_id: i });
    step = 'documents'; const doc = { n: 'GH₵ "q" \\ \' 😀\n', a: [1, null, true, 1.5], o: { z: 1, a: 2 } };
    await put('products', 'P', doc); assert.deepEqual(await get('products', 'P'), doc); assert.equal(await get('products', 'p'), null); // capital and small letters differ
    assert.equal((await put('products', 'P', { o: { a: 2, z: 1 }, a: [1, null, true, 1.5], n: doc.n })).same, true);
    step = 'big document'; const big = { recs: Array.from({ length: 9000 }, (_, i) => ({ i, t: 'x'.repeat(200) })) }; await put('sales', 'big', big); assert.equal((await get('sales', 'big')).recs.length, 9000);
    step = 'staff guard'; await put('shop', 'main', { staff: [{ id: 1 }] }); assert.equal((await put('shop', 'main', { staff: [] })).kept, true); assert.equal((await call('mt_db_del', { p_shop: id, p_col: 'shop', p_id: 'main' })).kept, true); assert.equal((await get('shop', 'main')).staff.length, 1);
    step = '60 sales at once'; await put('products', 'p1', { stock: 50 }); const got = await many(60, () => call('mt_stock_take', { p_shop: id, p_col: 'products', p_id: 'p1', p_qty: 1 })); assert.equal(got.filter(Boolean).length, 50); assert.equal((await get('products', 'p1')).stock, 0);
    step = 'numbers at once'; const ids = (await many(60, () => call('mt_ids', { p_shop: id, p_n: 5 }))).flat(); assert.equal(new Set(ids).size, 300);
    step = '60 saves at once'; const revs = (await many(60, (i) => put('notes', 'n' + i, { i }))).map((r) => r.rev); assert.equal(new Set(revs).size, 60); const L = await call('mt_db_pull', { p_shop: id, p_since: 0 }); assert.equal(L.docs.filter((d) => d.c === 'notes').length, 60);
    step = 'order paid once'; await put('webOrders', 'o1', { status: 'pending' }); assert.equal((await many(20, () => call('mt_order_claim', { p_shop: id, p_ref: 'o1' }))).filter(Boolean).length, 1);
    step = 'one-time job'; assert.equal((await many(20, () => call('mt_job_once', { p_shop: id, p_k: 'j' }))).filter(Boolean).length, 1);
    step = 'one round'; assert.equal((await many(20, () => call('mt_round', { p_k: 'selftest-' + tag, p_ms: 60000 }))).filter(Boolean).length, 1);
    step = 'SMS allowance'; const sm = await many(30, () => call('mt_sms_take', { p_shop: id, p_n: 1 })); assert.equal(sm.filter((x) => x.ok).length, Math.min(30, sm[0].limit));
    step = 'SMS order'; assert.equal((await many(8, () => call('mt_sms_order_add', { p_shop: id, p_o: { gh: 30, sms: 300, txid: 'SELF' + tag } }))).filter((x) => x.id).length, 1);
    step = 'codes'; await call('mt_otp_set', { p_shop: id, p_k: 'k', p_h: 'h', p_minutes: 15 }); await many(5, () => call('mt_otp_mark', { p_shop: id, p_k: 'k', p_try: true })); assert.equal((await call('mt_otp_get', { p_shop: id, p_k: 'k' })).tries, 5);
    step = 'backup'; const bk = { p_shop: id, p_device: 'shop', p_name: 'x', p_sha: tag, p_size: 1, p_counts: { a: 1 }, p_data: big }; const b = await call('mt_backup_save', bk); assert.equal((await call('mt_backup_save', bk)).skipped, true); assert.equal((await call('mt_backup_get', { p_shop: id, p_id: b.id })).recs.length, 9000); assert.deepEqual((await call('mt_backup_list', S))[0].counts, { a: 1 });
    step = 'admin pages'; assert.ok((await call('mt_shop_stats')).length > nShops); assert.ok(id in await call('mt_sms_usage')); await call('mt_sms_order_list', { p_shop: null }); await call('mt_wd_list'); await call('mt_shared_sms'); await call('mt_shared_pay');
    step = 'done'; log('all checks passed on the real MySQL in ' + (Date.now() - t0) + ' ms');
  } catch (e) { log('FAILED at "' + step + '": ' + (e.code || '') + ' ' + String(e.message).split('\n')[0]); }
  finally {
    if (id) await call('mt_shop_delete', { p_id: id }).catch((e) => log('could not delete the temporary shop: ' + e.message));
    await db.getPool().query("DELETE FROM mt_kv WHERE k = ?", ['round:selftest-' + tag]).catch(() => {});
    const after = await call('mt_revs').catch(() => ({})); log('temporary shop deleted; other shops unchanged: ' + (JSON.stringify(Object.entries(before).sort()) === JSON.stringify(Object.entries(after).sort())));
  }
};
