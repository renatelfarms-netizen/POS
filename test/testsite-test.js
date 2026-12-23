'use strict';
// The test site must never reach the outside, and copies the data once.
const assert = require('assert'), { execFileSync } = require('child_process'), Module = require('module');
assert.equal(execFileSync('node', ['-e', "process.stdout.write(String(require('./testsite').on))"], { cwd: __dirname + '/..', env: { PATH: process.env.PATH } }).toString(), 'false');
Object.assign(process.env, { DB_NAME: 't', DB_USER: 't', DB_PASSWORD: 't', PLATFORM_HOST: 'x.hostingersite.com', PG_URL: 'postgresql://postgres.ref:[YOUR-PASSWORD]@aws-1-eu-west-2.pooler.supabase.com:5432/postgres', PG_PASSWORD: 'p@:/x' });
require('./fake-mysql');
let got; class Client { constructor(c) { got = c; } on() {} async connect() {} async end() {} async query(s) { return { rows: /^(BEGIN|COMMIT)/.test(s) ? [] : execFileSync('psql', ['-qAt', process.env.PGDB, '-c', s], { maxBuffer: 1e9 }).toString().split('\n').filter(Boolean).map((j) => ({ j })) }; } }
const L = Module._load; Module._load = function (n, ...r) { return n === 'pg' ? { Client } : L.call(this, n, ...r); };
globalThis.fetch = async (u) => { assert.match(u, /prod-ca-2021/); return { ok: true, text: async () => 'CA' }; };
const t = require('../testsite'), out = []; console.log = (m) => out.push(m);
(async () => {
  await assert.rejects(fetch('https://example.com'), /nothing is sent/); await t.copy(); await t.copy();
  assert.equal(got.password, 'p@:/x'); assert.equal(got.user, 'postgres.ref'); assert.equal(got.host, 'aws-1-eu-west-2.pooler.supabase.com'); assert.equal(got.ssl.ca, 'CA');
  assert.ok(out.some((x) => /OK: every record/.test(x)), out.join('\n')); assert.match(out.at(-1), /already finished/); assert.ok(!out.join().includes('p@:/x'));
  process.stdout.write('test site: ' + out.length + ' log lines, sends nothing, copies once: passed\n');
})().catch((e) => { console.error(e, out); process.exit(1); });
