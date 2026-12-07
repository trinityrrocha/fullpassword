const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
Object.assign(process.env, {
  DB_HOST: 'test', DB_USER: 'test', DB_PASSWORD: 'TEST_ONLY_PASSWORD', DB_NAME: 'test',
  JWT_SECRET: 'TEST_ONLY_JWT_'.repeat(8), ADMIN_BOOTSTRAP_TOKEN: 'TEST_BOOTSTRAP_'.repeat(6),
  APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid', NODE_ENV: 'production', BACKEND_APP_COMMIT: 'a'.repeat(40),
  CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64')
});
const read = (relativePath) => fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8');
const db = require('../src/config/database');
const { ensureSecuritySchema } = require('../src/config/securitySchema');
const agentCrypto = require('../src/services/monitorAgentCrypto');
const { requireModuleEnabled } = require('../src/services/modulesService');
const requireSuperAdmin = require('../src/middleware/requireSuperAdmin');

const pg = new PGlite({ extensions: { uuid_ossp } });
const query = async (sql, params) => (!params && /;\s*\S/.test(sql.trim()) ? pg.exec(sql) : pg.query(sql, params));
db.query = query; db.pool.connect = async () => ({ query, release() {} });
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ADMIN = id(1); const USER = id(2);

const exec = promisify(execFile);

// Real Go agent against the real server code: builds cmd/fpagent (or uses FP_AGENT_BIN) and runs it as a subprocess.
const agentBinary = () => {
  if (process.env.FP_AGENT_BIN) return process.env.FP_AGENT_BIN;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fpagent-')), 'fpagent');
  try { execFileSync('go', ['build', '-o', out, './cmd/fpagent'], { cwd: path.join(__dirname, '../../agent'), stdio: 'pipe' }); } catch (error) {
    if (!process.env.CI && error.code === 'ENOENT') { console.log('test-monitor-agent-interop: skipped (Go is not installed here; CI runs it)'); process.exit(0); }
    throw error;
  }
  return out;
};

