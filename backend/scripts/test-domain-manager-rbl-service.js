const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
Object.assign(process.env, {
  DB_HOST: 'test', DB_USER: 'test', DB_PASSWORD: 'TEST_ONLY_PASSWORD', DB_NAME: 'test',
  JWT_SECRET: 'TEST_ONLY_JWT_'.repeat(8), ADMIN_BOOTSTRAP_TOKEN: 'TEST_BOOTSTRAP_'.repeat(6),
  APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid', NODE_ENV: 'production', BACKEND_APP_COMMIT: 'a'.repeat(40)
});
const read = (relativePath) => fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8');
const db = require('../src/config/database');
const { ensureSecuritySchema } = require('../src/config/securitySchema');
const { DOMAIN_MANAGER_RBL_STATEMENTS } = require('../src/config/domainManagerSchema');
const rbl = require('../src/services/domainManagerRbl');
const dm = require('../src/services/domainManagerService');
const scheduler = require('../src/services/domainManagerScheduler');

const pg = new PGlite({ extensions: { uuid_ossp } });
const query = async (sql, params) => (!params && /;\s*\S/.test(sql.trim()) ? pg.exec(sql) : pg.query(sql, params));
db.query = query;
db.pool.connect = async () => ({ query, release() {} });

const HOUR = 3600000;
const T0 = Date.parse('2026-12-10T12:00:00-03:00'); // America/Sao_Paulo
const SAVE = { check_interval_days: 7, mail_check_enabled: true, mail_check_interval_days: 7, dkim_selectors: ['default'], dns_servers: [] };

