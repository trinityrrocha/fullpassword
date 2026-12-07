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



const mesh = require('../src/services/monitorMesh');

const KEY = crypto.randomBytes(80).toString('hex');
const NODE = 'node//' + 'AbC1$@xyz9'.repeat(7).slice(0, 64);

async function run() {
  // --- Validators
  assert.equal(mesh.baseUrl('https://acesso.exemplo.com'), 'https://acesso.exemplo.com');
  assert.equal(mesh.baseUrl('https://acesso.exemplo.com/'), 'https://acesso.exemplo.com');
  assert.equal(mesh.baseUrl('HTTPS://Acesso.Exemplo.com:8443'), 'https://acesso.exemplo.com:8443');
  assert.equal(mesh.baseUrl(''), null);
  for (const bad of ['http://acesso.exemplo.com', 'https://acesso.exemplo.com/caminho', 'https://acesso.exemplo.com/?a=1', 'https://acesso.exemplo.com/#x', 'https://u:p@acesso.exemplo.com', 'https://10.0.0.5', 'https://[::1]', 'https://localhost', 'javascript:alert(1)', 'https://a b.exemplo.com', 'https://acesso.exemplo.com"x', 'x'.repeat(300)]) {
    assert.throws(() => mesh.baseUrl(bad), (e) => e.code === 'MONITOR_MESH_URL_INVALID', bad);
  }
  assert.equal(mesh.loginKey(KEY.toUpperCase()), KEY);
  for (const bad of ['', 'abc', KEY.slice(1), KEY + 'a', 'g'.repeat(160)]) assert.throws(() => mesh.loginKey(bad), (e) => e.code === 'MONITOR_MESH_KEY_INVALID');
  assert.equal(mesh.meshUser('Tecnico.Um@exemplo.com', 'Usuário'), 'Tecnico.Um@exemplo.com');
  for (const bad of ['a b', '../x', 'user//x', '-x', 'x'.repeat(65), '<b>']) assert.throws(() => mesh.meshUser(bad, 'Usuário'), (e) => e.code === 'MONITOR_MESH_USER_INVALID', bad);
  assert.equal(mesh.meshDomain(''), ''); assert.equal(mesh.meshDomain('Cliente1'), 'cliente1');
  for (const bad of ['a/b', 'a b', 'x'.repeat(33)]) assert.throws(() => mesh.meshDomain(bad), (e) => e.code === 'MONITOR_MESH_DOMAIN_INVALID');
  assert.equal(mesh.tokenMinutes(undefined), 5); assert.equal(mesh.tokenMinutes(30), 30);
  for (const bad of [0, 31, 1.5, '5']) assert.throws(() => mesh.tokenMinutes(bad), (e) => e.code === 'MONITOR_MESH_TTL_INVALID');
  assert.equal(mesh.nodeId(NODE), NODE); assert.equal(mesh.nodeId(''), null);
  const INVITE = 'https://acesso.exemplo.com/agentinvite?c=AbC123&m=Loja';
  assert.equal(mesh.installUrl(INVITE), INVITE); assert.equal(mesh.installUrl(''), null); assert.equal(mesh.installUrl(null), null);
  for (const bad of ['http://acesso.exemplo.com/x', 'https://10.0.0.5/x', 'https://u:p@acesso.exemplo.com/x', 'https://acesso.exemplo.com/x#frag', 'javascript:alert(1)', 'https://localhost/x', 'https://acesso.exemplo.com/x y', 'https://acesso.exemplo.com/"x', 'https://acesso.exemplo.com/' + 'a'.repeat(300)]) assert.throws(() => mesh.installUrl(bad), (e) => e.code === 'MONITOR_MESH_INSTALL_URL_INVALID', String(bad).slice(0, 40));
  for (const bad of ['node//short', 'mesh//' + 'A'.repeat(64), 'node//' + 'A'.repeat(65), 'node/' + 'A'.repeat(64), 'node//' + 'A'.repeat(63) + '/', 'node//' + 'A'.repeat(63) + ' ', 123]) assert.throws(() => mesh.nodeId(bad), (e) => e.code === 'MONITOR_MESH_NODE_INVALID', String(bad));
  assert.equal(mesh.userId('', 'LabAdmin'), 'user//labadmin'); assert.equal(mesh.userId('cli1', 'Ana'), 'user/cli1/ana');

  // --- Login token: the exact format MeshCentral 1.3.2 reads (verified against a real server in the lab)
  const now = Date.UTC(2026, 11, 7, 12, 0, 0);
  const token = mesh.loginToken({ keyHex: KEY, user: mesh.userId('', 'tecnico'), minutes: 5, now });
  assert.ok(/^[A-Za-z0-9@$=]+$/.test(token), 'MeshCentral alphabet: + and / become @ and $');
  const decoded = mesh.decodeLoginToken({ keyHex: KEY, token, now: now + 60e3 });
  assert.deepEqual({ a: decoded.a, u: decoded.u, expire: decoded.expire, time: decoded.time }, { a: 3, u: 'user//tecnico', expire: 5, time: now / 1000 });
  assert.match(decoded.once, /^[0-9a-f]{16}$/, 'single use');
  assert.notEqual(mesh.loginToken({ keyHex: KEY, user: 'user//x', now }), mesh.loginToken({ keyHex: KEY, user: 'user//x', now }), 'every token is different (random IV and once)');
  assert.equal(mesh.decodeLoginToken({ keyHex: KEY, token, now: now + 6 * 60e3 }), null, 'expired after the minutes in the token');
  assert.throws(() => mesh.decodeLoginToken({ keyHex: crypto.randomBytes(80).toString('hex'), token, now }), 'another key cannot read it');
  const flipped = token.slice(0, -3) + (token.slice(-3) === 'AAA' ? 'BBB' : 'AAA');
  assert.throws(() => mesh.decodeLoginToken({ keyHex: KEY, token: flipped, now }), 'a changed token is refused (authenticated encryption)');
  assert.equal(mesh.decodeLoginToken({ keyHex: KEY, token, now: now - 60e3 }), null, 'a token from the future is refused');
  assert.throws(() => mesh.loginToken({ keyHex: 'abcd', user: 'u' }), (e) => e.code === 'MONITOR_MESH_KEY_INVALID');

  // --- Session URL
  const url = new URL(mesh.sessionUrl({ base: 'https://acesso.exemplo.com', token, node: NODE, view: 'desktop' }));
  assert.equal(url.origin, 'https://acesso.exemplo.com'); assert.equal(url.searchParams.get('login'), token);
  assert.equal(url.searchParams.get('viewmode'), '11'); assert.equal(url.searchParams.get('gotonode'), NODE); assert.equal(url.searchParams.get('hide'), '15');
  assert.equal(new URL(mesh.sessionUrl({ base: 'https://a.exemplo.com', token, node: NODE, view: 'terminal' })).searchParams.get('viewmode'), '12');
  assert.equal(new URL(mesh.sessionUrl({ base: 'https://a.exemplo.com', token, node: NODE, view: 'files' })).searchParams.get('viewmode'), '13');
  assert.throws(() => mesh.sessionUrl({ base: 'https://a.exemplo.com', token, node: NODE, view: 'shell' }), (e) => e.code === 'MONITOR_MESH_VIEW_INVALID');

  // --- Connection test: only a 200 "ok" counts; redirects, errors and slow answers do not; dangerous addresses are refused
  for (const addr of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '224.0.0.1', '::1', '::', 'fe80::1', '::ffff:127.0.0.1']) assert.equal(mesh.forbiddenAddress(addr), true, addr);
  for (const addr of ['10.0.0.5', '192.168.1.10', '172.16.4.4', '203.0.113.7', '2001:db8::1']) assert.equal(mesh.forbiddenAddress(addr), false, addr);
  const fake = (status, body, { slow = false, fail = false } = {}) => (target, options, onResponse) => {
    const handlers = {}; const req = { on: (k, f) => { handlers[k] = f; return req; }, destroy: () => {}, end: () => {
      if (fail) return setImmediate(() => handlers.error(new Error('boom')));
      if (slow) return setImmediate(() => handlers.timeout());
      const res = { statusCode: status, handlers: {}, on(k, f) { this.handlers[k] = f; return this; }, destroy() {} };
      onResponse(res); setImmediate(() => { res.handlers.data?.(Buffer.from(body)); res.handlers.end?.(); });
    } };
    req.options = options; req.target = target; fake.last = req; return req;
  };
  let seen; const watch = (impl) => (...args) => { const r = impl(...args); seen = { target: args[0], options: args[1] }; return r; };
  assert.deepEqual(Object.keys(await mesh.testConnection('https://acesso.exemplo.com', { request: watch(fake(200, 'ok')) })).sort(), ['ms', 'ok', 'status']);
  assert.equal(seen.target, 'https://acesso.exemplo.com/health.ashx'); assert.equal(typeof seen.options.lookup, 'function', 'the address check runs on every lookup');
  assert.equal(seen.options.timeout <= 5000, true);
  assert.equal((await mesh.testConnection('https://a.exemplo.com', { request: fake(200, 'ok') })).ok, true);
  assert.equal((await mesh.testConnection('https://a.exemplo.com', { request: fake(200, '<html>login</html>') })).ok, false, 'a login page is not MeshCentral answering');
  assert.equal((await mesh.testConnection('https://a.exemplo.com', { request: fake(302, 'ok') })).ok, false, 'redirects are not followed');
  assert.equal((await mesh.testConnection('https://a.exemplo.com', { request: fake(404, 'ok') })).ok, false);
  assert.equal((await mesh.testConnection('https://a.exemplo.com', { request: fake(0, '', { fail: true }) })).ok, false);
  assert.equal((await mesh.testConnection('https://a.exemplo.com', { request: fake(0, '', { slow: true }) })).reason, 'timeout');
  assert.equal(JSON.stringify(await mesh.testConnection('https://a.exemplo.com', { request: fake(200, 'ok') })).includes('ok"}'), false, 'the response body is never returned');

  // --- Service: partial updates, the key is encrypted and never returned
  const pg = new PGlite({ extensions: { uuid_ossp } });
  await pg.exec(read('database/init.sql'));
  for (let i = 0; i < 2; i += 1) await pg.exec(read('database/migrations/53_monitor_meshcentral.sql')); // idempotent on top of init.sql
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true)`, [ADMIN]);
  await pg.query("INSERT INTO monitor_companies (id, name) VALUES ($1, 'Empresa A')", [COMPANY_A]);
  const clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  const service = createService({ queryable: pg, now: () => clock });
  const initial = await service.getMeshSettings();
  assert.deepEqual(initial, { base_url: null, domain: '', user_view: null, user_control: null, token_minutes: 5, embed: false, key_configured: false, key_fingerprint: null });
  await assert.rejects(service.testMesh(), code('MONITOR_MESH_NOT_CONFIGURED', 409));
  const saved = await service.setMeshSettings({ base_url: 'https://acesso.exemplo.com/', login_key: KEY, domain: '', user_view: 'visualizador', user_control: 'tecnico', token_minutes: 10 });
  assert.deepEqual({ ...saved, key_fingerprint: undefined }, { base_url: 'https://acesso.exemplo.com', domain: '', user_view: 'visualizador', user_control: 'tecnico', token_minutes: 10, embed: false, key_configured: true, key_fingerprint: undefined });
  assert.match(saved.key_fingerprint, /^[0-9a-f]{8}$/); assert.equal(saved.key_fingerprint, mesh.keyFingerprint(KEY));
  assert.equal(JSON.stringify(saved).includes(KEY), false, 'the key is never returned');
  const stored = (await pg.query('SELECT mesh_login_key_enc FROM monitor_settings WHERE id = 1')).rows[0].mesh_login_key_enc;
  assert.ok(stored && !stored.includes(KEY) && !stored.includes(KEY.slice(0, 40)), 'encrypted at rest');
  // a partial update keeps what it does not mention (including the key)
  const partial = await service.setMeshSettings({ embed: true });
  assert.equal(partial.embed, true); assert.equal(partial.key_configured, true); assert.equal(partial.base_url, 'https://acesso.exemplo.com'); assert.equal(partial.token_minutes, 10);
  assert.equal((await service.setMeshSettings({ login_key: '' })).key_configured, true, 'an empty key field does not erase the key');
  await assert.rejects(service.setMeshSettings({ embed: 'yes' }), code('MONITOR_FIELD_INVALID'));
  await assert.rejects(service.setMeshSettings({ base_url: 'http://acesso.exemplo.com' }), code('MONITOR_MESH_URL_INVALID'));
  await assert.rejects(service.setMeshSettings({ login_key: 'curta' }), code('MONITOR_MESH_KEY_INVALID'));
  assert.equal((await service.getMeshSettings()).base_url, 'https://acesso.exemplo.com', 'a refused update changes nothing');
  assert.equal((await service.setMeshSettings({ clear_key: true })).key_configured, false);
  assert.equal((await service.setMeshSettings({ base_url: '' })).base_url, null);

  // --- Device ID in MeshCentral
  await pg.query('INSERT INTO monitor_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  await service.openWindow({ minutes: 60, max: 10 });
  const agent = makeAgent();
  agent.id = (await service.enroll({ public_key: agent.publicKey, hostname: 'PC-M', os: 'windows', os_version: '11', agent_version: '1.0.0' }, { observedIp: '203.0.113.7' })).agent_id;
  await assert.rejects(service.setMeshNode(agent.id, { mesh_node_id: NODE }, ADMIN), code('MONITOR_AGENT_STATE', 409));
  await service.approve(agent.id, { company_id: COMPANY_A, profile_id: null }, ADMIN);
  const withNode = await service.setMeshNode(agent.id, { mesh_node_id: NODE }, ADMIN);
  assert.equal(withNode.mesh_node_id, NODE);
  await assert.rejects(service.setMeshNode(agent.id, { mesh_node_id: 'node//curto' }, ADMIN), code('MONITOR_MESH_NODE_INVALID'));

  // The agent invitation link of a company: https only, kept when left out, removed when emptied
  const LINK = 'https://acesso.exemplo.com/agentinvite?c=AbC123';
  const firm = await service.createCompany({ name: 'Padaria do Link' });
  assert.equal(firm.remote_install_url, null);
  await assert.rejects(service.updateCompany(firm.id, { name: 'Padaria do Link', remote_install_url: 'http://acesso.exemplo.com/x' }), code('MONITOR_MESH_INSTALL_URL_INVALID', 400));
  assert.equal((await service.updateCompany(firm.id, { name: 'Padaria do Link', remote_install_url: LINK })).remote_install_url, LINK);
  assert.equal((await service.updateCompany(firm.id, { name: 'Padaria do Link' })).remote_install_url, LINK, 'leaving it out keeps the saved link');
  assert.equal((await service.updateCompany(firm.id, { name: 'Padaria do Link', remote_install_url: '' })).remote_install_url, null, 'an empty value removes it');
  assert.equal((await service.createCompany({ name: 'Loja com Link', remote_install_url: LINK })).remote_install_url, LINK);
  assert.equal((await service.setMeshNode(agent.id, { mesh_node_id: '' }, ADMIN)).mesh_node_id, null, 'empty clears it');
  await service.setMeshNode(agent.id, { mesh_node_id: NODE }, ADMIN);
  const history = (await pg.query("SELECT detail FROM monitor_agent_events WHERE agent_id = $1 AND kind = 'mesh_node_changed'", [agent.id])).rows;
  assert.ok(history.length >= 3 && JSON.stringify(history).includes(NODE) === false, 'the history records that it changed, not the ID');

  // --- Opening a session: the right user, a single-use token, restrictions enforced on the SERVER
  const settingsNow = { base_url: 'https://acesso.exemplo.com', login_key: KEY, domain: 'cliente1', user_view: 'Visualizador', user_control: 'Tecnico', token_minutes: 7, embed: true };
  const readOnlyAgent = makeAgent();
  readOnlyAgent.id = (await service.enroll({ public_key: readOnlyAgent.publicKey, hostname: 'PC-S', os: 'windows', os_version: '11', agent_version: '1.0.0' }, { observedIp: '203.0.113.7' })).agent_id;
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'desktop' }, ADMIN), code('MONITOR_AGENT_STATE', 409), 'pending machines never');
  await service.approve(readOnlyAgent.id, { company_id: COMPANY_A, profile_id: null }, ADMIN);
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'desktop' }, ADMIN), code('MONITOR_MESH_NOT_CONFIGURED', 409));
  await service.setMeshSettings(settingsNow);
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'desktop' }, ADMIN), code('MONITOR_MESH_NODE_MISSING', 409));
  await service.setMeshNode(readOnlyAgent.id, { mesh_node_id: NODE }, ADMIN);
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'shell' }, ADMIN), code('MONITOR_MESH_VIEW_INVALID'));
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'terminal' }, ADMIN), code('MONITOR_MESH_VIEW_INVALID'), 'a terminal needs control');
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'files', control: false }, ADMIN), code('MONITOR_MESH_VIEW_INVALID'), 'files need control');
  const looking = await service.createMeshSession(readOnlyAgent.id, { view: 'desktop' }, ADMIN);
  const lookUrl = new URL(looking.url);
  assert.equal(lookUrl.origin, 'https://acesso.exemplo.com'); assert.equal(lookUrl.searchParams.get('viewmode'), '11'); assert.equal(lookUrl.searchParams.get('gotonode'), NODE);
  const lookToken = mesh.decodeLoginToken({ keyHex: KEY, token: lookUrl.searchParams.get('login'), now: clock + 1000 });
  assert.equal(lookToken.u, 'user/cliente1/visualizador', 'the view-only user, in the configured domain, in lowercase'); assert.equal(lookToken.expire, 7);
  assert.deepEqual({ embed: looking.embed, view: looking.view, control: looking.control, expires_in: looking.expires_in, logout_url: looking.logout_url }, { embed: true, view: 'desktop', control: false, expires_in: 420, logout_url: 'https://acesso.exemplo.com/logout' });
  const controlling = await service.createMeshSession(readOnlyAgent.id, { view: 'terminal', control: true }, ADMIN);
  assert.equal(new URL(controlling.url).searchParams.get('viewmode'), '12');
  assert.equal(mesh.decodeLoginToken({ keyHex: KEY, token: new URL(controlling.url).searchParams.get('login'), now: clock + 1000 }).u, 'user/cliente1/tecnico', 'terminal uses the control user');
  assert.notEqual(new URL(controlling.url).searchParams.get('login'), new URL((await service.createMeshSession(readOnlyAgent.id, { view: 'terminal', control: true }, ADMIN)).url).searchParams.get('login'), 'a new token every time');
  assert.equal(JSON.stringify(looking).includes(KEY), false, 'the key never leaves the server');
  await service.setMeshSettings({ user_control: '' });
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'desktop', control: true }, ADMIN), code('MONITOR_MESH_NOT_CONFIGURED', 409), 'no control user, no control session');
  const opened = (await pg.query("SELECT detail FROM monitor_agent_events WHERE agent_id = $1 AND kind = 'mesh_session_opened'", [readOnlyAgent.id])).rows;
  assert.ok(opened.length >= 3, 'every opened session is in the history'); assert.equal(JSON.stringify(opened).includes('login='), false, 'but never the token or the address');
  await service.suspend(readOnlyAgent.id, ADMIN);
  await assert.rejects(service.createMeshSession(readOnlyAgent.id, { view: 'desktop' }, ADMIN), code('MONITOR_AGENT_STATE', 409), 'a suspended (possibly cloned) machine is not opened');

  assert.match(read('backend/src/services/reauthService.js'), /\^monitor_mesh_settings\$/, 'the identity check accepts this purpose');
  assert.match(read('backend/src/services/reauthService.js'), /monitor_mesh_session\|spfbl_access/, 'and the per-device purpose of a session');
  assert.match(read('backend/src/routes/monitorRoutes.js'), /put\('\/mesh-settings', reauth\('monitor_mesh_settings'\)/, 'the route asks for it');
  assert.equal(require('../src/config/backupTables').BACKUP_TABLES.includes('monitor_settings'), true, 'the (encrypted) settings are part of the backup');
  console.log('test-monitor-mesh: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