async function run() {
  const bin = agentBinary();
  await pg.exec(read('database/init.sql'));
  await ensureSecuritySchema();
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES
    ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true), ($2,'Ana','ana@example.invalid','H','W','S','user',false,true)`, [ADMIN, USER]);
  await pg.query("INSERT INTO monitor_companies (id, name) VALUES ($1, 'Empresa A')", [id(10)]);
  await pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key = 'monitor'");
  // The real app order: agent router (raw body) first, then the JSON parser, then the admin router behind its guards.
  const app = express();
  const asTestUser = (req, res, next) => { const who = req.get('x-test-user'); if (!who) return res.status(401).json({ error: 'auth' }); req.user = who === 'admin' ? { id: ADMIN, is_super_admin: true, role: 'admin' } : { id: USER, role: 'user', is_super_admin: false }; return next(); };
  app.use('/api/monitor/agent', require('../src/routes/monitorAgentRoutes'));
  app.use('/api', express.json());
  app.use('/api/monitor', require('../src/routes/monitorRoutes').createAdminRouter ? require('../src/routes/monitorRoutes').createAdminRouter({ guards: [asTestUser, requireModuleEnabled('monitor'), requireSuperAdmin] }) : (_q, r) => r.sendStatus(500));
  app.use((err, _req, res, _next) => res.status(err.status || err.statusCode || 500).json({ error: 'erro' })); // like the real error handler
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { user, body, headers = {}, raw } = {}) => {
    const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user } : {}), ...headers }, ...(method === 'GET' || method === 'HEAD' ? {} : raw !== undefined ? { body: raw } : body ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: response.status, body: json, text };
  };

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpstate-'));
  const runAgent = async (args = [], dir = stateDir) => {
    try {
      const { stdout, stderr } = await exec(bin, ['run', '-server', base, '-allow-http-loopback', '-state-dir', dir, '-cycles', '1', ...args], { timeout: 60000 });
      return { code: 0, stdout, stderr };
    } catch (error) { return { code: error.code, stdout: error.stdout || '', stderr: error.stderr || '' }; }
  };
  const status = async (dir = stateDir) => (await exec(bin, ['status', '-state-dir', dir])).stdout;
  const agents = async () => (await call('GET', '/api/monitor/agents?page_size=100', { user: 'admin' })).body.agents;

  // 1. First start with an invite: the real agent enrols and stays pending
  const invite = await call('POST', '/api/monitor/invites', { user: 'admin', body: { label: 'Interop', ttl_minutes: 30 } });
  const first = await runAgent(['-invite', invite.body.token]);
  assert.equal(first.code, 0, first.stderr);
  assert.ok(!first.stderr.includes(invite.body.token), 'the invite never reaches the log');
  let list = await agents();
  assert.equal(list.length, 1); const row = list[0];
  assert.equal(row.state, 'pending'); assert.equal(row.hostname, os.hostname()); assert.equal(row.agent_version, '0.2.0-dev'); assert.equal(row.os, 'linux');
  assert.ok(row.key_fingerprint && (await status()).includes(row.key_fingerprint), 'panel and agent show the same key fingerprint');
  assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, 'config.json'), 'utf8')).invite, undefined, 'the spent invite is not kept');
  const identity = fs.readFileSync(path.join(stateDir, 'identity.json'), 'utf8');
  assert.ok(identity.includes(row.id));

  // 2. Approve in the panel: the next cycle receives and VERIFIES the config signed by the real server, then reports it
  const profiles = (await call('GET', '/api/monitor/profiles', { user: 'admin' })).body.profiles;
  const padrao = profiles.find((p) => p.slug === 'padrao');
  const approved = await call('POST', `/api/monitor/agents/${row.id}/approve`, { user: 'admin', body: { company_id: id(10), unit: 'Matriz', profile_id: padrao.id } });
  assert.equal(approved.status, 200, approved.text);
  assert.equal((await runAgent()).code, 0);
  assert.match(await status(), /Configuração aplicada: revisão 1/);
  assert.equal((await runAgent()).code, 0); // this heartbeat reports the applied revision
  let detail = (await call('GET', `/api/monitor/agents/${row.id}`, { user: 'admin' })).body;
  assert.equal(detail.state, 'approved'); assert.equal(detail.applied_revision, 1); assert.equal(detail.apply_state, 'applied');
  assert.ok(Array.isArray(detail.local_ips) && detail.observed_ip, 'addresses are reported');

  // 3. An override creates revision 2 and the agent applies it
  assert.equal((await call('PUT', `/api/monitor/agents/${row.id}/overrides`, { user: 'admin', body: { overrides: { ping_interval: 5, https_targets: ['https://www.google.com'] } } })).status, 200);
  assert.equal((await runAgent()).code, 0); assert.equal((await runAgent()).code, 0);
  detail = (await call('GET', `/api/monitor/agents/${row.id}`, { user: 'admin' })).body;
  assert.equal(detail.applied_revision, detail.config_revision); assert.equal(detail.config_revision, 2); assert.equal(detail.apply_state, 'applied');

  // 3b. Telemetry, for real: the Go agent collects (CPU, memory, disk), aggregates, queues on disk and uploads signed batches.
  //     A proxy in front of the server breaks ONLY the telemetry endpoint, like a flaky link: the heartbeat keeps working.
  let mode = 'ok'; const reported = [];
  const proxy = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.url.endsWith('/telemetry') && mode === 'down') { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{"error":"unavailable"}'); }
      const upstream = http.request(base + req.url, { method: req.method, headers: req.headers }, (up) => {
        const out = []; up.on('data', (c) => out.push(c));
        up.on('end', () => {
          const text = Buffer.concat(out);
          if (req.url.endsWith('/telemetry')) { try { reported.push(JSON.parse(text.toString())); } catch { /* not json */ } }
          if (req.url.endsWith('/telemetry') && mode === 'lose') return req.socket.destroy(); // the server stored it, the answer never arrives
          res.writeHead(up.statusCode, up.headers); res.end(text);
        });
      });
      upstream.on('error', () => req.socket.destroy()); upstream.end(body);
    });
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const viaProxy = `http://127.0.0.1:${proxy.address().port}`;
  const runVia = (url) => runAgent(['-server', url]);
  const samplesInDb = async () => Number((await pg.query('SELECT COUNT(*)::int AS n FROM monitor_samples WHERE agent_id = $1', [row.id])).rows[0].n);
  const queueFile = path.join(stateDir, 'telemetry-queue.json');
  const queued = () => (fs.existsSync(queueFile) ? JSON.parse(fs.readFileSync(queueFile, 'utf8')) : []);
  const seqOf = async () => (await pg.query('SELECT last_seq FROM monitor_agents WHERE id = $1', [row.id])).rows[0].last_seq;

  // (a) the link to the telemetry endpoint is down: samples wait in the queue on disk, the heartbeat is unaffected
  mode = 'down';
  const seqBefore = Number(await seqOf());
  const dbBefore = await samplesInDb(); // earlier cycles already delivered some (the link was healthy)
  assert.ok(dbBefore > 0, 'telemetry already flows on a healthy link');
  let down = await runVia(viaProxy);
  assert.equal(down.code, 0, down.stderr);
  assert.equal(await samplesInDb(), dbBefore, 'nothing new reached the server');
  const firstQueue = queued();
  const kinds = new Set(firstQueue.map((x) => x.kind));
  assert.ok(kinds.has('cpu') && kinds.has('memory') && kinds.has('disk'), `queued kinds: ${[...kinds]}`);
  assert.match(down.stderr, /telemetry not delivered/);
  assert.equal(Number(await seqOf()), seqBefore + 1, 'the heartbeat still ran, one sequence number per cycle');
  assert.equal((await call('GET', `/api/monitor/agents/${row.id}`, { user: 'admin' })).body.state, 'approved');
  await new Promise((r) => setTimeout(r, 1100)); // a new window gets a new timestamp
  await runVia(viaProxy);
  assert.ok(queued().length > firstQueue.length, 'the queue keeps growing while offline');

  // (b) the server stores the batch but the answer is lost: the agent keeps it and re-sends later
  mode = 'lose';
  await new Promise((r) => setTimeout(r, 1100));
  await runVia(viaProxy);
  assert.ok((await samplesInDb()) > dbBefore, 'the server did store it');
  const afterLost = queued().length;
  assert.ok(afterLost > 0, 'the agent kept what it could not confirm');

  // (c) the link is back: the backlog drains; the batch that was stored twice is recognised, not duplicated
  mode = 'ok'; reported.length = 0;
  await new Promise((r) => setTimeout(r, 1100));
  const healthy = await runVia(viaProxy);
  assert.equal(healthy.code, 0, healthy.stderr);
  assert.equal(queued().length, 0, 'the queue is empty after delivery');
  assert.ok(reported.some((r) => r.duplicate > 0), `the re-sent batch is reported as known: ${JSON.stringify(reported)}`);
  const distinct = Number((await pg.query("SELECT COUNT(DISTINCT (kind, target, collected_at))::int AS n FROM monitor_samples WHERE agent_id = $1", [row.id])).rows[0].n);
  assert.equal(await samplesInDb(), distinct, 'exactly once: no row is stored twice');
  const stored = (await pg.query('SELECT kind, used_pct, company_id FROM monitor_samples WHERE agent_id = $1', [row.id])).rows;
  assert.ok(stored.every((x) => x.company_id === id(10)), 'stamped with the company at the time');
  assert.ok(stored.filter((x) => x.kind === 'memory').every((x) => x.used_pct > 0 && x.used_pct <= 100), 'real memory readings');
  const seriesRes = await call('GET', `/api/monitor/agents/${row.id}/telemetry?range=1h`, { user: 'admin' });
  assert.equal(seriesRes.status, 200, seriesRes.text.slice(0, 200));
  const series = seriesRes.body.series;
  assert.ok(series.memory.length >= 1 && series.disk['/'].length >= 1 && series.cpu.length >= 1, 'the panel read API returns what the agent sent');
  assert.equal((await call('GET', `/api/monitor/companies/${id(10)}/overview`, { user: 'admin' })).body.agents[0].metrics.memory_pct > 0, true);
  await runAgent(['-server', base]); // back to the direct address for the next steps
  proxy.close();

  // 4. A cloned machine: restore an older copy of the state directory -> the sequence goes back -> the server suspends it
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'fpclone-'));
  fs.cpSync(stateDir, snapshot, { recursive: true });
  assert.equal((await runAgent()).code, 0); // the original keeps going; the "clone" lags behind it
  const clone = await runAgent([], snapshot);
  assert.equal(clone.code, 0, clone.stderr);
  detail = (await call('GET', `/api/monitor/agents/${row.id}`, { user: 'admin' })).body;
  assert.equal(detail.state, 'suspended'); assert.equal(detail.duplicate_flag, true);
  assert.ok(clone.stderr.includes('suspended this identity') || (await runAgent([], snapshot)).stderr.includes('suspended this identity'));
  assert.equal((await call('POST', `/api/monitor/agents/${row.id}/resume`, { user: 'admin' })).status, 200);

  // 5. Revoked in the panel: the agent stops for good and remembers it
  assert.equal((await call('POST', `/api/monitor/agents/${row.id}/revoke`, { user: 'admin' })).status, 200);
  const revoked = await runAgent();
  assert.equal(revoked.code, 0, revoked.stderr);
  assert.match(await status(), /revogado/);
  const after = (await call('GET', `/api/monitor/agents/${row.id}`, { user: 'admin' })).body.last_seen_at;
  await runAgent();
  assert.equal((await call('GET', `/api/monitor/agents/${row.id}`, { user: 'admin' })).body.last_seen_at, after, 'a revoked agent stays silent');

  // 6. A server that is not the pinned installation is refused without sending anything
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'fpother-'));
  fs.cpSync(stateDir, other, { recursive: true });
  const stateFile = path.join(other, 'state.json'); const st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); delete st.revoked; fs.writeFileSync(stateFile, JSON.stringify(st));
  const idFile = path.join(other, 'identity.json'); const idj = JSON.parse(fs.readFileSync(idFile, 'utf8')); idj.instance_id = 'someone-else'; fs.writeFileSync(idFile, JSON.stringify(idj));
  const refused = await runAgent([], other);
  assert.notEqual(refused.code, 0); assert.match(refused.stderr, /not the installation/);

  // 7. The case seen on a real computer: approved, then revoked AND removed in the panel, then installed again WITHOUT -purge with a new link.
  //    The identity on disk is unknown to the server now (401). The agent must tell that from a clock problem and enrol again with the SAME
  //    key and the new link, arriving linked to the company of that link, instead of failing forever.
  const reDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpreinstall-'));
  const linkA = await call('POST', '/api/monitor/invites', { user: 'admin', body: { company_id: id(10), unit: 'Primeira', ttl_minutes: 30 } });
  assert.equal((await runAgent(['-invite', linkA.body.token], reDir)).code, 0);
  const firstRow = (await agents()).find((x) => x.unit === 'Primeira');
  assert.ok(firstRow, 'enrolled through the first link');
  assert.equal((await call('POST', `/api/monitor/agents/${firstRow.id}/approve`, { user: 'admin', body: { profile_id: padrao.id } })).status, 200);
  assert.equal((await runAgent([], reDir)).code, 0);
  assert.equal((await call('POST', `/api/monitor/agents/${firstRow.id}/revoke`, { user: 'admin' })).status, 200);
  assert.equal((await call('DELETE', `/api/monitor/agents/${firstRow.id}`, { user: 'admin' })).status, 200);
  assert.equal((await agents()).some((x) => x.id === firstRow.id), false, 'removed from the panel');
  const linkB = await call('POST', '/api/monitor/invites', { user: 'admin', body: { company_id: id(10), unit: 'Reinstalada', ttl_minutes: 30 } });
  const again = await runAgent(['-invite', linkB.body.token], reDir); // what `install -invite` does: save the new link, then the service runs
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stderr, /enrolled again with the same key/);
  assert.ok(!again.stderr.includes(linkB.body.token), 'the link never reaches the log');
  const secondRow = (await agents()).find((x) => x.unit === 'Reinstalada');
  assert.ok(secondRow, 'the computer came back through the new link');
  assert.notEqual(secondRow.id, firstRow.id); assert.equal(secondRow.key_fingerprint, firstRow.key_fingerprint, 'the same key');
  assert.equal(secondRow.state, 'pending'); assert.equal(secondRow.company_id, id(10), 'linked to the company of the new link');
  const bell = (await pg.query("SELECT metadata FROM system_audit_events WHERE action = 'monitor_agent_pending' ORDER BY created_at DESC, id DESC LIMIT 1")).rows[0];
  assert.equal(bell.metadata.agent, secondRow.id); assert.equal(bell.metadata.company, 'Empresa A', 'the bell names the company of the link');
  assert.equal((await runAgent([], reDir)).code, 0, 'the next cycle talks to the server with the new identity');
  assert.ok((await call('GET', `/api/monitor/agents/${secondRow.id}`, { user: 'admin' })).body.last_seen_at, 'the server heard it');
  assert.equal((await pg.query("SELECT uses FROM monitor_enrollment_invites WHERE id = $1", [(await pg.query('SELECT id FROM monitor_enrollment_invites WHERE used_by_agent = $1', [secondRow.id])).rows[0].id])).rows[0].uses, 1, 'the new link was used exactly once');

  server.close();
  console.log('test-monitor-agent-interop: ok');
}
run().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
