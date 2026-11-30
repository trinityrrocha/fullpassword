// Stored SPFBL history on a disposable native PostgreSQL: requests, admin decisions, direct unlock, re-block, uncertainty and — the point of
// the real database — concurrent claims. The Matrix client is stubbed (never a real provider); mail is stubbed.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const find = () => {
  const embedded = path.join(__dirname, '../node_modules/@embedded-postgres/linux-x64/native/bin');
  const candidates = [process.env.PG_BIN, ...(fs.existsSync('/usr/lib/postgresql') ? fs.readdirSync('/usr/lib/postgresql').sort().reverse().map((v) => `/usr/lib/postgresql/${v}/bin`) : []), embedded].filter(Boolean);
  const dir = candidates.find((d) => fs.existsSync(path.join(d, 'postgres')) && fs.existsSync(path.join(d, 'initdb')));
  if (!dir) throw new Error('PostgreSQL binaries not found (set PG_BIN).');
  return dir;
};
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const root = process.getuid() === 0;
const asServer = root ? { uid: 65534, gid: 65534 } : {};

async function main() {
  const bin = find();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spfbl-release-pg-'));
  if (root) fs.chownSync(dir, 65534, 65534);
  fs.chmodSync(dir, 0o755);
  const data = path.join(dir, 'data'); const port = await freePort();
  const sh = (cmd, args) => { const r = spawnSync(path.join(bin, cmd), args, { encoding: 'utf8', ...asServer }); if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr}`); };
  sh('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres']);
  sh('pg_ctl', ['-D', data, '-o', `-p ${port} -h 127.0.0.1 -k ${dir}`, '-l', path.join(dir, 'log'), '-w', 'start']);
  let database;
  try {
    Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PORT: String(port), DB_USER: 'postgres', DB_PASSWORD: 'unused', DB_NAME: 'postgres', NODE_ENV: 'test',
      JWT_SECRET: crypto.randomBytes(64).toString('hex'), CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), ADMIN_BOOTSTRAP_TOKEN: crypto.randomBytes(48).toString('hex'),
      APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid' });
    database = require('../src/config/database');
    const mails = [];
    const emailService = require('../src/services/emailService');
    emailService.sendEmail = async (mail) => { if (mail.to === 'bounce@example.invalid') throw new Error('smtp'); mails.push(mail); };
    const { ensureSecuritySchema } = require('../src/config/securitySchema');
    const matrix = require('../src/services/spfblMatrixClient');
    const servers = require('../src/services/spfblServersService');
    const access = require('../src/services/spfblAccessService');
    const domains = require('../src/services/spfblDomainsService');
    const release = require('../src/services/spfblReleaseService');
    const history = require('../src/services/spfblHistoryService');
    const controller = require('../src/controllers/spfblController');
    const read = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');
    await database.query(read('database/init.sql'));
    await ensureSecuritySchema();
    const migration30 = read('database/migrations/30_create_spfbl_history_storage.sql');
    await database.query(migration30); await database.query(migration30);
    const migration = read('database/migrations/29_create_spfbl_requests.sql');
    await database.query(migration); await database.query(migration); // idempotent
    await database.query("INSERT INTO system_modules (module_key, enabled) VALUES ('spfbl', TRUE) ON CONFLICT (module_key) DO UPDATE SET enabled = TRUE").catch(async () => database.query("INSERT INTO system_modules (key, enabled) VALUES ('spfbl', TRUE) ON CONFLICT (key) DO UPDATE SET enabled = TRUE"));


    const nowS = Math.floor(Date.now() / 1000);
    const iso = (ago) => new Date((nowS - ago) * 1000).toISOString();
    const D = 86400;
    const adminId = '00000000-0000-0000-0000-000000000001';
    await database.query("INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,is_active,is_super_admin,role) VALUES ($1,'a','a@example.invalid','H','W','S',TRUE,TRUE,'admin')", [adminId]);
    await domains.addManualDomain('one.example.com', adminId);
    const serverId = (await servers.createServer({ name: 'Servidor 1', host: 'srv.example.com', whm_user: 'root', token: 'WHMTOKENSENTINEL0123456789ABCDEF', matrix_user: 'ops@example.com', matrix_password: 'spfbl_ABCD1234_MATRIX_SECRET_SENTINEL_0123456789abcdefghij' }, adminId)).server.id;
    await database.query('UPDATE spfbl_domains SET server_id = $1', [serverId]);
    const { createCollector, integrationOf } = require('../src/services/spfblCollectorService');
    const repository = require('../src/services/spfblHistoryRepository');
    const historySettings = require('../src/services/spfblHistorySettingsService');
    const scheduler = require('../src/services/spfblHistoryScheduler');
    const credentials = await servers.getMatrixCredentials(serverId);
    const integration = integrationOf(credentials);
    const msg = (key, recipient, ago, result = 'BLOCK', status = 'NONE') => ({ key, recipient, sender: 'bad@out.example', from: '', replyto: '', result, arrival: iso(ago), status });
    const wipe = async () => { await database.query('DELETE FROM spfbl_history_records'); await database.query('DELETE FROM spfbl_history_runs'); };

    // a provider with 5 pages of 2 rows (newest first, 1 day apart) = 10 days
    let fetches = 0; let fail = false;
    let base = 0;
    const pageOf = (cursor) => { const n = cursor ? Number(cursor) : 0; return { messages: [msg(`K${n * 2}`, 'a@one.example.com', base + (n * 2 + 1) * D), msg(`K${n * 2 + 1}`, n === 1 ? 'x@unregistered.example' : 'b@one.example.com', base + (n * 2 + 2) * D)], next: n >= 4 ? null : String(n + 1), signature: `s${n}` }; };
    const build = (caps = {}) => createCollector({ fetchPage: async (cursor) => { fetches += 1; if (fail) throw new Error('boom'); await new Promise((r) => setTimeout(r, 5)); return pageOf(cursor); },
      credentials: async () => credentials, catalogue: async () => ['one.example.com'], sleep: async () => {}, caps });
    const collector = build();

    // full crawl, only registered domains stored, idempotent re-run
    let started = await collector.start({ trigger: 'manual', windowStartTs: nowS - 30 * D });
    let out = await started.done;
    assert.equal(out.status, 'done'); assert.equal(out.pages, 5); assert.equal(out.reachedEnd, true);
    assert.equal((await repository.stats(integration)).rows, 9, 'the unregistered domain is never stored');
    await (await collector.start({ trigger: 'manual', windowStartTs: nowS - 30 * D })).done;
    assert.equal((await repository.stats(integration)).rows, 9, 'a second run does not duplicate');
    let st = await collector.state(integration, nowS - 30 * D); assert.equal(st.complete, true);

    // single flight: concurrent starts share one crawl
    fetches = 0;
    const [s1, s2] = await Promise.all([collector.start({ trigger: 'manual', windowStartTs: nowS - 30 * D }), collector.start({ trigger: 'schedule', windowStartTs: nowS - 30 * D })]);
    assert.notEqual(s1.started, s2.started); assert.equal(s1.runId, s2.runId); await s1.done; assert.equal(fetches, 5);
    assert.equal(Number((await database.query("SELECT COUNT(*)::integer n FROM spfbl_history_runs WHERE status='running'")).rows[0].n), 0);

    // stops shortly after the wanted window instead of walking the whole history
    await wipe(); fetches = 0;
    out = await (await collector.start({ trigger: 'query', windowStartTs: nowS - 2 * D })).done;
    assert.ok(fetches < 5, `stopped after the window (${fetches} pages)`); assert.equal(out.status, 'done');
    assert.equal((await collector.state(integration, nowS - 2 * D)).complete, true);
    assert.equal((await collector.state(integration, nowS - 9 * D)).complete, false, 'a wider window is not claimed as complete');

    // a cap gives a partial result, never a false "complete"
    await wipe();
    out = await (await build({ maxPages: 2 }).start({ trigger: 'manual', windowStartTs: nowS - 30 * D })).done;
    assert.equal(out.status, 'capped'); st = await collector.state(integration, nowS - 30 * D); assert.equal(st.complete, false); assert.equal(st.capped, true);

    // failure is recorded without leaking the error text
    await wipe(); fail = true;
    out = await (await collector.start({ trigger: 'manual', windowStartTs: nowS - D })).done;
    assert.equal(out.status, 'failed'); st = await collector.state(integration, nowS - D); assert.ok(st.error); assert.ok(!JSON.stringify(st).includes('boom')); fail = false;

    // interrupted runs are closed instead of blocking
    await database.query("INSERT INTO spfbl_history_runs (integration_hash, trigger, status, window_start_at, started_at) VALUES ($1,'manual','running', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP - INTERVAL '2 hours')", [integration]);
    await collector.markInterrupted();
    assert.equal(Number((await database.query("SELECT COUNT(*)::integer n FROM spfbl_history_runs WHERE status='running'")).rows[0].n), 0);

    // retention: shrinking asks for confirmation, then deletes; options are fixed
    await wipe(); await (await collector.start({ trigger: 'manual', windowStartTs: nowS - 30 * D })).done;
    await database.query("UPDATE spfbl_history_records SET arrival_at = CURRENT_TIMESTAMP - INTERVAL '45 days' WHERE record_id IN (SELECT record_id FROM spfbl_history_records LIMIT 3)");
    await database.query('UPDATE spfbl_settings SET history_retention_days = 60 WHERE id = 1');
    await assert.rejects(historySettings.update({ retention_days: 45 }), { code: 'SPFBL_HISTORY_RETENTION_INVALID' });
    await assert.rejects(historySettings.update({ interval_minutes: 45 }), { code: 'SPFBL_HISTORY_INTERVAL_INVALID' });
    await assert.rejects(historySettings.update({ interval_minutes: 0 }), { code: 'SPFBL_HISTORY_INTERVAL_INVALID' });
    await assert.rejects(historySettings.update({ retention_days: 30 }), { code: 'SPFBL_HISTORY_SHRINK_CONFIRM', rows_to_delete: 3 });
    assert.equal((await repository.stats(integration)).rows, 9, 'nothing deleted without confirmation');
    const shrunk = await historySettings.update({ retention_days: 30, interval_minutes: 180, confirm_shrink: true });
    assert.equal(shrunk.deleted, 3); assert.equal(shrunk.retention_days, 30); assert.equal(shrunk.interval_minutes, 180); assert.deepEqual(shrunk.interval_options, [5, 10, 15, 30, 60, 120, 180]); assert.equal((await repository.stats(integration)).rows, 6);
    assert.equal((await historySettings.update({ retention_days: 90 })).retention_days, 90, 'growing needs no confirmation');

    // scope: reads are by domain; rows of a replaced Matrix account are purged
    await database.query("INSERT INTO spfbl_history_records (record_id, integration_hash, domain, recipient, sender, from_address, replyto, result, provider_status, provider_key, arrival_at) VALUES ($1,'other','one.example.com','z@one.example.com','s','','','BLOCK','NONE','KZ',CURRENT_TIMESTAMP)", ['f'.repeat(64)]);
    const filters = history.parseFilters({ status: 'Todos' });
    const page = await repository.selectPage({ domain: 'one.example.com', filters });
    assert.ok(page.rows.some((r) => r.id === 'f'.repeat(64) && r.integration.trim() === 'other'), 'reads are by domain; each row says which connection collected it (actions are refused for another one)');
    assert.equal((await repository.find('f'.repeat(64), 'two.example.com')), null, 'a record is only found under its own domain');
    assert.equal(await repository.purgeIntegration('other'), 1, 'rows of a replaced Matrix account are dropped');

    // the Matrix shows at most 1024 records per SERVER: hitting that ceiling is detected, and a non-overlapping next run is a GAP
    await wipe(); base = 30 * D;
    const limited = build({ providerLimit: 8 });
    out = await (await limited.start({ trigger: 'manual', windowStartTs: nowS - 60 * D })).done;
    assert.equal(out.providerLimit, true); assert.equal(out.gap, false, 'the first run has nothing to overlap');
    st = await limited.state(integration, nowS - 60 * D);
    assert.equal(st.complete, false, 'the ceiling is never reported as complete coverage'); assert.equal(st.provider_limit, true); assert.ok(st.since, 'it says since when the history is reliable');
    base = 0;
    out = await (await limited.start({ trigger: 'manual', windowStartTs: nowS - 60 * D })).done;
    assert.equal(out.gap, true, 'the new crawl does not overlap the previous one: records were lost in between');
    st = await limited.state(integration, nowS - 20 * D); assert.ok(st.gap_before); assert.equal(st.complete, false, 'a window that contains the gap is partial');
    assert.equal((await limited.state(integration, nowS - 5 * D)).complete, true, 'a window newer than the gap was fully read');
    base = 0; await wipe();
    out = await (await collector.start({ trigger: 'manual', windowStartTs: nowS - 30 * D })).done;
    assert.equal(out.providerLimit, false, 'a small history reaches its end below the ceiling'); assert.equal((await collector.state(integration, nowS - 30 * D)).complete, true);
    // continuous collection since the first run makes a window after it complete even at the ceiling
    base = 0; await wipe();
    const still = build({ providerLimit: 8 });
    await (await still.start({ trigger: 'manual', windowStartTs: nowS - 60 * D })).done;
    await database.query("UPDATE spfbl_history_runs SET started_at = CURRENT_TIMESTAMP - INTERVAL '40 days'");
    out = await (await still.start({ trigger: 'manual', windowStartTs: nowS - 60 * D })).done; // overlaps the previous run exactly: no gap
    assert.equal(out.gap, false);
    assert.equal((await still.state(integration, nowS - 20 * D)).complete, true, 'collected continuously since 40 days ago');
    assert.equal((await still.state(integration, nowS - 60 * D)).complete, false, 'before the first collection nothing is known');

    const collectors = { isRunning: () => collector.isRunning(), forServer: () => collector, markInterrupted: async () => {} };
    // scheduler: every N hours, claimed in the database, a failure gives the claim back
    await wipe(); await database.query('UPDATE spfbl_settings SET history_interval_minutes = 120 WHERE id = 1'); await database.query('UPDATE spfbl_whm_servers SET history_last_run_at = NULL');
    scheduler.resetSchedulerState();
    const first = await scheduler.tick({ collectors }); assert.ok(first.ran, JSON.stringify(first));
    assert.equal(first.ran[0].server_id, serverId);
    const second = await scheduler.tick({ collectors }); assert.equal(second.skipped, 'not_due');
    assert.ok(Number((await database.query("SELECT COUNT(*)::integer n FROM system_audit_events WHERE action='spfbl_history_collected'")).rows[0].n) >= 1);
    await database.query("UPDATE spfbl_whm_servers SET history_last_run_at = CURRENT_TIMESTAMP - INTERVAL '3 hours'");
    const before = (await database.query('SELECT history_last_run_at AS t FROM spfbl_whm_servers')).rows[0].t.getTime();
    scheduler.resetSchedulerState(); fail = true;
    const bad = await scheduler.tick({ collectors }); assert.equal(bad.ran[0].outcome.status, 'failed'); fail = false;
    assert.equal((await database.query('SELECT history_last_run_at AS t FROM spfbl_whm_servers')).rows[0].t.getTime(), before, 'a failed run gives the turn back');
    assert.equal((await scheduler.tick({ collectors })).skipped, 'not_due', 'a failed server waits before the next attempt');
    scheduler.resetSchedulerState(); await database.query("UPDATE spfbl_whm_servers SET history_last_run_at = CURRENT_TIMESTAMP - INTERVAL '90 minutes'");
    assert.equal((await scheduler.tick({ collectors })).skipped, 'not_due', '90 minutes is not due on a 2-hour interval');
    await database.query('UPDATE spfbl_settings SET history_interval_minutes = 60 WHERE id = 1');
    scheduler.resetSchedulerState();
    assert.ok((await scheduler.tick({ collectors })).ran, '90 minutes is due on a 1-hour interval');
    await database.query("UPDATE system_modules SET enabled = FALSE WHERE module_key = 'spfbl'").catch(() => {});

    console.log('PASS spfbl stored history (native PostgreSQL): crawl, idempotence, scope, cap, failure, interruption, retention confirmation, interval schedule, provider ceiling and gap detection.');
  } finally {
    try { await database?.pool.end(); } catch { /* ignore */ }
    spawnSync(path.join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], { ...asServer });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
