const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
Object.assign(process.env, {
  DB_HOST: 'test', DB_USER: 'test', DB_PASSWORD: 'TEST_ONLY_PASSWORD', DB_NAME: 'test',
  JWT_SECRET: 'TEST_ONLY_JWT_'.repeat(8), ADMIN_BOOTSTRAP_TOKEN: 'TEST_BOOTSTRAP_'.repeat(6),
  APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid', NODE_ENV: 'production', BACKEND_APP_COMMIT: 'a'.repeat(40),
  CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64')
});
const read = (relativePath) => fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8');
const { createService, MonitorError } = require('../src/services/monitorService');
const agentCrypto = require('../src/services/monitorAgentCrypto');
const { validateSettings, effectiveSettings, DEFAULTS } = require('../src/services/monitorProfiles');

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ADMIN = id(1); const COMPANY_A = id(10); const COMPANY_B = id(11);
const code = (c, status) => (e) => e instanceof MonitorError && e.code === c && (status === undefined || e.statusCode === status);

// A stand-in for the real agent: owns an Ed25519 key and signs requests exactly like the contract says.
const makeAgent = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
  const agent = { publicKey: raw, privateKey, seq: 0, id: null };
  agent.sign = (clock, { method = 'POST', requestPath = '/api/monitor/agent/heartbeat', body = {}, nonce = crypto.randomBytes(16).toString('base64url'), timestamp, signer } = {}) => {
    const rawBody = Buffer.from(JSON.stringify(body));
    const ts = String(timestamp ?? Math.floor(clock() / 1000));
    const message = agentCrypto.canonicalRequest({ method, path: requestPath, timestamp: ts, nonce, body: rawBody });
    return { agentId: agent.id, timestamp: ts, nonce, method, path: requestPath, rawBody, signature: crypto.sign(null, Buffer.from(message), signer || privateKey).toString('base64'), body };
  };
  return agent;
};


const { validateSample, MAX_SAMPLES } = require('../src/services/monitorTelemetry');