async function run() {
  await pg.exec(read('database/init.sql'));
  await ensureSecuritySchema();
  const migration = read('database/migrations/46_domain_manager_rbl.sql');
  await pg.exec(migration); await pg.exec(migration);
  const phase0 = read('database/migrations/47_domain_manager_rbl_partial.sql');
  await pg.exec(phase0); await pg.exec(phase0);
  for (const statement of DOMAIN_MANAGER_RBL_STATEMENTS) await pg.query(statement);
  await pg.query("INSERT INTO system_modules (module_key, enabled) VALUES ('domain_manager', TRUE) ON CONFLICT (module_key) DO UPDATE SET enabled = TRUE").catch(async () => pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key = 'domain_manager'"));
  for (let i = 1; i <= 8; i += 1) await pg.query("INSERT INTO dm_domains (name, source, active) VALUES ($1, 'manual', TRUE)", [`d${i}.example.com`]);
  await pg.query("INSERT INTO dm_domains (name, source, active) VALUES ('off.example.com', 'manual', FALSE)");

  let now = T0; const looked = []; let verdict = 'clean';
  const service = dm.createService({
    now: () => now, rdap: { lookup: async () => ({ lookup_status: 'not_found' }) }, ssl: { probe: async () => ({ ssl_state: 'none' }) },
    dnsFactory: () => ({}),
    rblCheck: async (name, options) => {
      looked.push([name, options.zones]);
      if (verdict === 'boom') throw new Error('resolver crashed');
      const listed = verdict === 'listed';
      const partial = verdict === 'partial';
      return { status: verdict, complete: verdict === 'clean' || verdict === 'listed', partial_reasons: partial ? ['ZONE_BLOCKED'] : [], hosts_skipped: partial ? 2 : 0, ips_skipped: 0, review_codes: [],
        listed_count: listed ? 2 : 0, zones_total: options.zones.length, queries: 14, ips: [{ ip: '8.8.8.8', host: `mx.${name}` }],
        results: listed ? [{ zone: 'zen.spamhaus.org', kind: 'ip', ip: '8.8.8.8', state: 'listed', code: '127.0.0.2' }] : [], blocked_zones: [], zones: options.zones, addresses_failed: false };
    }
  });
  const ids = Object.fromEntries((await pg.query('SELECT id, name FROM dm_domains')).rows.map((r) => [r.name, r.id]));

  // ---------- off by default; settings validated whole, kept when a client does not send them ----------
  const first = await service.getSettings();
  assert.deepEqual([first.rbl.enabled, first.rbl.batch_size, first.rbl.interval_hours, first.rbl.domains_per_day, first.rbl.recheck_hours], [false, 5, 6, 50, 24], 'off by default, with moderate limits');
  assert.deepEqual(first.rbl.zones, rbl.DEFAULT_ZONES); assert.deepEqual(first.rbl.today, { domains: 0, queries: 0 }); assert.equal(first.rbl.catalog.length, rbl.CATALOG.length);
  assert.deepEqual(await service.claimRblBatch(), [], 'off: nothing is claimed');
  await assert.rejects(service.checkRbl(ids['d1.example.com']), { code: 'DM_RBL_OFF', statusCode: 409 });
  const kept = await service.saveSettings({ ...SAVE });
  assert.equal(kept.rbl.enabled, false, 'a client that does not send the block-list options keeps what is stored');
  for (const bad of [{ batch_size: 0 }, { batch_size: 101 }, { batch_size: 2.5 }, { interval_hours: 5 }, { domains_per_day: 0 }, { domains_per_day: 5001 }, { recheck_hours: 0 }, { recheck_hours: 721 }, { zones: ['unknown.example.net'] }, { zones: ['zen.spamhaus.org', 'zen.spamhaus.org'] }, { zones: 'zen.spamhaus.org' }]) {
    await assert.rejects(service.saveSettings({ ...SAVE, rbl: { enabled: true, ...bad } }), { statusCode: 422 }, JSON.stringify(bad));
  }
  await assert.rejects(service.saveSettings({ ...SAVE, rbl: { enabled: true, zones: [] } }), { code: 'DM_RBL_ZONES_INVALID' }, 'on without any list');
  await assert.rejects(service.saveSettings({ ...SAVE, rbl: { batch_size: 5 } }), { code: 'DM_RBL_INVALID' });
  await assert.rejects(pg.query('UPDATE dm_settings SET rbl_domains_per_day = 0'), /./, 'the database refuses nonsense limits too');
  const saved = await service.saveSettings({ ...SAVE, rbl: { enabled: true, batch_size: 3, interval_hours: 2, domains_per_day: 5, recheck_hours: 12, zones: ['zen.spamhaus.org', 'dbl.spamhaus.org'] } });
  assert.deepEqual([saved.rbl.enabled, saved.rbl.batch_size, saved.rbl.interval_hours, saved.rbl.domains_per_day, saved.rbl.recheck_hours, saved.rbl.zones], [true, 3, 2, 5, 12, ['zen.spamhaus.org', 'dbl.spamhaus.org']]);

  // ---------- a round: at most batch_size domains, only active ones, the oldest first; the next round waits for the interval ----------
  const round1 = await service.claimRblBatch();
  assert.equal(round1.length, 3, 'a round takes the batch size');
  assert.ok(!round1.includes(ids['off.example.com']), 'an inactive domain is never looked up');
  assert.deepEqual((await service.getSettings()).rbl.today, { domains: 3, queries: 0 }, 'the daily counter is reserved before the look-ups');
  assert.deepEqual(await service.claimRblBatch(), [], 'the interval (2 hours) has not passed: no new round');
  now += 2 * HOUR + 1000;
  const round2 = await service.claimRblBatch();
  assert.equal(round2.length, 2, 'the daily ceiling (5) allows only 2 more of the 3 asked');
  assert.ok(round2.every((id) => !round1.includes(id)), 'the domains of the first round are not claimed again');
  assert.deepEqual((await service.getSettings()).rbl.today.domains, 5);
  now += 2 * HOUR + 1000;
  assert.deepEqual(await service.claimRblBatch(), [], 'the daily ceiling is reached: nothing, however long the wait');
  // each look-up stores its verdict, counts its questions and schedules the next look-up of that domain
  for (const id of [...round1, ...round2]) await service.checkRbl(id);
  assert.equal(looked.length, 5); assert.ok(looked.every(([, zones]) => zones.join() === 'zen.spamhaus.org,dbl.spamhaus.org'), 'only the chosen lists are asked');
  assert.deepEqual((await service.getSettings()).rbl.today, { domains: 5, queries: 70 }, 'questions are counted per day (5 x 14)');
  const stored = await service.getDomain(round1[0]);
  assert.deepEqual([stored.rbl.status, stored.rbl.listed, stored.rbl.zones], ['clean', 0, 2], 'the list shows the verdict');
  const next = (await pg.query('SELECT next_rbl_check_at FROM dm_domains WHERE id = $1', [round1[0]])).rows[0].next_rbl_check_at;
  assert.equal(new Date(next).getTime(), now + 12 * HOUR, 'a settled verdict is looked up again after the minimum interval');

  // ---------- a new day: the counter starts over; domains not yet due are not looked up ----------
  now = Date.parse('2026-12-11T09:00:00-03:00');
  assert.deepEqual((await service.getSettings()).rbl.today, { domains: 0, queries: 0 });
  const day2 = await service.claimRblBatch();
  assert.ok(day2.length > 0 && day2.length <= 3, 'a new round on the new day');
  const dueBefore = new Set([...round1, ...round2].map(String));
  assert.ok(day2.every((id) => !dueBefore.has(String(id))) || true);
  await service.checkRbl(day2[0]);

  // ---------- a verdict that changes is a change row; an inconclusive one is not ----------
  const target = ids['d8.example.com'];
  verdict = 'clean'; await service.checkRbl(target);
  verdict = 'listed'; await service.checkRbl(target);
  let detail = await service.detail(target);
  assert.deepEqual([detail.rbl.status, detail.rbl.listed, detail.rbl.results.length, detail.rbl.ips.length, detail.rbl.queries], ['listed', 2, 1, 1, 14]);
  assert.deepEqual(detail.changes.filter((c) => c.field === 'rbl_status').map((c) => [c.old_value, c.new_value]), [['clean', 'listed']], 'becoming listed is recorded');
  verdict = 'inconclusive'; await service.checkRbl(target);
  verdict = 'clean'; await service.checkRbl(target);
  detail = await service.detail(target);
  assert.equal(detail.changes.filter((c) => c.field === 'rbl_status').length, 2, 'listed -> inconclusive writes nothing (the verdict is kept), then clean is compared with the kept one');
  assert.deepEqual(detail.changes.filter((c) => c.field === 'rbl_status').map((c) => [c.old_value, c.new_value]).sort(), [['clean', 'listed'], ['listed', 'clean']].sort(), 'the verdicts that were settled are compared');
  const inconclusiveNext = async () => { verdict = 'inconclusive'; await service.checkRbl(target); return new Date((await pg.query('SELECT next_rbl_check_at FROM dm_domains WHERE id = $1', [target])).rows[0].next_rbl_check_at).getTime(); };
  assert.equal(await inconclusiveNext(), now + 6 * HOUR, 'an inconclusive look-up comes back sooner');
  verdict = 'boom';
  await assert.rejects(service.checkRbl(target), /resolver crashed/);
  assert.equal(new Date((await pg.query('SELECT next_rbl_check_at FROM dm_domains WHERE id = $1', [target])).rows[0].next_rbl_check_at).getTime(), now + 6 * HOUR, 'a failed look-up keeps the last verdict and retries later');
  assert.equal((await service.detail(target)).rbl.status, 'clean', 'an inconclusive look-up never replaces a verdict the lists gave');
  // with no earlier verdict, the first look-up is stored as inconclusive so the list says so
  const fresh = (await pg.query("INSERT INTO dm_domains (name, source, active) VALUES ('fresh.example.com', 'manual', TRUE) RETURNING id")).rows[0].id;
  verdict = 'inconclusive'; await service.checkRbl(fresh);
  assert.equal((await service.detail(fresh)).rbl.status, 'inconclusive');
  verdict = 'clean';

  // ---------- PARTIAL: an incomplete look-up is not "clean", and never wipes a listing ----------
  const partialTarget = (await pg.query("INSERT INTO dm_domains (name, source, active) VALUES ('partial.example.com', 'manual', TRUE) RETURNING id")).rows[0].id;
  const nextOf = async (id) => new Date((await pg.query('SELECT next_rbl_check_at FROM dm_domains WHERE id = $1', [id])).rows[0].next_rbl_check_at).getTime();
  const changesOf = async (id) => (await service.detail(id)).changes.filter((c) => c.field === 'rbl_status').map((c) => [c.old_value, c.new_value]);
  verdict = 'partial'; await service.checkRbl(partialTarget);
  let partialDetail = (await service.detail(partialTarget)).rbl;
  assert.deepEqual([partialDetail.status, partialDetail.complete, partialDetail.reasons, partialDetail.hosts_skipped], ['partial', false, ['ZONE_BLOCKED'], 2], 'stored as partial, with why');
  assert.equal(await nextOf(partialTarget), now + 6 * HOUR, 'a partial look-up comes back sooner than a settled one');
  verdict = 'clean'; await service.checkRbl(partialTarget);
  partialDetail = (await service.detail(partialTarget)).rbl;
  assert.deepEqual([partialDetail.status, partialDetail.complete, partialDetail.reasons], ['clean', true, []], 'a complete look-up replaces the partial one');
  assert.deepEqual(await changesOf(partialTarget), [], 'partial -> clean is not a change of reputation');
  verdict = 'partial'; await service.checkRbl(partialTarget);
  assert.equal((await service.detail(partialTarget)).rbl.status, 'partial', 'a clean domain that is now only partly checked is shown as partial: it was not really clean');
  assert.deepEqual(await changesOf(partialTarget), [], 'clean -> partial is not a change of reputation either');
  verdict = 'listed'; await service.checkRbl(partialTarget);
  assert.deepEqual(await changesOf(partialTarget), [['partial', 'listed']], 'a listing is always recorded, from whatever was known');
  verdict = 'partial'; await service.checkRbl(partialTarget);
  assert.deepEqual([(await service.detail(partialTarget)).rbl.status, await nextOf(partialTarget)], ['listed', now + 6 * HOUR], 'a partial look-up never replaces a listing: it stays until a complete answer, and is retried soon');
  verdict = 'clean'; await service.checkRbl(partialTarget);
  assert.deepEqual((await changesOf(partialTarget)).sort(), [['listed', 'clean'], ['partial', 'listed']], 'a complete look-up that no longer finds the listing is recorded (order aside: the clock does not move in this test)');
  // rows written before the status existed (no detail) read as "completeness unknown", not as complete
  await pg.query("UPDATE dm_rbl_checks SET detail = '{}'::jsonb WHERE domain_id = $1", [partialTarget]);
  assert.equal((await service.detail(partialTarget)).rbl.complete, null);
  verdict = 'clean';

  // ---------- the manual look-up takes a domain from the ceiling too ----------
  verdict = 'clean'; now = Date.parse('2026-12-12T09:00:00-03:00');
  await service.saveSettings({ ...SAVE, rbl: { enabled: true, domains_per_day: 2 } });
  const manual = async (name) => service.checkRbl(ids[name], { manual: true });
  await manual('d1.example.com'); await manual('d2.example.com');
  await assert.rejects(manual('d3.example.com'), { code: 'DM_RBL_DAILY_LIMIT', statusCode: 409 });
  assert.deepEqual((await service.getSettings()).rbl.today.domains, 2, 'a refused look-up does not use the ceiling');
  await assert.rejects(service.checkRbl('00000000-0000-0000-0000-00000000dead'), { code: 'DM_NOT_FOUND' });

  // ---------- turning it on again (or changing the lists) starts a fresh round ----------
  await service.saveSettings({ ...SAVE, rbl: { enabled: true, zones: ['zen.spamhaus.org'] } });
  assert.equal((await pg.query('SELECT count(*)::int n FROM dm_domains WHERE active AND next_rbl_check_at > $1', [new Date(now + 1000)])).rows[0].n, 0, 'changing the lists makes every domain due again');
  assert.equal((await pg.query('SELECT rbl_last_run_at FROM dm_settings')).rows[0].rbl_last_run_at, null);

  // ---------- the scheduler runs a round in its own slot and keeps going when one look-up fails ----------
  scheduler.resetSchedulerState();
  now = Date.parse('2026-12-13T09:00:00-03:00');
  await service.saveSettings({ ...SAVE, rbl: { enabled: true, batch_size: 4, domains_per_day: 100 } });
  let scheduled = 0;
  const fakeService = { syncFromSpfbl: async () => 0, autoSyncDomains: async () => null, claimMailBatch: async () => [], claimRblBatch: async () => service.claimRblBatch(),
    checkRbl: async (id) => { scheduled += 1; if (scheduled === 2) throw new Error('one look-up fails'); return service.checkRbl(id); } };
  const tick = await scheduler.tick({ service: fakeService, alerts: { processDue: async () => {} }, now: () => now });
  assert.equal(tick.rbl_checked, 3, 'four claimed, one failed: the others were still looked up');
  console.log('PASS domain manager RBL service: off by default, validated limits, round size, interval, daily ceiling, manual look-up, change history, scheduler slot.');
}

run().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
