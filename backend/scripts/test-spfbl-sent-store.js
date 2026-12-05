const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
Object.assign(process.env, {
  DB_HOST: 'test', DB_USER: 'test', DB_PASSWORD: 'TEST_ONLY_PASSWORD', DB_NAME: 'test',
  JWT_SECRET: 'TEST_ONLY_JWT_'.repeat(8), ADMIN_BOOTSTRAP_TOKEN: 'TEST_BOOTSTRAP_'.repeat(6),
  APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid', NODE_ENV: 'production',
  BACKEND_APP_COMMIT: 'a'.repeat(40), CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64')
});
const read = (relativePath) => fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8');
const db = require('../src/config/database');
const { ensureSecuritySchema } = require('../src/config/securitySchema');
const sent = require('../src/services/spfblSentService');
const store = require('../src/services/spfblSentStore');
const settings = require('../src/services/spfblHistorySettingsService');
const scheduler = require('../src/services/spfblHistoryScheduler');
const { SPFBL_SENT_STATEMENTS } = require('../src/config/spfblSchema');

const pg = new PGlite({ extensions: { uuid_ossp } });
const query = async (sql, params) => (!params && /;\s*\S/.test(sql.trim()) ? pg.exec(sql) : pg.query(sql, params));
db.query = query;
db.pool.connect = async () => ({ query, release() {} });

// All data below is invented.
const NOW = Date.parse('2026-11-27T12:00:00Z');
const sec = (minutesAgo) => Math.floor(NOW / 1000) - minutesAgo * 60;
const raw = (n, extra = {}) => ({
  actionunixtime: String(sec(n)), sendunixtime: String(sec(n)), deliveredto: '', domain: 'exemplo.test', email: 'financeiro@exemplo.test', host: 'mx.destino.example', message: 'Accepted',
  msgid: `m${n}`, recipient: `dest${n}@destino.example`, sender: 'financeiro@exemplo.test', type: 'success', user: 'exemplo01', transport_is_remote: 1, ...extra
});
const S1 = '00000000-0000-0000-0000-0000000000a1';
const S2 = '00000000-0000-0000-0000-0000000000a2';