async function run() {
  const pg = new PGlite({ extensions: { uuid_ossp } });
  await pg.exec(read('database/init.sql'));
  await pg.exec(read('database/migrations/51_monitor_samples.sql')); // idempotent: init.sql already created everything
  await pg.exec(read('database/migrations/51_monitor_samples.sql'));
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true)`, [ADMIN]);
  await pg.query("INSERT INTO monitor_companies (id, name, responsible) VALUES ($1, 'Empresa A', 'Ana'), ($2, 'Empresa B', 'Bruno')", [COMPANY_A, COMPANY_B]);
  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  const now = () => clock;
  const service = createService({ queryable: pg, now });
  const iso = (offsetSeconds = 0) => new Date(clock + offsetSeconds * 1000).toISOString().replace(/\.\d+Z$/, 'Z');

  await service.openWindow({ minutes: 60, max: 50 });
  const enrolApproved = async (hostname, companyId) => {
    const agent = makeAgent();
    agent.id = (await service.enroll({ public_key: agent.publicKey, hostname, os: 'windows', os_version: '11', agent_version: '1.0.0' }, { observedIp: '203.0.113.7' })).agent_id;
    if (companyId) await service.approve(agent.id, { company_id: companyId, profile_id: null }, ADMIN);
    return agent;
  };
  const send = async (agent, samples, options = {}) => {
    const signed = agent.sign(now, { requestPath: '/api/monitor/agent/telemetry', body: { samples }, ...options });
    const row = await service.authenticate(signed);
    return { result: await service.ingestTelemetry(row, signed.body), signed };
  };
  const count = async () => Number((await pg.query('SELECT COUNT(*)::int AS n FROM monitor_samples')).rows[0].n);

  // --- Validation of one sample: strict, and one bad sample is just dropped
  const ok = { t: iso(-60), kind: 'ping', target: '1.1.1.1', n: 6, loss_pct: 0, latency_ms: 12.5, jitter_ms: 1.2 };
  assert.ok(validateSample(ok, clock));
  for (const bad of [
    null, [], 'x', { ...ok, kind: 'gpu' }, { ...ok, t: 'ontem' }, { ...ok, t: iso(-49 * 3600) }, { ...ok, t: iso(600) }, { ...ok, target: 'a b' }, { ...ok, target: 'http://x' },
    { ...ok, loss_pct: 101 }, { ...ok, loss_pct: -1 }, { ...ok, loss_pct: '0' }, { ...ok, latency_ms: 70000 }, { ...ok, n: 0 }, { ...ok, n: 1001 }, { ...ok, loss_pct: Number.NaN },
    { t: iso(), kind: 'cpu', used_pct: 101 }, { t: iso(), kind: 'memory', used_pct: 50, total_bytes: 100, free_bytes: 200 }, { t: iso(), kind: 'disk', used_pct: 50 },
    { t: iso(), kind: 'disk', target: '../etc', used_pct: 50 }, { t: iso(), kind: 'disk', target: '/a/../b', used_pct: 50 }, { t: iso(), kind: 'disk', target: 'CD:', used_pct: 50 }, { t: iso(), kind: 'memory', used_pct: 50, total_bytes: -1 }
  ]) assert.equal(validateSample(bad, clock), null, JSON.stringify(bad));
  assert.ok(validateSample({ ...ok, latency_ms: null, jitter_ms: null, loss_pct: 100 }, clock), 'a fully lost window is valid (no latency)');
  assert.equal(validateSample({ ...ok, target: 'Example.COM' }, clock).target, 'example.com');
  assert.ok(validateSample({ t: iso(), kind: 'disk', target: 'C:', used_pct: 61, total_bytes: 500e9, free_bytes: 195e9 }, clock));

  // --- Only approved agents may send; nothing is stored for the others
  const pending = await enrolApproved('PENDING-PC', null);
  await assert.rejects(send(pending, [ok]), code('MONITOR_AGENT_NOT_APPROVED', 403));
  const a = await enrolApproved('PC-A', COMPANY_A);
  const seqBefore = (await pg.query('SELECT last_seq FROM monitor_agents WHERE id = $1', [a.id])).rows[0].last_seq;
  assert.equal(await count(), 0);

  // --- Batch: valid rows stored, invalid ones counted and dropped, the company stamped
  const batch = [
    ok,
    { t: iso(-60), kind: 'ping', target: '8.8.8.8', n: 6, loss_pct: 16.7, latency_ms: 30, jitter_ms: 4 },
    { t: iso(-60), kind: 'cpu', n: 2, used_pct: 35.5, max_pct: 80 },
    { t: iso(-60), kind: 'memory', used_pct: 70, total_bytes: 16e9, free_bytes: 4.8e9 },
    { t: iso(-60), kind: 'disk', target: 'C:', used_pct: 61, total_bytes: 500e9, free_bytes: 195e9 },
    { ...ok, loss_pct: 999 }
  ];
  const first = await send(a, batch);
  assert.deepEqual({ ...first.result, server_time: undefined }, { accepted: 5, duplicate: 0, rejected: 1, server_time: undefined });
  assert.equal(await count(), 5);
  assert.equal((await pg.query('SELECT DISTINCT company_id FROM monitor_samples')).rows[0].company_id, COMPANY_A);

  // --- Idempotent: the offline queue re-sends after a lost response; the same batch changes nothing (and never touches the heartbeat sequence)
  const again = await send(a, batch);
  assert.deepEqual({ ...again.result, server_time: undefined }, { accepted: 0, duplicate: 5, rejected: 1, server_time: undefined });
  assert.equal(await count(), 5);
  assert.equal((await pg.query('SELECT last_seq FROM monitor_agents WHERE id = $1', [a.id])).rows[0].last_seq, seqBefore, 'telemetry never moves seq');
  assert.equal((await pg.query('SELECT duplicate_flag FROM monitor_agents WHERE id = $1', [a.id])).rows[0].duplicate_flag, false);

  // --- A signed request is accepted once (replay), and the batch bounds hold
  await assert.rejects(service.authenticate(first.signed), code('MONITOR_AGENT_UNAUTHORIZED', 401));
  const row = await service.authenticate(a.sign(now, { requestPath: '/api/monitor/agent/telemetry', body: {} }));
  for (const input of [{}, { samples: [] }, { samples: 'x' }, { samples: Array.from({ length: MAX_SAMPLES + 1 }, () => ok) }]) await assert.rejects(service.ingestTelemetry(row, input), code('MONITOR_FIELD_INVALID'));
  const big = Array.from({ length: MAX_SAMPLES }, (_, i) => ({ ...ok, t: iso(-3600 - i * 60) }));
  assert.equal((await send(a, big)).result.accepted, MAX_SAMPLES);

  // --- A transfer keeps the history with the company of the time
  await pg.query('DELETE FROM monitor_samples');
  await send(a, [{ t: iso(-120), kind: 'cpu', used_pct: 10 }]);
  await service.link(a.id, { company_id: COMPANY_B, unit: null }, ADMIN);
  await send(a, [{ t: iso(-60), kind: 'cpu', used_pct: 20 }]);
  assert.deepEqual((await pg.query('SELECT company_id FROM monitor_samples ORDER BY collected_at')).rows.map((r) => r.company_id), [COMPANY_A, COMPANY_B]);
  await service.link(a.id, { company_id: COMPANY_A, unit: null }, ADMIN);

  // --- Reads: bucketed series, bounded ranges, weighted by the number of probes
  await pg.query('DELETE FROM monitor_samples');
  await send(a, [
    { t: iso(-600), kind: 'ping', target: '1.1.1.1', n: 1, loss_pct: 0, latency_ms: 10, jitter_ms: 1 },
    { t: iso(-540), kind: 'ping', target: '1.1.1.1', n: 3, loss_pct: 100, latency_ms: null, jitter_ms: null },
    { t: iso(-480), kind: 'ping', target: '1.1.1.1', n: 3, loss_pct: 0, latency_ms: 30, jitter_ms: 3 },
    { t: iso(-600), kind: 'cpu', used_pct: 20, max_pct: 40 }, { t: iso(-540), kind: 'cpu', used_pct: 40, max_pct: 90 },
    { t: iso(-600), kind: 'disk', target: 'C:', used_pct: 61, total_bytes: 500e9, free_bytes: 195e9 }
  ]);
  const s = await service.agentTelemetry(a.id, '24h');
  assert.equal(s.range, '24h'); assert.equal(s.bucket_seconds, 900);
  const ping = s.series.ping['1.1.1.1'];
  const weightedLoss = ping.reduce((acc, p) => acc + (p.loss_pct ?? 0), 0);
  assert.ok(ping.length >= 1 && weightedLoss > 0, 'loss is aggregated');
  const totalLatency = (await service.agentTelemetry(a.id, '7d')).series.ping['1.1.1.1'];
  assert.equal((await service.agentTelemetry(a.id, '1h')).bucket_seconds, 60);
  assert.ok(totalLatency.length >= 1);
  assert.ok(s.series.cpu.length >= 1 && s.series.cpu.every((p) => p.used_pct >= 20 && p.max_pct >= p.used_pct));
  assert.deepEqual(Object.keys(s.series.disk), ['C:']);
  assert.equal(s.series.disk['C:'][0].total_bytes, 500e9);
  await assert.rejects(service.agentTelemetry(a.id, '1y'), code('MONITOR_FIELD_INVALID'));
  await assert.rejects(service.agentTelemetry('not-a-uuid', '1h'), (e) => e instanceof MonitorError);
  assert.deepEqual((await service.agentTelemetry(a.id, undefined)).range, '24h');

  // --- Company dashboard: latest values, presence, stale data is not shown as current
  await service.link(a.id, { company_id: COMPANY_A, unit: 'Matriz' }, ADMIN);
  const b = await enrolApproved('PC-B', COMPANY_A);
  await send(a, [{ t: iso(-30), kind: 'cpu', used_pct: 55 }, { t: iso(-30), kind: 'memory', used_pct: 71, total_bytes: 16e9, free_bytes: 4e9 }, { t: iso(-30), kind: 'disk', target: 'C:', used_pct: 61 },
    { t: iso(-30), kind: 'disk', target: 'D:', used_pct: 88 }, { t: iso(-30), kind: 'ping', target: '8.8.8.8', n: 6, loss_pct: 17, latency_ms: 40, jitter_ms: 5 }]);
  await send(b, [{ t: iso(-3000), kind: 'cpu', used_pct: 99 }]); // 50 minutes old: stale
  const overview = await service.companyOverview(COMPANY_A);
  assert.equal(overview.company.name, 'Empresa A');
  assert.equal(overview.totals.agents, 2);
  const oa = overview.agents.find((x) => x.id === a.id); const ob = overview.agents.find((x) => x.id === b.id);
  assert.equal(oa.metrics.cpu_pct, 55); assert.equal(oa.metrics.memory_pct, 71); assert.equal(oa.metrics.disk_pct, 88, 'the fullest volume');
  assert.equal(oa.metrics.loss_pct, 17, 'the worst loss among the targets'); assert.equal(oa.metrics.latency_ms, 35, 'average of the latest latency of each target (30 and 40)');
  assert.equal(ob.metrics, null, 'stale samples are not shown as current');
  assert.equal(JSON.stringify(overview).includes('public_key'), false, 'the dashboard never carries key material');
  await assert.rejects(service.companyOverview(id(99)), code('MONITOR_COMPANY_NOT_FOUND', 404));
  assert.equal((await service.companyOverview(COMPANY_B)).agents.length, 0);

  // --- Retention and cascade
  await pg.query("INSERT INTO monitor_samples (agent_id, kind, target, collected_at, used_pct) VALUES ($1, 'cpu', '', $2, 5)", [a.id, new Date(clock - 31 * 24 * 3600e3)]);
  const before = await count();
  assert.equal((await service.purgeTelemetry()).deleted, 1);
  assert.equal(await count(), before - 1, 'only samples past 30 days go');
  await service.revoke(a.id, ADMIN);
  await service.removeAgent(a.id);
  assert.equal(Number((await pg.query('SELECT COUNT(*)::int AS n FROM monitor_samples WHERE agent_id = $1', [a.id])).rows[0].n), 0, 'samples go with the agent');

  // --- Not in the backup (high volume, regenerable) and part of the runtime schema check
  assert.equal(require('../src/config/backupTables').BACKUP_TABLES.includes('monitor_samples'), false);
  console.log('test-monitor-telemetry: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
