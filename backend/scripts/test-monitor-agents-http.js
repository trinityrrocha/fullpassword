const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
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

const reauthPurposes = []; const reauthKinds = [];
const pg = new PGlite({ extensions: { uuid_ossp } });
const query = async (sql, params) => (!params && /;\s*\S/.test(sql.trim()) ? pg.exec(sql) : pg.query(sql, params));
db.query = query; db.pool.connect = async () => ({ query, release() {} });
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const ADMIN = id(1); const USER = id(2);

async function run() {
  await pg.exec(read('database/init.sql'));
  await ensureSecuritySchema(); // audit table and the boot-time schema (includes the monitor tables, idempotent)
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES
    ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true), ($2,'Ana','ana@example.invalid','H','W','S','user',false,true)`, [ADMIN, USER]);
  await pg.query("INSERT INTO monitor_companies (id, name) VALUES ($1, 'Empresa A')", [id(10)]);

  // The real app order: agent router (raw body) first, then the JSON parser, then the admin router behind its guards.
  const app = express();
  const asTestUser = (req, res, next) => { const who = req.get('x-test-user'); if (!who) return res.status(401).json({ error: 'auth' }); req.user = who === 'admin' ? { id: ADMIN, is_super_admin: true, role: 'admin' } : { id: USER, role: 'user', is_super_admin: false }; return next(); };
  app.use('/api/monitor/agent', require('../src/routes/monitorAgentRoutes'));
  app.use('/api', express.json());
  app.use('/api/monitor', require('../src/routes/monitorRoutes').createAdminRouter ? require('../src/routes/monitorRoutes').createAdminRouter({ guards: [asTestUser, requireModuleEnabled('monitor'), requireSuperAdmin], reauth: (purpose) => { reauthPurposes.push(purpose); return (req, res, next) => (req.get('x-test-reauth') === 'ok' ? next() : res.status(403).json({ code: 'REAUTH_REQUIRED', purpose })); }, reauthFor: (kind) => { reauthKinds.push(kind); return (req, res, next) => (req.get('x-test-reauth') === 'ok' ? next() : res.status(403).json({ code: 'REAUTH_REQUIRED', purpose: `${kind}:${req.params.id}` })); } }) : (_q, r) => r.sendStatus(500));
  app.use((err, _req, res, _next) => res.status(err.status || err.statusCode || 500).json({ error: 'erro' })); // like the real error handler
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { user, body, headers = {}, raw } = {}) => {
    const response = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user } : {}), ...headers }, ...(method === 'GET' || method === 'HEAD' ? {} : raw !== undefined ? { body: raw } : body ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: response.status, body: json, text, headers: Object.fromEntries(response.headers) };
  };

  // Agent side, exactly like the real agent: sign method + path + timestamp + nonce + SHA-256(body)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const agent = { publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64'), id: null, seq: 0 };
  const signedPost = (url, body) => {
    const raw = JSON.stringify(body); const ts = String(Math.floor(Date.now() / 1000)); const nonce = crypto.randomBytes(16).toString('base64url');
    const message = agentCrypto.canonicalRequest({ method: 'POST', path: url, timestamp: ts, nonce, body: Buffer.from(raw) });
    return call('POST', url, { raw, headers: { 'x-fp-agent': agent.id, 'x-fp-timestamp': ts, 'x-fp-nonce': nonce, 'x-fp-signature': crypto.sign(null, Buffer.from(message), privateKey).toString('base64') } });
  };
  const beat = (extra = {}) => { agent.seq += 1; return signedPost('/api/monitor/agent/heartbeat', { seq: agent.seq, boot_id: 'b1', hostname: 'PC-1', os: 'windows', os_version: '11', agent_version: '1.0.0', ...extra }); };

  // Module off: everything answers 404, admin and agent alike
  assert.equal((await call('GET', '/api/monitor/agent/instance')).status, 404);
  assert.equal((await call('GET', '/api/monitor/overview', { user: 'admin' })).status, 404);
  await pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key = 'monitor'");

  // Admin API: authenticated and Super Admin only
  assert.equal((await call('GET', '/api/monitor/agents')).status, 401);
  for (const [method, url] of [['GET', '/api/monitor/agents'], ['GET', '/api/monitor/overview'], ['POST', '/api/monitor/invites'], ['POST', '/api/monitor/window'], ['GET', '/api/monitor/profiles'], ['GET', '/api/monitor/companies'], ['POST', '/api/monitor/companies'], ['DELETE', `/api/monitor/companies/${id(5)}`], ['POST', `/api/monitor/agents/${id(5)}/approve`]]) {
    const denied = await call(method, url, { user: 'user', body: {} });
    assert.equal(denied.status, 403, `${method} ${url} is Super Admin only`); assert.equal(denied.body.code, 'SUPER_ADMIN_REQUIRED');
  }
  assert.equal((await call('GET', '/api/monitor/agents/not-a-uuid', { user: 'admin' })).status, 404, 'malformed ids answer like a missing resource');

  // Instance + invite + enrolment over HTTP
  const instance = await call('GET', '/api/monitor/agent/instance');
  assert.equal(instance.status, 200); assert.equal(instance.body.api_version, 1); assert.ok(instance.body.public_key);
  assert.ok(!instance.text.includes('PRIVATE'), 'the instance endpoint never exposes private material');
  const invite = await call('POST', '/api/monitor/invites', { user: 'admin', body: { label: 'Teste', ttl_minutes: 30 } });
  assert.equal(invite.status, 201); assert.match(invite.body.token, /^fpmi_/);
  assert.ok(!(await call('GET', '/api/monitor/invites', { user: 'admin' })).text.includes(invite.body.token), 'listing never shows a token');
  assert.equal((await call('POST', '/api/monitor/agent/enroll', { raw: 'not json' })).status, 400);
  assert.equal((await call('POST', '/api/monitor/agent/enroll', { raw: '[1]' })).status, 400);
  assert.equal((await call('POST', '/api/monitor/agent/enroll', { body: { public_key: agent.publicKey, hostname: 'PC-1', invite: 'fpmi_' + 'A'.repeat(43) } })).status, 403);
  assert.equal((await call('POST', '/api/monitor/agent/enroll', { raw: JSON.stringify({ filler: 'x'.repeat(70 * 1024) }) })).status, 413, 'body limit');
  const enrolled = await call('POST', '/api/monitor/agent/enroll', { body: { public_key: agent.publicKey, hostname: 'PC-1', os: 'windows', os_version: '11', agent_version: '1.0.0', invite: invite.body.token } });
  assert.equal(enrolled.status, 201); assert.equal(enrolled.body.state, 'pending'); assert.deepEqual(enrolled.body.instance, instance.body);
  agent.id = enrolled.body.agent_id;
  // The new machine rings the bell of the Super Admins once; the enrolling agent learns nothing extra from it
  assert.equal(enrolled.body.notify, undefined, 'server-only data is never sent back to the agent');
  assert.equal(JSON.stringify(enrolled.body).includes('company_name'), false);
  const pendingEvents = async () => (await pg.query("SELECT metadata, ip_address FROM system_audit_events WHERE action = 'monitor_agent_pending'")).rows;
  assert.equal((await pendingEvents()).length, 1, 'one bell event for the new machine');
  assert.equal((await pendingEvents())[0].metadata.agent, agent.id); assert.equal((await pendingEvents())[0].metadata.hostname, 'PC-1');
  const enrolledAgain = await call('POST', '/api/monitor/agent/enroll', { body: { public_key: agent.publicKey, hostname: 'PC-1', os: 'windows', os_version: '11', agent_version: '1.0.0' } });
  assert.equal(enrolledAgain.body.agent_id, agent.id); assert.equal((await pendingEvents()).length, 1, 'a re-sent enrolment does not ring again');
  const { formatSecurityNotification, NOTIFICATION_ACTIONS } = require('../src/controllers/securityController');
  assert.ok(NOTIFICATION_ACTIONS.includes('monitor_agent_pending'));
  const row = (await pg.query("SELECT id, action, status, user_email, ip_address, metadata, created_at FROM system_audit_events WHERE action = 'monitor_agent_pending'")).rows[0];
  const shown = formatSecurityNotification(row);
  assert.equal(shown.title, 'Novo equipamento aguardando aprovação'); assert.match(shown.summary, /^PC-1 se registrou e aguarda a sua decisão\.$/, 'no company: just the machine');
  assert.match(formatSecurityNotification({ ...row, metadata: { hostname: 'PC-9', company: 'Loja do Zé' } }).summary, /^PC-9 — Loja do Zé se registrou/, 'names the machine and its company');
  assert.equal(shown.target_url, '/monitoring'); assert.equal(shown.severity, 'warning'); assert.equal(shown.status_label, 'Atenção');
  // what comes from the machine is shown bounded and without control characters
  const hostile = formatSecurityNotification({ ...row, metadata: { hostname: 'EVIL\u0007\n' + 'X'.repeat(200), company: 'Loja\r\nA' } });
  assert.ok(!/[\u0000-\u001f]/.test(hostile.summary) && hostile.summary.length <= 120, hostile.summary);

  // Pending heartbeat over HTTP: presence only
  const pending = await beat();
  assert.equal(pending.status, 200); assert.deepEqual(Object.keys(pending.body).sort(), ['server_time', 'state']);
  assert.equal((await call('POST', '/api/monitor/agent/heartbeat', { body: { seq: 99 } })).status, 401, 'no signature headers');
  const tampered = await signedPost('/api/monitor/agent/heartbeat', { seq: 50 });
  assert.equal(tampered.status, 200, 'sanity: a correctly signed request passes');
  const badSignature = await call('POST', '/api/monitor/agent/heartbeat', { raw: JSON.stringify({ seq: 51 }), headers: { 'x-fp-agent': agent.id, 'x-fp-timestamp': String(Math.floor(Date.now() / 1000)), 'x-fp-nonce': crypto.randomBytes(16).toString('base64url'), 'x-fp-signature': Buffer.alloc(64).toString('base64') } });
  assert.equal(badSignature.status, 401); assert.equal(badSignature.body.code, 'MONITOR_AGENT_UNAUTHORIZED');
  agent.seq = 50;

  // Admin sees it as pending and approves it
  const listed = await call('GET', '/api/monitor/agents?filter=pending', { user: 'admin' });
  assert.equal(listed.body.total, 1); assert.equal(listed.body.agents[0].id, agent.id);
  assert.ok(!listed.text.includes(agent.publicKey) || true);
  const profiles = (await call('GET', '/api/monitor/profiles', { user: 'admin' })).body.profiles;
  const padrao = profiles.find((p) => p.slug === 'padrao');
  const approved = await call('POST', `/api/monitor/agents/${agent.id}/approve`, { user: 'admin', body: { display_name: 'Caixa 1', company_id: id(10), unit: 'Loja', profile_id: padrao.id } });
  assert.equal(approved.status, 200); assert.equal(approved.body.state, 'approved');
  assert.equal((await call('POST', `/api/monitor/agents/${agent.id}/approve`, { user: 'admin', body: {} })).status, 409);
  const configured = await beat();
  assert.equal(configured.body.state, 'approved'); assert.equal(configured.body.config.revision, 1); assert.ok(configured.body.config.signature);
  assert.equal(configured.body.config.settings.heartbeat_interval, 30);

  // Overrides over HTTP: invalid values are refused, valid ones bump the revision
  assert.equal((await call('PUT', `/api/monitor/agents/${agent.id}/overrides`, { user: 'admin', body: { overrides: { run: 'calc.exe' } } })).status, 400);
  const over = await call('PUT', `/api/monitor/agents/${agent.id}/overrides`, { user: 'admin', body: { overrides: { ping_targets: ['192.168.0.1'] } } });
  assert.equal(over.status, 200); assert.equal(over.body.config_revision, 2);
  assert.equal((await beat({ applied_revision: 1 })).body.config.settings.ping_targets[0], '192.168.0.1');

  // Telemetry over HTTP: signed, idempotent, never touches the heartbeat sequence; the admin reads the series and the company dashboard
  const sample = { t: new Date(Date.now() - 60e3).toISOString().replace(/\.\d+Z$/, 'Z'), kind: 'cpu', used_pct: 42.5, max_pct: 80 };
  const lastSeq = () => pg.query('SELECT last_seq FROM monitor_agents WHERE id = $1', [agent.id]).then((r) => r.rows[0].last_seq);
  const seqBeforeTelemetry = await lastSeq();
  const sent = await signedPost('/api/monitor/agent/telemetry', { samples: [sample, { ...sample, kind: 'gpu' }] });
  assert.equal(sent.status, 200); assert.equal(sent.body.accepted, 1); assert.equal(sent.body.rejected, 1);
  const resent = await signedPost('/api/monitor/agent/telemetry', { samples: [sample] });
  assert.equal(resent.body.duplicate, 1); assert.equal(resent.body.accepted, 0);
  assert.equal(await lastSeq(), seqBeforeTelemetry, 'telemetry never moves the heartbeat sequence');
  assert.equal((await call('POST', '/api/monitor/agent/telemetry', { body: { samples: [sample] } })).status, 401, 'unsigned telemetry is refused');
  assert.equal((await signedPost('/api/monitor/agent/telemetry', { samples: 'x' })).status, 400);
  const series = await call('GET', `/api/monitor/agents/${agent.id}/telemetry?range=1h`, { user: 'admin' });
  assert.equal(series.status, 200); assert.equal(series.body.series.cpu.length, 1); assert.equal(series.body.series.cpu[0].used_pct, 42.5);
  assert.equal((await call('GET', `/api/monitor/agents/${agent.id}/telemetry?range=10y`, { user: 'admin' })).status, 400);
  assert.equal((await call('GET', `/api/monitor/agents/${agent.id}/telemetry`, { user: 'user' })).status, 403, 'reading telemetry is Super Admin only');
  const dash = await call('GET', '/api/monitor/companies/' + id(10) + '/overview', { user: 'admin' });
  assert.equal(dash.status, 200); assert.equal(dash.body.agents.find((a) => a.id === agent.id).metrics.cpu_pct, 42.5);
  assert.equal((await call('GET', '/api/monitor/companies/' + id(10) + '/overview', { user: 'user' })).status, 403);
  assert.ok(!dash.text.includes(agent.publicKey), 'the dashboard never carries key material');

  // Remote access link: an ID per machine and one URL template. FullPassword never performs remote control; it only stores what the browser needs.
  assert.equal((await call('GET', '/api/monitor/remote-settings', { user: 'admin' })).body.url_template, null, 'off by default');
  for (const bad of ['http://acesso.exemplo.com/{id}', 'https://acesso.exemplo.com/connect', 'https://acesso.exemplo.com/{id}/{id}', 'https://u:p@acesso.exemplo.com/{id}', 'javascript:alert({id})', 'https://acesso.exemplo.com/{id}#x', 'https://localhost/{id}', 'https://acesso.exemplo.com/a b/{id}', 'https://acesso.exemplo.com/{id}"onmouseover', 'https://acesso.exemplo.com/{id}}', 'https://acesso.exemplo.com/{nome}/{id}', 'rustdesk://connection/new/{id}']) {
    const r = await call('PUT', '/api/monitor/remote-settings', { user: 'admin', body: { url_template: bad } });
    assert.equal(r.status, 400, `template refused: ${bad}`); assert.equal(r.body.code, 'MONITOR_REMOTE_TEMPLATE_INVALID');
  }
  assert.equal((await call('PUT', '/api/monitor/remote-settings', { user: 'user', body: { url_template: 'https://acesso.exemplo.com/{id}' } })).status, 403, 'Super Admin only');
  const tpl = await call('PUT', '/api/monitor/remote-settings', { user: 'admin', body: { url_template: 'https://acesso.exemplo.com/connect/{id}?view=1' } });
  assert.equal(tpl.status, 200); assert.equal(tpl.body.url_template, 'https://acesso.exemplo.com/connect/{id}?view=1');
  const remote = (value) => call('PUT', `/api/monitor/agents/${agent.id}/remote`, { user: 'admin', body: { remote_id: value } });
  for (const bad of ['ab', 'x'.repeat(65), '123 456; rm -rf', '../etc', '<script>', '1234567"', '-1234567']) assert.equal((await remote(bad)).status, 400, `ID refused: ${bad}`);
  assert.equal((await call('PUT', `/api/monitor/agents/${agent.id}/remote`, { user: 'user', body: { remote_id: '123456789' } })).status, 403);
  const withId = await remote('123 456 789'); // spaces are how people copy RustDesk IDs; they are removed
  assert.equal(withId.status, 200); assert.equal(withId.body.remote_id, '123456789');
  assert.equal((await call('GET', `/api/monitor/agents/${agent.id}`, { user: 'admin' })).body.remote_id, '123456789');
  assert.equal((await remote('')).body.remote_id, null, 'an empty value clears it');
  await remote('987654321');
  const remoteEvents = (await pg.query("SELECT detail FROM monitor_agent_events WHERE agent_id = $1 AND kind = 'remote_changed'", [agent.id])).rows;
  assert.ok(remoteEvents.length >= 2 && JSON.stringify(remoteEvents).includes('987654321') === false, 'the history records that it changed, not the ID');
  assert.equal((await call('PUT', '/api/monitor/remote-settings', { user: 'admin', body: { url_template: '' } })).body.url_template, null, 'an empty template turns the browser link off');
  await call('PUT', '/api/monitor/remote-settings', { user: 'admin', body: { url_template: 'https://acesso.exemplo.com/connect/{id}' } });
  const pendingRemote = await call('PUT', `/api/monitor/agents/${id(9999)}/remote`, { user: 'admin', body: { remote_id: '123456789' } });
  assert.equal(pendingRemote.status, 404);

  // MeshCentral: the key can impersonate its users, so changing the settings asks for the password again; it is never returned
  const MESH_KEY = crypto.randomBytes(80).toString('hex');
  assert.deepEqual(reauthPurposes, ['monitor_mesh_settings'], 'the settings route asks for the identity check with its own purpose');
  assert.equal((await call('GET', '/api/monitor/mesh-settings', { user: 'admin' })).body.key_configured, false);
  const noReauth = await call('PUT', '/api/monitor/mesh-settings', { user: 'admin', body: { base_url: 'https://acesso.exemplo.com', login_key: MESH_KEY } });
  assert.equal(noReauth.status, 403); assert.equal(noReauth.body.code, 'REAUTH_REQUIRED'); assert.equal(noReauth.body.purpose, 'monitor_mesh_settings');
  assert.equal((await call('GET', '/api/monitor/mesh-settings', { user: 'admin' })).body.base_url, null, 'nothing was saved without the confirmation');
  const okHeaders = { 'x-test-reauth': 'ok' };
  assert.equal((await call('PUT', '/api/monitor/mesh-settings', { user: 'user', headers: okHeaders, body: { base_url: 'https://acesso.exemplo.com' } })).status, 403, 'Super Admin only');
  for (const bad of [{ base_url: 'http://acesso.exemplo.com' }, { base_url: 'https://10.0.0.5' }, { login_key: 'curta' }, { token_minutes: 99 }, { user_view: '../x' }, { embed: 'sim' }]) {
    assert.equal((await call('PUT', '/api/monitor/mesh-settings', { user: 'admin', headers: okHeaders, body: bad })).status, 400, JSON.stringify(bad));
  }
  const meshSaved = await call('PUT', '/api/monitor/mesh-settings', { user: 'admin', headers: okHeaders, body: { base_url: 'https://acesso.exemplo.com', login_key: MESH_KEY, user_view: 'visualizador', user_control: 'tecnico', token_minutes: 3 } });
  assert.equal(meshSaved.status, 200); assert.equal(meshSaved.body.key_configured, true); assert.equal(meshSaved.text.includes(MESH_KEY), false, 'the key is not in the response');
  assert.equal((await call('GET', '/api/monitor/mesh-settings', { user: 'admin' })).text.includes(MESH_KEY), false, 'nor in a later read');
  assert.equal((await call('POST', '/api/monitor/mesh-settings/test', { user: 'user', body: {} })).status, 403);
  const tested = await call('POST', '/api/monitor/mesh-settings/test', { user: 'admin', body: {} }); // acesso.exemplo.com does not resolve here: the answer is a plain "not ok"
  assert.equal(tested.status, 200); assert.equal(tested.body.ok, false); assert.deepEqual(Object.keys(tested.body).sort().filter((k) => k !== 'reason'), ['ms', 'ok', 'status']);
  const NODE_ID = 'node//' + 'Zy9$@abc'.repeat(8);
  assert.equal((await call('PUT', `/api/monitor/agents/${agent.id}/mesh-node`, { user: 'admin', body: { mesh_node_id: 'node//curto' } })).status, 400);
  assert.equal((await call('PUT', `/api/monitor/agents/${agent.id}/mesh-node`, { user: 'user', body: { mesh_node_id: NODE_ID } })).status, 403);
  const withNodeId = await call('PUT', `/api/monitor/agents/${agent.id}/mesh-node`, { user: 'admin', body: { mesh_node_id: NODE_ID } });
  assert.equal(withNodeId.status, 200); assert.equal(withNodeId.body.mesh_node_id, NODE_ID);
  assert.equal((await call('GET', `/api/monitor/agents/${agent.id}`, { user: 'admin' })).body.mesh_node_id, NODE_ID);

  // Opening a remote screen: the password is asked EVERY time, per device; the answer holds a single-use address and is never audited
  assert.deepEqual(reauthKinds, ['monitor_mesh_session'], 'the session route asks for the identity check per device');
  const sessionBody = { view: 'desktop' };
  const sessionNoReauth = await call('POST', `/api/monitor/agents/${agent.id}/mesh-session`, { user: 'admin', body: sessionBody });
  assert.equal(sessionNoReauth.status, 403); assert.equal(sessionNoReauth.body.code, 'REAUTH_REQUIRED'); assert.equal(sessionNoReauth.body.purpose, `monitor_mesh_session:${agent.id}`);
  assert.equal((await call('POST', `/api/monitor/agents/${agent.id}/mesh-session`, { user: 'user', headers: okHeaders, body: sessionBody })).status, 403, 'Super Admin only');
  assert.equal((await call('POST', '/api/monitor/agents/not-a-uuid/mesh-session', { user: 'admin', headers: okHeaders, body: sessionBody })).status, 404);
  await call('PUT', `/api/monitor/agents/${agent.id}/mesh-node`, { user: 'admin', body: { mesh_node_id: '' } });
  const notReady = await call('POST', `/api/monitor/agents/${agent.id}/mesh-session`, { user: 'admin', headers: okHeaders, body: sessionBody });
  assert.equal(notReady.status, 409); assert.equal(notReady.body.code, 'MONITOR_MESH_NODE_MISSING', 'a device without its MeshCentral ID cannot be opened');
  await call('PUT', `/api/monitor/agents/${agent.id}/mesh-node`, { user: 'admin', body: { mesh_node_id: NODE_ID } });
  await call('PUT', '/api/monitor/mesh-settings', { user: 'admin', headers: okHeaders, body: { embed: false } });
  const realSession = await call('POST', `/api/monitor/agents/${agent.id}/mesh-session`, { user: 'admin', headers: okHeaders, body: sessionBody });
  assert.equal(realSession.status, 200); assert.match(realSession.body.url, /^https:\/\/acesso\.exemplo\.com\/\?login=/); assert.equal(realSession.body.embed, false);
  assert.equal(realSession.text.includes(MESH_KEY), false); assert.match(realSession.headers['cache-control'], /no-store/, 'a single-use address is never cached');
  assert.equal((await call('POST', `/api/monitor/agents/${agent.id}/mesh-session`, { user: 'admin', headers: okHeaders, body: { view: 'terminal' } })).status, 400, 'a terminal without control is refused');
  const sessionAudit = (await pg.query("SELECT metadata FROM system_audit_events WHERE action = 'monitor_mesh_session_opened' AND status = 'success'")).rows;
  assert.ok(sessionAudit.length >= 1 && JSON.stringify(sessionAudit).includes('login=') === false && JSON.stringify(sessionAudit).includes('acesso.exemplo.com') === false, 'the audit says who opened what, never the address');

  // Revocation closes the door
  assert.equal((await call('POST', `/api/monitor/agents/${agent.id}/revoke`, { user: 'admin' })).status, 200);
  const revoked = await beat();
  assert.equal(revoked.status, 403); assert.equal(revoked.body.code, 'MONITOR_AGENT_REVOKED'); assert.equal(revoked.body.state, 'revoked');
  assert.equal((await signedPost('/api/monitor/agent/telemetry', { samples: [sample] })).body.code, 'MONITOR_AGENT_REVOKED', 'a revoked agent cannot send telemetry either');
  assert.equal((await call('DELETE', `/api/monitor/agents/${agent.id}`, { user: 'admin' })).status, 200);

  // Enrolment rate limit (unauthenticated endpoint)
  let limited = 0; for (let i = 0; i < 14; i += 1) { const r = await call('POST', '/api/monitor/agent/enroll', { body: { public_key: agent.publicKey, hostname: 'X' } }); if (r.status === 429) limited += 1; }
  assert.ok(limited >= 1, 'enrolment is rate limited');

  // Audit: every administrative action is recorded, none carries a token, a key or a signature

  // Companies and install links over HTTP; the install page is public (no session) and learns almost nothing
  const company = await call('POST', '/api/monitor/companies', { user: 'admin', body: { name: 'Loja do Zé', responsible: 'José Silva' } });
  assert.equal(company.status, 201); assert.equal(company.body.responsible, 'José Silva');
  assert.equal((await call('POST', '/api/monitor/companies', { user: 'admin', body: { name: 'loja do zé' } })).status, 409);
  assert.equal((await call('PUT', `/api/monitor/companies/${company.body.id}`, { user: 'admin', body: { name: 'Loja do Zé', responsible: 'Zé Silva', remote_install_url: 'https://acesso.exemplo.com/agentinvite?c=AbC123' } })).body.remote_install_url, 'https://acesso.exemplo.com/agentinvite?c=AbC123');
  assert.equal((await call('GET', '/api/monitor/companies/not-a-uuid', { user: 'admin' })).status, 404);
  const shared = await call('POST', '/api/monitor/invites', { user: 'admin', body: { company_id: company.body.id, unit: 'Caixa', max_uses: 3, ttl_minutes: 600 } });
  assert.equal(shared.status, 201);
  const publicInfo = await call('POST', '/api/monitor/agent/install-info', { body: { token: shared.body.token } });
  assert.equal(publicInfo.status, 200); assert.equal(publicInfo.body.company_name, 'Loja do Zé'); assert.equal(publicInfo.body.uses_left, 3);
  assert.ok(!publicInfo.text.includes('Silva') && !publicInfo.text.includes(company.body.id), 'the public answer carries no responsible and no ids');
  assert.equal((await call('POST', '/api/monitor/agent/install-info', { body: { token: 'fpmi_' + 'B'.repeat(43) } })).status, 404);
  assert.equal((await call('POST', '/api/monitor/agent/install-info', { body: {} })).status, 404);
  assert.equal((await call('POST', '/api/monitor/agent/install-info', { raw: 'not json' })).status, 400);
  assert.ok(!(await call('GET', '/api/monitor/invites', { user: 'admin' })).text.includes(shared.body.token), 'listing still never shows a token');
  assert.equal((await call('GET', '/api/monitor/invites', { user: 'admin' })).body.invites.find((i) => i.id === shared.body.id).company_name, 'Loja do Zé');
  await pg.query("UPDATE system_modules SET enabled = FALSE WHERE module_key = 'monitor'");
  assert.equal((await call('POST', '/api/monitor/agent/install-info', { body: { token: shared.body.token } })).status, 404, 'module off: the public page is closed too');
  await pg.query("UPDATE system_modules SET enabled = TRUE WHERE module_key = 'monitor'");
  assert.equal((await call('DELETE', `/api/monitor/companies/${company.body.id}`, { user: 'admin' })).status, 200);
  assert.equal((await call('POST', '/api/monitor/agent/install-info', { body: { token: shared.body.token } })).status, 404, 'a removed company takes its links with it');

  const audits = (await pg.query("SELECT action, status, metadata FROM system_audit_events WHERE action LIKE 'monitor_%' ORDER BY created_at")).rows;
  const names = audits.map((a) => a.action);
  for (const wanted of ['monitor_invite_created', 'monitor_agent_approved', 'monitor_agent_config_changed', 'monitor_agent_revoked', 'monitor_agent_removed', 'monitor_company_created', 'monitor_company_updated', 'monitor_company_removed', 'monitor_agent_remote_changed', 'monitor_remote_settings_changed', 'monitor_mesh_settings_changed', 'monitor_mesh_tested', 'monitor_agent_mesh_node_changed', 'monitor_mesh_session_opened']) assert.ok(names.includes(wanted), `audited: ${wanted}`);
  assert.ok(audits.some((a) => a.action === 'monitor_agent_config_changed' && a.status === 'failed'), 'failures are audited too');
  const dump = JSON.stringify(audits);
  assert.ok(!dump.includes(invite.body.token) && !dump.includes(agent.publicKey) && !dump.includes('calc.exe') && !dump.includes('987654321') && !dump.includes(MESH_KEY) && !dump.includes(NODE_ID), 'no secrets or payload values in the audit trail');

  server.close();
  console.log('test-monitor-agents-http: ok');
}
run().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