async function run() {
  await pg.exec(read('database/init.sql'));
  await ensureSecuritySchema();
  // The migration and the runtime statements can run again without changing anything.
  const migration = read('database/migrations/42_spfbl_sent_history.sql');
  await pg.exec(migration); await pg.exec(migration);
  for (const statement of SPFBL_SENT_STATEMENTS) await pg.query(statement);
  await pg.query("UPDATE spfbl_settings SET history_retention_days = 30 WHERE id = 1");
  for (const [id, name, host] of [[S1, 'srv-um', 'um.example.com'], [S2, 'srv-dois', 'dois.example.com']]) {
    await pg.query("INSERT INTO spfbl_whm_servers (id, name, host, whm_user, encrypted_token) VALUES ($1, $2, $3, 'root', 'x')", [id, name, host]);
  }
  await pg.query("UPDATE spfbl_settings SET modules = modules WHERE false").catch(() => {});
  // migration 45: the spam service per server and the direction of each line; arrivals stored by an earlier version (as if sent) become arrivals
  const migration45 = read('database/migrations/45_mail_report_spam_service_and_direction.sql');
  assert.equal((await pg.query('SELECT spam_enabled FROM spfbl_whm_servers WHERE id = $1', [S1])).rows[0].spam_enabled, false, 'a server with no provider connection starts with the service off');
  await pg.query("INSERT INTO spfbl_sent_records (server_id, record_key, event_type, sent_at, action_at, sender_domain, sender, recipient, detail, direction) VALUES ($1, $2, 'success', now(), now(), 'gmail.com', 'x@gmail.com', 'y@exemplo.test', '{\"user\":\"-remote-\"}'::jsonb, 'out'), ($1, $3, 'success', now(), now(), 'exemplo.test', 'a@exemplo.test', 'b@destino.example', '{\"user\":\"exemplo01\"}'::jsonb, 'out')", [S1, 'a'.repeat(64), 'b'.repeat(64)]);
  await pg.exec(migration45); await pg.exec(migration45);
  assert.deepEqual((await pg.query('SELECT direction FROM spfbl_sent_records ORDER BY record_key')).rows.map((r) => r.direction), ['in', 'out'], 'only the arrival changed direction');
  await assert.rejects(pg.query("UPDATE spfbl_sent_records SET direction = 'x'"), /./); await assert.rejects(pg.query("UPDATE spfbl_whm_servers SET spam_provider = 'other'"), /./, 'only homologated providers');
  await pg.query('DELETE FROM spfbl_sent_records');
  for (const statement of SPFBL_SENT_STATEMENTS) await pg.query(statement);

  // ---------- settings: 15 and 30 minutes, kept in step with the older column in hours ----------
  assert.deepEqual((await settings.get()).interval_options, [5, 10, 15, 30, 60, 120, 180]);
  assert.equal((await settings.get()).interval_minutes, 60, 'the default is hourly (the old daily default became 1 hour)');
  for (const minutes of [5, 10, 15, 30, 60, 120, 180]) assert.equal((await settings.update({ interval_minutes: minutes })).interval_minutes, minutes);
  assert.equal((await pg.query('SELECT history_interval_hours h FROM spfbl_settings WHERE id = 1')).rows[0].h, 4, '3 hours count as 4 in the older column');
  await settings.update({ interval_minutes: 15 });
  assert.equal((await pg.query('SELECT history_interval_hours h FROM spfbl_settings WHERE id = 1')).rows[0].h, 1, '15 minutes count as 1 hour in the older column');
  for (const statement of SPFBL_SENT_STATEMENTS) await pg.query(statement);
  assert.equal((await settings.get()).interval_minutes, 15, 'running the runtime schema again does not undo the choice');
  for (const bad of [7, 0, 45, '15', null, 1440, 240]) await assert.rejects(settings.update({ interval_minutes: bad }), { code: 'SPFBL_HISTORY_INTERVAL_INVALID' }, String(bad));
  await assert.rejects(pg.query('UPDATE spfbl_settings SET history_interval_minutes = 7'), /./, 'only the offered intervals are accepted by the database');

  // a database still on migration 42 (old options, daily default) is converted by migration 43
  const migration43 = read('database/migrations/43_spfbl_history_interval_options.sql');
  await pg.query('ALTER TABLE spfbl_settings DROP CONSTRAINT spfbl_settings_history_interval_options_check');
  await pg.query('UPDATE spfbl_settings SET history_interval_minutes = 60');
  await pg.query('ALTER TABLE spfbl_settings ADD CONSTRAINT spfbl_settings_history_interval_minutes_check CHECK (history_interval_minutes IN (15, 30, 60, 120, 240, 480, 720, 1440))');
  for (const [before, after] of [[1440, 60], [240, 180], [720, 180], [60, 60], [120, 120], [30, 30]]) {
    await pg.query('UPDATE spfbl_settings SET history_interval_minutes = $1 WHERE id = 1', [before]);
    await pg.exec(migration43);
    assert.equal((await pg.query('SELECT history_interval_minutes m FROM spfbl_settings WHERE id = 1')).rows[0].m, after, `${before} becomes ${after}`);
    await pg.query('ALTER TABLE spfbl_settings DROP CONSTRAINT spfbl_settings_history_interval_options_check');
    await pg.query('UPDATE spfbl_settings SET history_interval_minutes = 60');
    await pg.query('ALTER TABLE spfbl_settings ADD CONSTRAINT spfbl_settings_history_interval_minutes_check CHECK (history_interval_minutes IN (15, 30, 60, 120, 240, 480, 720, 1440))');
  }
  await pg.exec(migration43); await pg.exec(migration43);
  for (const statement of SPFBL_SENT_STATEMENTS) await pg.query(statement);

  // ---------- store: idempotent upsert, scope, filters, paging ----------
  const norm = (item) => sent.normalizeRecord(item);
  const batch = [norm(raw(5)), norm(raw(10, { type: 'failure', domain: '', message: '550 5.1.1 User unknown' })), norm(raw(20, { type: 'defer', message: '452 4.2.2 over quota' })),
    norm(raw(30, { domain: 'outro.test', email: 'x@outro.test', sender: 'x@outro.test' })), norm(raw(40, { sender: 'vendas@exemplo.test', email: 'vendas@exemplo.test' }))];
  assert.equal(await store.upsert(S1, batch), 5);
  assert.equal(await store.upsert(S1, batch), 5, 'the same lines read again are the same rows');
  assert.equal(await store.count(), 5);
  assert.equal(await store.upsert(S2, [norm(raw(5))]), 1, 'the same line on another server is another row');
  const all = await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1] });
  assert.deepEqual([all.period, all.filtered, all.rows.length], [5, 5, 5]);
  assert.deepEqual(all.rows.map((r) => r.detail.msgid), ['m5', 'm10', 'm20', 'm30', 'm40'], 'newest first');
  assert.deepEqual((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], domains: ['exemplo.test'] })).rows.map((r) => r.detail.msgid), ['m5', 'm10', 'm20', 'm40'], 'a failure without the domain field is attributed through the sender address');
  assert.deepEqual((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], domains: ['outro.test'] })).rows.map((r) => r.detail.msgid), ['m30']);
  assert.equal((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], domains: [] })).filtered, 0, 'no domain in scope shows nothing');
  const failed = await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], types: ['failure'] });
  assert.deepEqual([failed.filtered, failed.period], [1, 5], 'the count of the period ignores the result filter');
  assert.deepEqual((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], q: 'VENDAS'.toLowerCase(), by: 'sender' })).rows.map((r) => r.detail.msgid), ['m40']);
  assert.equal((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], q: 'dest10', by: 'recipient' })).filtered, 1);
  assert.equal((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], q: 'dest10', by: 'sender' })).filtered, 0);
  assert.equal((await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], q: '%' })).filtered, 0, 'wildcard characters are searched as text');
  assert.equal((await store.search({ sinceUnix: sec(25), serverIds: [S1] })).filtered, 3, 'the period start');
  const paged = await store.search({ sinceUnix: sec(24 * 60), serverIds: [S1], page: 99, pageSize: 2 });
  assert.deepEqual([paged.page, paged.pages, paged.rows.length], [3, 3, 1], 'a page past the end lands on the last one');
  assert.equal((await store.search({ sinceUnix: sec(24 * 60) })).period, 6, 'no server filter: every server');

  // the same line twice in one batch is stored once (a single statement cannot touch a row twice: PostgreSQL error 21000)
  await pg.query('DELETE FROM spfbl_sent_records WHERE server_id = $1', [S2]);
  assert.equal(await store.upsert(S2, [norm(raw(7)), norm(raw(7)), norm(raw(8)), norm(raw(7, { message: 'second copy' }))]), 2, 'three copies of one line and another line: two rows');
  assert.equal((await pg.query("SELECT detail->>'message' m FROM spfbl_sent_records WHERE server_id = $1 AND detail->>'msgid' = 'm7'", [S2])).rows[0].m, 'second copy', 'the last copy wins');
  const repository = require('../src/services/spfblHistoryRepository');
  const histRow = (id, status) => ({ id, recipient: 'a@exemplo.test', sender: 's@x.test', from: 's@x.test', replyto: '', result: 'ACCEPT', provider_status: status, provider_key: `k${id}`, timestamp: sec(5) });
  assert.equal(await repository.upsertRows([histRow('h1', 'NONE'), histRow('h1', 'WHITELISTED'), histRow('h2', 'NONE')], 'i'.repeat(64)), 2, 'a record repeated inside one page of the received history is stored once');
  await pg.query("DELETE FROM spfbl_history_records WHERE integration_hash = $1", ['i'.repeat(64)]);

  // ---------- service: reads from the database, collects in windows, tops up, scope ----------
  let clock = NOW; const asked = []; let serverRecords = []; let fail = null;
  const settingsRetention = async () => Number((await settings.read()).history_retention_days);
  const make = (extra = {}) => sent.createService({
    credentialsFor: async (id) => ({ id }), serverIdOf: async (domain) => (domain === 'semservidor.test' ? null : S1), allServers: async () => [{ id: S1, name: 'srv-um' }, { id: S2, name: 'srv-dois' }],
    serverIdsOf: async (names) => new Set(names.includes('exemplo.test') ? [S1] : []), now: () => clock, retentionDays: settingsRetention,
    createClient: () => ({ emailTrack: async (args) => {
      asked.push(args); if (fail) throw fail;
      return { records: serverRecords.filter((r) => Number(r.sendunixtime) > args.sinceUnix && Number(r.sendunixtime) < args.untilUnix), truncated: false, stats: [{ kind: 'delivered', chunks: 1, records: 1, ms: 5, error: null }] };
    } }), ...extra });
  await pg.query('DELETE FROM spfbl_sent_records');
  const service = make();
  serverRecords = [raw(5), raw(10, { type: 'failure', domain: '', message: '550 5.1.1 User unknown' }), raw(50, { type: 'defer', message: '452 4.2.2 Over quota' }), raw(60, { domain: 'outro.test', email: 'x@outro.test', sender: 'x@outro.test' }), raw(70, { type: 'rejected' }), raw(24 * 60 * 3)];
  // Opening the page never asks the WHM anything. Before the first scheduled collection the answer says so.
  const first = await service.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: {} });
  assert.deepEqual([first.collecting, first.rows.length, asked.length], [true, 0, 0], 'a server not collected yet is announced, and nothing is asked of the WHM');
  await service.collect(S1, { backfill: true }); // what the scheduler does
  const state = await store.getState(S1);
  assert.equal(state.through, Math.floor(NOW / 1000), 'the server is collected up to now');
  assert.ok(asked.length >= 10, 'the first collection goes back day by day, not in one call');
  assert.ok(asked.every((call) => call.untilUnix - call.sinceUnix <= 86400 + 60 && call.domain === undefined), 'no call spans more than a day and none carries a domain');
  const askedByCollection = asked.length;
  clock += 10 * 60 * 1000;
  const one = await service.search({ domain: 'exemplo.test', scope: ['exemplo.test', 'outro.test'], admin: false, query: {} });
  assert.equal(one.collecting, false); assert.ok(one.last_run_at, 'the last collection is reported');
  assert.deepEqual(one.rows.map((r) => r.detail.msgid), ['m5', 'm10', 'm50'], 'stored, translated again at read time, without other domains or refused mail');
  assert.deepEqual(one.rows.map((r) => r.result.label), ['Enviado', 'Email errado ou não existe', 'Caixa do destinatário cheia']);
  assert.deepEqual([one.retention_days, one.truncated, one.partial, one.servers_failed], [30, false, false, 0]);
  assert.equal('diagnostics' in one, false, 'no diagnostics unless asked');
  assert.deepEqual((await service.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: { period: '90d' } })).rows.length, 4, 'a longer period reaches older stored mail (capped by the retention)');
  for (let i = 0; i < 3; i += 1) { clock += 5 * 60 * 1000; await service.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: {}, diagnostics: true }); }
  assert.equal(asked.length, askedByCollection, 'opening the page, however often and however long after, never calls the WHM');
  // The scheduled run asks only for what is newer than the last one (plus a couple of minutes of margin), and a line already stored is not duplicated.
  serverRecords.push(raw(1, { msgid: 'mnew', sendunixtime: String(Math.floor(clock / 1000) - 30), actionunixtime: String(Math.floor(clock / 1000) - 30) }));
  const before = asked.length; const through = (await store.getState(S1)).through;
  await service.collect(S1);
  assert.ok(asked.length > before && asked.slice(before).every((call) => call.sinceUnix >= through - 121 && call.untilUnix - call.sinceUnix < 3600), 'only the new period is read: the data of the previous collection is not asked for again');
  assert.equal(asked.slice(before).length, 1, 'one short call, not a re-read');
  const topped = await service.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: {}, diagnostics: true });
  assert.equal(topped.rows[0].detail.msgid, 'mnew');
  assert.equal(topped.rows.filter((r) => r.detail.msgid === 'm5').length, 1, 'the safety margin does not duplicate a stored line');
  assert.deepEqual([topped.diagnostics.returned.success > 0, typeof topped.diagnostics.stored_period, Array.isArray(topped.diagnostics.calls)], [true, 'number', true]);
  assert.ok(!JSON.stringify(topped.diagnostics).includes('@'), 'the diagnostics carry counts, never addresses');
  // all domains: the Super Admin sees everything, any other account only its scope
  const admin = await service.search({ domain: sent.ALL, scope: [], admin: true, query: { page_size: '100' } });
  assert.ok(admin.rows.some((r) => r.sender_domain === 'outro.test') && admin.rows.every((r) => r.server), 'admin: every domain, with the server name');
  const mine = await service.search({ domain: sent.ALL, scope: ['exemplo.test'], admin: false, query: { page_size: '100' } });
  assert.ok(mine.rows.length > 0 && mine.rows.every((r) => r.sender_domain === 'exemplo.test') && mine.rows.every((r) => !('server' in r)), 'other accounts: their domains only');
  await assert.rejects(service.search({ domain: 'semservidor.test', scope: ['semservidor.test'], query: {} }), { code: 'SPFBL_SENT_NO_SERVER', statusCode: 409 });
  await assert.rejects(service.search({ domain: sent.ALL, scope: ['x.test'], admin: false, query: {} }), { code: 'SPFBL_SENT_NO_SERVER' });
  await assert.rejects(service.search({ domain: 'exemplo.test', scope: ['exemplo.test'], query: { period: 'x' } }), { code: 'SPFBL_SENT_PERIOD' });
  // a failing collection: what is stored is still shown, flagged as partial; the admin sees which server and why
  clock += 3 * 60 * 1000; fail = Object.assign(new Error('x'), { code: 'WHM_AUTH_REFUSED' });
  const throughBefore = (await store.getState(S1)).through;
  await assert.rejects(service.collect(S1), { code: 'WHM_AUTH_REFUSED' });
  const degraded = await service.search({ domain: sent.ALL, scope: [], admin: true, query: { page_size: '100' } });
  assert.deepEqual([degraded.partial, degraded.servers_failed > 0, degraded.rows.length > 0, degraded.servers_failed_names[0].code], [true, true, true, 'WHM_AUTH_REFUSED']);
  assert.equal((await store.getState(S1)).through, throughBefore, 'a failed collection does not advance');
  fail = null;
  // a window that comes back full is read again in halves, so nothing is lost behind the limit
  await pg.query('DELETE FROM spfbl_sent_records'); await pg.query('UPDATE spfbl_whm_servers SET sent_collected_through = $2 WHERE id = $1', [S1, new Date((Math.floor(NOW / 1000) + 13 * 60 * 1000 / 1000 - 3600 * 12) * 1000).toISOString()]);
  clock = NOW + 13 * 60 * 1000;
  const wide = []; for (let i = 0; i < 40; i += 1) wide.push(raw(0, { msgid: `w${i}`, recipient: `w${i}@destino.example`, sendunixtime: String(Math.floor(clock / 1000) - 600 - i * 900), actionunixtime: String(Math.floor(clock / 1000) - 600 - i * 900) }));
  const splitCalls = [];
  const splitter = make({ createClient: () => ({ emailTrack: async (args) => {
    splitCalls.push(args);
    const inside = wide.filter((r) => Number(r.sendunixtime) > args.sinceUnix && Number(r.sendunixtime) < args.untilUnix);
    return { records: inside.slice(0, 10), truncated: inside.length > 10, stats: [] }; // the server stops at 10 lines
  } }) });
  const splitRun = await splitter.collect(S1);
  assert.equal(splitRun.truncated, false, 'once split, no part is cut');
  assert.ok(splitCalls.length > 2, 'the full window was split');
  assert.equal(Number((await pg.query('SELECT count(*)::int n FROM spfbl_sent_records WHERE detail->>\'msgid\' LIKE \'w%\'')).rows[0].n), wide.filter((r) => Number(r.sendunixtime) > Math.floor(NOW / 1000) - 12 * 3600 - 130).length, 'every line is stored');
  // a window that fails halfway keeps the progress already made
  await pg.query('UPDATE spfbl_whm_servers SET sent_collected_through = NULL WHERE id = $1', [S1]);
  let n = 0; const flaky = make({ createClient: () => ({ emailTrack: async () => { n += 1; if (n === 4) throw Object.assign(new Error('x'), { code: 'WHM_TIMEOUT' }); return { records: [], truncated: false, stats: [] }; } }) });
  const partialRun = await flaky.collect(S1, { backfill: true });
  assert.deepEqual([partialRun.failed, partialRun.windows], [true, 3]);
  assert.ok((await store.getState(S1)).through > 0, 'the windows that worked are kept');
  const second = make({ createClient: () => ({ emailTrack: async (args) => { asked.push(args); return { records: [], truncated: false, stats: [] }; } }) });
  const resumedFrom = (await store.getState(S1)).through; asked.length = 0; await second.collect(S1);
  assert.ok(asked[0].sinceUnix >= resumedFrom - 7200 && asked.length < 10, 'the next run resumes from where it stopped');

  // ---------- arrivals from the cPanel records: kept only for a server without a spam service, and read from the recipient's side ----------
  await pg.query('DELETE FROM spfbl_sent_records'); await pg.query('UPDATE spfbl_whm_servers SET sent_collected_through = $2 WHERE id = $1', [S1, new Date(Date.now() - 1000).toISOString()]);
  clock = Date.now();
  const arrivalRecords = [raw(5), raw(6, { user: '-remote-', domain: '', email: 'c@destino.example', sender: 'c@destino.example', recipient: 'fin@exemplo.test', msgid: 'in1', transport_is_remote: 0 }),
    raw(7, { type: 'rejected', user: '-remote-', domain: '', email: 'spam@lixo.example', sender: 'spam@lixo.example', recipient: 'nobody@exemplo.test', msgid: 'in2', message: '550 5.1.1 Unknown user' })];
  const inboundAsked = [];
  const inboundMake = (flag) => make({ inboundFor: async () => flag, createClient: () => ({ emailTrack: async (args) => { inboundAsked.push(args.inbound); return { records: arrivalRecords.map((r) => ({ ...r, sendunixtime: String(Math.floor(clock / 1000) - 30), actionunixtime: String(Math.floor(clock / 1000) - 30) })), truncated: false, stats: [] }; } }) });
  await pg.query('UPDATE spfbl_whm_servers SET sent_collected_through = $2 WHERE id = $1', [S1, new Date(clock - 3600 * 1000).toISOString()]);
  await inboundMake(false).collect(S1);
  assert.deepEqual([...new Set(inboundAsked)], [false], 'a server with the spam service on does not ask for arrivals');
  assert.deepEqual((await pg.query("SELECT direction, count(*)::int n FROM spfbl_sent_records GROUP BY 1 ORDER BY 1")).rows.map((r) => [r.direction, r.n]), [['out', 1]], 'the provider is the source of arrivals: they are not stored');
  await pg.query('DELETE FROM spfbl_sent_records'); await pg.query('UPDATE spfbl_whm_servers SET sent_collected_through = $2 WHERE id = $1', [S1, new Date(clock - 3600 * 1000).toISOString()]);
  const cpanelSide = inboundMake(true);
  await cpanelSide.collect(S1);
  assert.ok(inboundAsked.includes(true), 'a server without the spam service asks for arrivals');
  const outList = await cpanelSide.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: { period: '24h' } });
  assert.deepEqual([outList.direction, outList.rows.map((r) => r.detail.msgid)], ['out', ['m5']], 'the sent list holds only what left');
  const inList = await cpanelSide.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: { period: '24h' }, direction: 'in' });
  assert.deepEqual([inList.direction, inList.rows.map((r) => r.detail.msgid).sort(), inList.rows.every((r) => r.direction === 'in')], ['in', ['in1', 'in2'], true], 'the received list holds the arrivals of the recipient domain, refused ones included');
  assert.deepEqual(inList.rows.map((r) => r.result.label).sort(), ['Recebido', 'Recusado: destinatário inexistente']);
  assert.deepEqual((await cpanelSide.search({ domain: 'exemplo.test', scope: ['exemplo.test'], admin: false, query: { status: 'refused' }, direction: 'in' })).rows.map((r) => r.detail.msgid), ['in2'], 'the filter of refused arrivals');
  assert.equal((await cpanelSide.search({ domain: 'lixo.example', scope: ['exemplo.test'], admin: true, query: {}, direction: 'in' })).rows.length, 0, 'the sender of an arrival is not the domain it belongs to');

  // ---------- retention ----------
  await pg.query('DELETE FROM spfbl_sent_records');
  await store.upsert(S1, [norm(raw(5)), norm(raw(24 * 60 * 40, { msgid: 'old' }))]);
  assert.equal(await store.prune(30), 1); assert.equal(await store.count(), 1);
  await store.upsert(S1, [norm(raw(24 * 60 * 20, { msgid: 'mid' }))]);
  const shrink = await settings.update({ retention_days: 60 });
  assert.equal(shrink.retention_days, 60);

  // ---------- the daily window of each collection (America/Sao_Paulo) and the separate interval of the sent mail ----------
  const dflt = await settings.get();
  assert.deepEqual([dflt.window_start, dflt.window_end, dflt.sent_window_start, dflt.sent_window_end], ['00:00', '23:59', '00:00', '23:59'], 'the whole day by default');
  assert.equal(dflt.sent_interval_minutes > 0, true);
  const changedWindows = await settings.update({ interval_minutes: 30, sent_interval_minutes: 10, window_start: '08:00', window_end: '18:30', sent_window_start: '22:00', sent_window_end: '06:00' });
  assert.deepEqual([changedWindows.interval_minutes, changedWindows.sent_interval_minutes, changedWindows.window_start, changedWindows.window_end, changedWindows.sent_window_start, changedWindows.sent_window_end], [30, 10, '08:00', '18:30', '22:00', '06:00'], 'each collection has its own interval and window');
  assert.equal((await settings.update({ sent_interval_minutes: 5 })).window_start, '08:00', 'leaving a field out keeps it');
  for (const bad of [{ window_start: '8:00' }, { window_end: '24:00' }, { sent_window_start: '12:60' }, { sent_window_end: 'abc' }, { window_start: 800 }, { window_start: '10:00', window_end: '10:00' }, { sent_window_start: '09:00', sent_window_end: '09:00' }]) {
    await assert.rejects(settings.update(bad), { code: 'SPFBL_HISTORY_WINDOW_INVALID' }, JSON.stringify(bad));
  }
  await assert.rejects(settings.update({ sent_interval_minutes: 45 }), { code: 'SPFBL_HISTORY_INTERVAL_INVALID' });
  await assert.rejects(pg.query('UPDATE spfbl_settings SET history_window_end = 1440'), /./, 'the database refuses an hour outside the day');
  const at = (hhmm) => Date.parse(`2026-11-27T${hhmm}:00-03:00`); // America/Sao_Paulo
  assert.deepEqual([settings.inWindow(at('08:00'), 480, 1110), settings.inWindow(at('18:30'), 480, 1110), settings.inWindow(at('07:59'), 480, 1110), settings.inWindow(at('18:31'), 480, 1110)], [true, true, false, false], 'a same-day window includes both ends');
  assert.deepEqual([settings.inWindow(at('23:00'), 1320, 360), settings.inWindow(at('03:00'), 1320, 360), settings.inWindow(at('06:00'), 1320, 360), settings.inWindow(at('12:00'), 1320, 360)], [true, true, true, false], 'a window may go past midnight');
  assert.equal(settings.inWindow(Date.parse('2026-11-27T02:30:00Z'), 1320, 360), true, 'the clock is America/Sao_Paulo, not UTC (23:30 there)');
  assert.deepEqual([settings.minutesOf('00:00'), settings.minutesOf('23:59'), settings.minutesOf('24:00'), settings.timeOf(1439), settings.timeOf(65)], [0, 1439, null, '23:59', '01:05']);
  // the scheduler honours them: outside the window nothing starts; inside, the server is due at once
  await pg.query("INSERT INTO system_modules (module_key, enabled) VALUES ('spfbl', TRUE) ON CONFLICT (module_key) DO UPDATE SET enabled = TRUE").catch(async () => pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key = 'spfbl'"));
  await pg.query('UPDATE spfbl_whm_servers SET sent_last_run_at = NULL, sent_collected_through = NULL');
  await pg.query("UPDATE spfbl_settings SET sent_window_start = 600, sent_window_end = 660, history_window_start = 600, history_window_end = 660");
  const windowRan = [];
  const windowSent = { collect: async (id) => { windowRan.push(id); return { stored: 0, windows: 1, truncated: false, failed: false }; } };
  scheduler.resetSchedulerState();
  assert.equal((await scheduler.tickSent({ sentService: windowSent, now: () => at('09:59') })).skipped, 'outside_window');
  assert.equal((await scheduler.tickSent({ sentService: windowSent, now: () => at('11:01') })).skipped, 'outside_window');
  assert.equal(windowRan.length, 0, 'nothing collected outside the window');
  assert.equal((await scheduler.tickSent({ sentService: windowSent, now: () => at('10:00') })).ran.length, 2, 'the window opens: every server is due and collected at once');
  assert.equal((await scheduler.tick({ collectors: { isRunning: () => false, forServer: () => { throw new Error('must not start'); } }, now: () => at('12:00') })).skipped, 'outside_window', 'the received history has its own window');
  await pg.query('UPDATE spfbl_settings SET sent_window_start = 0, sent_window_end = 1439, history_window_start = 0, history_window_end = 1439');
  await settings.update({ interval_minutes: 15, sent_interval_minutes: 15 });

  // ---------- scheduler: every server with a token, own claim, interval in minutes ----------
  await pg.query('UPDATE spfbl_whm_servers SET sent_last_run_at = NULL, sent_collected_through = NULL');
  await pg.query("INSERT INTO system_modules (module_key, enabled) VALUES ('spfbl', TRUE) ON CONFLICT (module_key) DO UPDATE SET enabled = TRUE").catch(async () => pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key = 'spfbl'"));
  await settings.update({ interval_minutes: 15, sent_interval_minutes: 15, retention_days: 30, confirm_shrink: true });
  const ran = [];
  const fakeSent = { collect: async (id, options) => { ran.push([id, options.backfill]); return { stored: 3, windows: 1, truncated: false, failed: false }; } };
  let t = NOW; scheduler.resetSchedulerState();
  const first1 = await scheduler.tickSent({ sentService: fakeSent, now: () => t });
  assert.equal(first1.ran.length, 2, 'both servers are collected (Matrix connection is not needed)');
  assert.deepEqual(ran.map((r) => r[1]), [true, true]);
  assert.equal((await scheduler.tickSent({ sentService: fakeSent, now: () => t })).skipped, 'not_due');
  t += 14 * 60 * 1000; assert.equal((await scheduler.tickSent({ sentService: fakeSent, now: () => t })).skipped, 'not_due', '14 minutes is not due on a 15-minute interval');
  t += 2 * 60 * 1000; assert.equal((await scheduler.tickSent({ sentService: fakeSent, now: () => t })).ran.length, 2, '16 minutes is due');
  await settings.update({ sent_interval_minutes: 60 }); t += 30 * 60 * 1000;
  assert.equal((await scheduler.tickSent({ sentService: fakeSent, now: () => t })).skipped, 'not_due', '30 minutes is not due on an hourly interval');
  const failing = { collect: async () => { throw Object.assign(new Error('x'), { code: 'WHM_TIMEOUT' }); } };
  t += 40 * 60 * 1000; const bad = await scheduler.tickSent({ sentService: failing, now: () => t });
  assert.equal(bad.ran[0].outcome.status, 'failed');
  assert.equal((await scheduler.tickSent({ sentService: fakeSent, now: () => t + 60 * 1000 })).skipped, 'not_due', 'a failed server waits before the next attempt');
  const audited = (await pg.query("SELECT metadata FROM system_audit_events WHERE action = 'spfbl_sent_collected' ORDER BY created_at DESC LIMIT 1")).rows[0];
  assert.ok(audited && !JSON.stringify(audited.metadata).includes('@'), 'the collection is audited, without addresses');
  console.log('PASS spfbl sent history: stored lines, idempotent upsert, scope, day windows, top-up, partial progress, retention, 15/30-minute interval and scheduler.');
}

run().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
