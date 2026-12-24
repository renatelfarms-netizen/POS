# Moving Tessa POS from Supabase to Hostinger MySQL

`db.js` answers the same calls as the Supabase functions. It is used only when `DB_NAME`, `DB_USER` and `DB_PASSWORD` are set; without them the server uses Supabase as before. So switching over (and back) is a settings change.

1. hPanel → Databases: create a MySQL database.
2. Stop changes on the old side (no sales while copying), then run `node migrate.js` with `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `PG_URL` and `PG_CA` (see the top of the file). It copies, reads everything back and compares it. Continue only if it ends with `OK`.
3. Test on a separate address, then set the `DB_*` variables on tessapos.shop. **Keep `SUPABASE_BACKUP_TOKEN`**: logins, receipt links and invoice links are signed with it.
4. Going back to Supabase after shops have made sales on MySQL would lose those sales.

Backups are then on the hosting only (files and MySQL). Keep a copy somewhere else too.

Tests: `PGDB=... node test/parity.js` (needs a local Postgres with the schema files and `test/live-guards.sql`), `node test/migrate-test.js`, `node test/app-test.js`. They run on a SQLite stand-in, so also test on the real MySQL.

Password reset (login page): a code goes only to the exact email or phone that was typed, and resets only accounts holding that contact. Tries are limited in `mt_hits`. Needs MySQL (no Supabase version). Test: `node test/reset-test.js`.

## Google Drive backup
`/admin` → Drive backup makes a Google Apps Script. It fetches every table each night (`drive.js`; keys, codes and the admin password are left out) and new photos once. Mictobystar (its own database) is included when `MICTO_DB_NAME`, `MICTO_DB_USER` and `MICTO_DB_PASSWORD` are set; restore it with `--mictobystar`. Restore into an empty database with `restore-drive.js`, then enter the Paystack, SMS and mail keys again. Test: `node test/drive-test.js`.

## Messages to shops

Written in /admin (📣 Messages). Tables `mt_msgs` (the messages) and `mt_msg_seen` (who read what). GET `/api/db` carries `msgv`, which changes when there is something new for that person; the app then loads `/api/notices`. Test: `node test/messages-test.js`.
