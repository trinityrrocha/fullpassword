const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { BACKUP_TABLES, OPTIONAL_BACKUP_TABLES } = require('../src/config/backupTables');
const schema = require('../src/config/domainManagerSchema');

const read = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
const initSql = read('database/init.sql');
const open = async () => { const db = new PGlite({ extensions: { uuid_ossp } }); await db.exec(initSql); return db; };

// Phase 0 of the Delist work: the "partial" status needs a wider CHECK and a place for the detail; the two RBL tables must be in every backup.
async function run() {
  // ---------- 1. migration 47 on an installation that has the PUBLISHED migration 46 ----------
  const old = await open();
  // the table as migration 46 published it (status without "partial", no detail), created by the published file itself
  await old.exec('DROP TABLE dm_rbl_checks');
  await old.exec(read('database/migrations/46_domain_manager_rbl.sql'));
  assert.equal((await old.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'dm_rbl_checks' AND column_name = 'detail'")).rows.length, 0, 'the fixture is the old table');
  const ids = [];
  for (const name of ['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com', 'e.example.com']) ids.push((await old.query("INSERT INTO dm_domains (name, source, active) VALUES ($1, 'manual', TRUE) RETURNING id", [name])).rows[0].id);
  for (const [index, status] of ['clean', 'listed', 'inconclusive', 'no_ip'].entries()) await old.query('INSERT INTO dm_rbl_checks (domain_id, checked_at, status) VALUES ($1, now(), $2)', [ids[index], status]);
  await assert.rejects(old.query("INSERT INTO dm_rbl_checks (domain_id, checked_at, status) VALUES ($1, now(), 'partial')", [ids[4]]), /check constraint/i, 'before 47 the status "partial" does not exist');
  const m47 = read('database/migrations/47_domain_manager_rbl_partial.sql');
  await old.exec(m47); await old.exec(m47); // repeatable
  for (let round = 0; round < 2; round += 1) for (const statement of schema.DOMAIN_MANAGER_RBL_STATEMENTS) await old.query(statement); // the boot-time path, twice
  const rows = (await old.query('SELECT status, detail FROM dm_rbl_checks ORDER BY status')).rows;
  assert.deepEqual(rows.map((r) => r.status), ['clean', 'inconclusive', 'listed', 'no_ip'], 'the existing rows are kept as they were');
  assert.ok(rows.every((r) => JSON.stringify(r.detail) === '{}'), 'old rows get an empty detail: their completeness is unknown');
  await old.query("INSERT INTO dm_rbl_checks (domain_id, checked_at, status, detail) VALUES ($1, now(), 'partial', $2::jsonb)", [ids[4], JSON.stringify({ complete: false, reasons: ['ZONE_BLOCKED'] })]);
  await assert.rejects(old.query("UPDATE dm_rbl_checks SET status = 'bogus' WHERE domain_id = $1", [ids[0]]), /check constraint/i, 'the constraint still rejects anything else');
  // a fresh installation (init.sql) ends in the same place as an upgraded one
  const fresh = await open();
  const columns = async (db) => (await db.query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'dm_rbl_checks' ORDER BY column_name")).rows;
  assert.deepEqual(await columns(fresh), await columns(old), 'init.sql and the migrated table have the same columns');
  const checkOf = async (db) => (await db.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'dm_rbl_checks'::regclass AND contype = 'c'")).rows.map((r) => r.def.replace(/\s+/g, ' ')).sort();
  assert.deepEqual(await checkOf(fresh), await checkOf(old), 'and the same constraints');
  assert.match((await checkOf(fresh)).join(' '), /partial/);

  // ---------- 2. every dm_* table of the schema is in every backup, parents before children ----------
  const created = (text) => [...text.matchAll(/CREATE TABLE IF NOT EXISTS (dm_\w+)/g)].map((m) => m[1]);
  const inInit = created(initSql);
  const inBoot = [].concat(schema.DOMAIN_MANAGER_STATEMENTS, schema.DOMAIN_MANAGER_ALERT_STATEMENTS, schema.DOMAIN_MANAGER_ACCESS_STATEMENTS, schema.DOMAIN_MANAGER_MAIL_STATEMENTS, schema.DOMAIN_MANAGER_RBL_STATEMENTS).flatMap(created);
  assert.deepEqual([...new Set(inBoot)].sort(), [...new Set(inInit)].sort(), 'init.sql and the boot-time schema create the same dm_* tables');
  assert.ok(inInit.includes('dm_rbl_checks') && inInit.includes('dm_rbl_usage'));
  for (const table of inInit) {
    assert.ok(BACKUP_TABLES.includes(table), `${table} is missing from BACKUP_TABLES (V1, V2, cloud backup and restore all read that list)`);
    assert.ok(OPTIONAL_BACKUP_TABLES.has(table), `${table} must be optional: a package made before it existed has no entry for it`);
  }
  for (const [, table, body] of initSql.matchAll(/CREATE TABLE IF NOT EXISTS (dm_\w+) \(([\s\S]*?)\n\);/g)) {
    for (const [, parent] of body.matchAll(/REFERENCES (dm_\w+)\(/g)) assert.ok(BACKUP_TABLES.indexOf(parent) < BACKUP_TABLES.indexOf(table), `${parent} must be restored before ${table}`);
  }
  assert.equal(new Set(BACKUP_TABLES).size, BACKUP_TABLES.length, 'no table twice');

  // ---------- 3. what a backup reads (SELECT * as JSON) goes back through the restore insert unchanged ----------
  const source = await open();
  const domain = (await source.query("INSERT INTO dm_domains (name, source, active) VALUES ('rt.example.com', 'manual', TRUE) RETURNING id")).rows[0].id;
  await source.query("INSERT INTO dm_rbl_checks (domain_id, checked_at, status, listed_count, zones_total, queries, ips, results, detail) VALUES ($1, '2026-12-05T10:00:00Z', 'partial', 0, 6, 12, $2::jsonb, $3::jsonb, $4::jsonb)",
    [domain, JSON.stringify([{ ip: '8.8.8.8', host: 'mx.rt.example.com' }]), JSON.stringify({ items: [{ zone: 'zen.spamhaus.org', state: 'blocked', code: '127.255.255.254', codes: ['127.255.255.254'] }] }), JSON.stringify({ complete: false, reasons: ['ZONE_BLOCKED'], hosts_skipped: 0, ips_skipped: 0, review_codes: [] })]);
  await source.query("INSERT INTO dm_rbl_usage (day, domains, queries) VALUES ('2026-12-05', 7, 90)");
  const target = await open();
  const copy = async (table) => {
    const dump = (await source.query(`SELECT * FROM ${table}`)).rows.map((row) => JSON.parse(JSON.stringify({ table, row }))); // the line a package stores
    const info = new Map((await target.query('SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1', [table])).rows.map((r) => [r.column_name, r.data_type]));
    for (const { row } of dump) {
      const cols = Object.keys(row).filter((c) => info.has(c));
      const values = cols.map((c) => (['json', 'jsonb'].includes(info.get(c)) && row[c] !== null ? JSON.stringify(row[c]) : row[c]));
      await target.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, values);
    }
    return dump.length;
  };
  await copy('dm_domains'); assert.equal(await copy('dm_rbl_checks'), 1); assert.equal(await copy('dm_rbl_usage'), 1);
  const back = (await target.query('SELECT status, detail, results, ips FROM dm_rbl_checks')).rows[0];
  assert.deepEqual([back.status, back.detail.reasons, back.results.items[0].codes, back.ips[0].ip], ['partial', ['ZONE_BLOCKED'], ['127.255.255.254'], '8.8.8.8']);
  assert.equal((await target.query('SELECT day::text AS day, domains, queries FROM dm_rbl_usage')).rows[0].day, '2026-12-05', 'the day of the counter survives the round trip');
  console.log('PASS domain manager RBL phase 0: migration 47 over 46 (repeatable, rows kept), init.sql equivalence, backup coverage of every dm_* table, restore insert round trip.');
}

run().catch((error) => { console.error(error); process.exit(1); });
