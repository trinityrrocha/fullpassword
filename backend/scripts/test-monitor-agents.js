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
const { ensureMonitorSchema } = require('../src/config/monitorSchema');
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

async function run() {
  const pg = new PGlite({ extensions: { uuid_ossp } });
  await pg.exec(read('database/init.sql'));
  // The runtime schema helper on an EMPTY database: every statement in order, twice (a column added before its table exists breaks an upgrade).
  const fresh = new PGlite({ extensions: { uuid_ossp } });
  await fresh.exec('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4()); CREATE TABLE clients (id UUID PRIMARY KEY DEFAULT uuid_generate_v4());');
  await ensureMonitorSchema(fresh); await ensureMonitorSchema(fresh);
  assert.equal((await fresh.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'monitor_enrollment_invites' AND column_name = 'agent_name'")).rows.length, 1);
  await fresh.close();
  await pg.exec(read('database/migrations/49_monitor_agents.sql')); // idempotent: init.sql already created everything
  await pg.exec(read('database/migrations/49_monitor_agents.sql'));
  for (const file of ['50_monitor_companies.sql', '52_monitor_remote_access.sql', '55_monitor_install_codes.sql', '56_monitor_installers.sql']) { await pg.exec(read(`database/migrations/${file}`)); await pg.exec(read(`database/migrations/${file}`)); } // later migrations also run twice on top of init.sql
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true)`, [ADMIN]);
  await pg.query("INSERT INTO monitor_companies (id, name, responsible) VALUES ($1, 'Empresa A', 'Ana'), ($2, 'Empresa B', 'Bruno')", [COMPANY_A, COMPANY_B]);
  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  const service = createService({ queryable: pg, now: () => clock });
  const now = () => clock;
  const hb = async (agent, extra = {}, options = {}) => {
    agent.seq += 1;
    const signed = agent.sign(now, { body: { seq: agent.seq, boot_id: 'boot-1', hostname: 'DESKTOP-8XJ72', os: 'windows', os_version: '11', agent_version: '1.0.0', ...extra }, ...options });
    const row = await service.authenticate(signed);
    return service.heartbeat(row, signed.body, { observedIp: '203.0.113.7' });
  };
  const enrolNew = async (invite, hostname = 'DESKTOP-8XJ72') => {
    const agent = makeAgent();
    const result = await service.enroll({ invite, public_key: agent.publicKey, hostname, os: 'windows', os_version: '11', agent_version: '1.0.0' }, { observedIp: '203.0.113.7' });
    agent.id = result.agent_id; return { agent, result };
  };

  // --- Schema: nonces are not in the backup, the module exists and starts off
  assert.deepEqual((await pg.query("SELECT enabled FROM system_modules WHERE module_key = 'monitor'")).rows, [{ enabled: false }]);
  const { BACKUP_TABLES } = require('../src/config/backupTables');
  assert.ok(BACKUP_TABLES.includes('monitor_agents') && !BACKUP_TABLES.includes('monitor_agent_nonces'), 'agents are backed up, anti-replay nonces are not');

  // --- Configuration validation: only declared values; nothing executable
  assert.deepEqual(validateSettings({ ping_interval: 10, enable_dns: false, ping_targets: ['1.1.1.1', 'gw.example.com'] }), { ping_interval: 10, enable_dns: false, ping_targets: ['1.1.1.1', 'gw.example.com'] });
  for (const invalid of [{ command: 'ls' }, { script: 'x' }, { ping_interval: 4 }, { ping_interval: '10' }, { enable_ping: 'yes' }, { ping_targets: ['a b'] }, { ping_targets: ['10.0.0.0/24'] }, { ping_targets: ['a.com', 'a.com'] },
    { https_targets: ['http://example.com'] }, { https_targets: ['https://u:p@example.com'] }, { https_targets: ['https://example.com:8443'] }, { services: ['svc; rm -rf /'] },
    { maintenance_windows: [{ days: [7], start: '00:00', end: '01:00' }] }, { maintenance_windows: [{ days: [1], start: '24:00', end: '01:00' }] }, { ping_targets: Array.from({ length: 11 }, (_, i) => `h${i}.example.com`) }, 'x', null, []]) {
    assert.throws(() => validateSettings(invalid), /./, JSON.stringify(invalid).slice(0, 60));
  }
  assert.equal(effectiveSettings({ ping_interval: 5 }, { ping_interval: 30 }).ping_interval, 30, 'overrides win over the profile, the profile over the defaults');
  assert.equal(effectiveSettings({}, {}).heartbeat_interval, DEFAULTS.heartbeat_interval);

  // --- Instance identity: stable key, private half never in clear text
  const identity = await service.instance();
  assert.equal(identity.api_version, 1);
  assert.deepEqual(await service.instance(), identity, 'same key every time');
  assert.ok(!(await pg.query('SELECT signing_private_key_enc FROM monitor_settings')).rows[0].signing_private_key_enc.includes('PRIVATE KEY'));

  // --- Enrolment: invites
  await assert.rejects(enrolNew(undefined), code('MONITOR_ENROLL_DENIED', 403), 'no invite and no open window: denied');
  await assert.rejects(enrolNew('not-a-token'), code('MONITOR_ENROLL_DENIED', 403));
  await assert.rejects(enrolNew(agentCrypto.generateInviteToken()), code('MONITOR_ENROLL_DENIED', 403), 'unknown invite');
  await assert.rejects(service.createInvite({ ttl_minutes: 1 }, ADMIN), code('MONITOR_INVITE_TTL'));
  const invite = await service.createInvite({ label: 'Filial Sul', ttl_minutes: 60 }, ADMIN);
  assert.match(invite.token, /^fpmi_/);
  assert.ok(!JSON.stringify(await pg.query('SELECT * FROM monitor_enrollment_invites')).includes(invite.token), 'the token is stored only as a hash');
  const a1 = await enrolNew(invite.token);
  assert.equal(a1.result.state, 'pending');
  await assert.rejects(enrolNew(invite.token), code('MONITOR_ENROLL_DENIED', 403), 'single use');
  // Same key again (the installer ran twice): same agent, no second credential needed
  assert.deepEqual(await service.enroll({ public_key: a1.agent.publicKey, hostname: 'X' }), { agent_id: a1.agent.id, state: 'pending' });
  assert.deepEqual((await service.listInvites()).map((i) => i.status), ['used']);
  const expiring = await service.createInvite({ ttl_minutes: 5 }, ADMIN);
  clock += 6 * 60000;
  await assert.rejects(enrolNew(expiring.token), code('MONITOR_ENROLL_DENIED', 403), 'expired invite');
  const revoked = await service.createInvite({}, ADMIN);
  await service.revokeInvite((await service.listInvites()).find((i) => i.status === 'active').id);
  await assert.rejects(enrolNew(revoked.token), code('MONITOR_ENROLL_DENIED', 403), 'revoked invite');
  await assert.rejects(service.revokeInvite((await service.listInvites()).find((i) => i.status === 'used').id), code('MONITOR_INVITE_NOT_FOUND', 404), 'a used invite cannot be revoked');
  // A bad key or bad identification never burns an invite
  const spare = await service.createInvite({}, ADMIN);
  await assert.rejects(service.enroll({ invite: spare.token, public_key: 'AAAA', hostname: 'H' }), code('MONITOR_KEY_INVALID'));
  await assert.rejects(service.enroll({ invite: spare.token, public_key: makeAgent().publicKey, hostname: '' }), code('MONITOR_FIELD_REQUIRED'));
  assert.equal((await service.listInvites()).find((i) => i.status === 'active')?.id !== undefined, true, 'invite still usable');

  // --- Enrolment: window (time-boxed, counted, still pending)
  await assert.rejects(service.openWindow({ minutes: 0, max: 5 }), code('MONITOR_WINDOW_INVALID'));
  await assert.rejects(service.openWindow({ minutes: 10, max: 500 }), code('MONITOR_WINDOW_INVALID'));
  assert.equal((await service.openWindow({ minutes: 10, max: 2 })).remaining, 2);
  const w1 = await enrolNew(undefined, 'WIN-1'); const w2 = await enrolNew(undefined, 'WIN-2');
  assert.equal(w1.result.state, 'pending');
  assert.equal((await service.windowStatus()).open, false, 'counter exhausted: closed by itself');
  await assert.rejects(enrolNew(undefined), code('MONITOR_ENROLL_DENIED', 403));
  await service.openWindow({ minutes: 1, max: 5 }); clock += 2 * 60000;
  await assert.rejects(enrolNew(undefined), code('MONITOR_ENROLL_DENIED', 403), 'window expired');
  await service.openWindow({ minutes: 5, max: 5 }); await service.closeWindow();
  await assert.rejects(enrolNew(undefined), code('MONITOR_ENROLL_DENIED', 403), 'window closed by the admin');

  // --- Signed requests
  const good = a1.agent;
  const pendingReply = await hb(good);
  assert.deepEqual(Object.keys(pendingReply).sort(), ['server_time', 'state'], 'pending agent gets presence only: no config, no revision, nothing else');
  assert.equal(pendingReply.state, 'pending');
  const stranger = makeAgent(); stranger.id = good.id;
  await assert.rejects(service.authenticate(stranger.sign(now, { body: { seq: 99 } })), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'signed with another key');
  good.seq += 1;
  const signed = good.sign(now, { body: { seq: good.seq, hostname: 'H' } });
  await service.authenticate(signed);
  await assert.rejects(service.authenticate(signed), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'replaying the same request (same nonce) is refused');
  await assert.rejects(service.authenticate({ ...signed, nonce: crypto.randomBytes(16).toString('base64url') }), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'changed nonce invalidates the signature');
  await assert.rejects(service.authenticate({ ...signed, rawBody: Buffer.from('{"seq":1,"hostname":"EVIL"}'), nonce: signed.nonce }), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'changed body');
  await assert.rejects(service.authenticate(good.sign(now, { timestamp: Math.floor(clock / 1000) - 300 })), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'stale clock');
  await assert.rejects(service.authenticate(good.sign(now, { timestamp: Math.floor(clock / 1000) + 300 })), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'future clock');
  await assert.rejects(service.authenticate(good.sign(now, { requestPath: '/api/monitor/agent/other' , nonce: 'short' })), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'malformed nonce');
  await assert.rejects(service.authenticate({ ...good.sign(now), agentId: id(999) }), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'unknown agent: same answer as a bad signature');
  const wrongPath = good.sign(now, { requestPath: '/api/monitor/agent/heartbeat' });
  await assert.rejects(service.authenticate({ ...wrongPath, path: '/api/monitor/agent/config' }), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'signature is bound to the path');
  const wrongMethod = good.sign(now);
  await assert.rejects(service.authenticate({ ...wrongMethod, method: 'GET' }), code('MONITOR_AGENT_UNAUTHORIZED', 401), 'signature is bound to the method');

  // --- Approval and configuration
  assert.deepEqual((await service.listAgents({ filter: 'pending' })).agents.map((a) => a.state), ['pending', 'pending', 'pending']);
  await assert.rejects(service.approve(good.id, { company_id: id(404) }, ADMIN), code('MONITOR_COMPANY_NOT_FOUND', 404));
  const profiles = await service.listProfiles();
  assert.deepEqual(profiles.filter((p) => p.builtin).map((p) => p.name).sort(), ['Crítico', 'Econômico', 'Padrão']);
  const economico = profiles.find((p) => p.slug === 'economico'); const critico = profiles.find((p) => p.slug === 'critico');
  assert.equal(economico.settings.ping_interval, 60); assert.equal(critico.settings.heartbeat_interval, 15);
  const approved = await service.approve(good.id, { display_name: 'Servidor Financeiro', company_id: COMPANY_A, unit: 'Matriz', profile_id: economico.id }, ADMIN);
  assert.equal(approved.state, 'approved'); assert.equal(approved.config_revision, 1); assert.equal(approved.company_name, 'Empresa A'); assert.equal(approved.profile_name, 'Econômico');
  await assert.rejects(service.approve(good.id, {}, ADMIN), code('MONITOR_AGENT_STATE', 409), 'already decided');
  const first = await hb(good);
  assert.equal(first.state, 'approved'); assert.equal(first.desired_revision, 1);
  assert.equal(first.config.revision, 1); assert.equal(first.config.settings.ping_interval, 60);
  // The agent can verify the configuration against the key it pinned at enrolment
  const verifies = (reply) => agentCrypto.verifySignature(agentCrypto.parsePublicKey(identity.public_key).key, agentCrypto.configMessage(good.id, reply.config.revision, reply.config.settings), reply.config.signature);
  assert.equal(verifies(first), true, 'configuration is signed by the instance key');
  assert.equal(agentCrypto.verifySignature(agentCrypto.parsePublicKey(identity.public_key).key, agentCrypto.configMessage(a1.agent.id, 2, first.config.settings), first.config.signature), false, 'a signature does not carry over to another revision');
  assert.equal(agentCrypto.verifySignature(agentCrypto.parsePublicKey(identity.public_key).key, agentCrypto.configMessage(id(77), 1, first.config.settings), first.config.signature), false, 'nor to another agent');
  // Until the agent confirms, the same revision is offered again; after it confirms, nothing is re-sent
  assert.equal((await hb(good)).config.revision, 1);
  const confirmed = await hb(good, { applied_revision: 1, apply_state: 'applied', local_ips: ['192.168.0.10'] });
  assert.equal(confirmed.config, undefined); assert.equal(confirmed.desired_revision, 1);
  let detail = await service.getAgent(good.id);
  assert.equal(detail.applied_revision, 1); assert.equal(detail.apply_state, 'applied'); assert.deepEqual(detail.local_ips, ['192.168.0.10']); assert.equal(detail.observed_ip, '203.0.113.7'); assert.equal(detail.online, true);
  await assert.rejects(hb(good, { applied_revision: 9 }), code('MONITOR_FIELD_INVALID'), 'cannot claim a revision that was never offered');
  await assert.rejects(hb(good, { local_ips: ['not-an-ip'] }), code('MONITOR_FIELD_INVALID'));
  // Changes: profile, overrides, rename, link — each bumps (or not) and is recorded
  detail = await service.setProfile(good.id, critico.id, ADMIN);
  assert.equal(detail.config_revision, 2); assert.equal(detail.apply_state, 'waiting');
  const offered = await hb(good, { applied_revision: 1 });
  assert.equal(offered.config.revision, 2); assert.equal(offered.config.settings.heartbeat_interval, 15); assert.equal(verifies(offered), true);
  await assert.rejects(service.setOverrides(good.id, { ping_interval: 1 }, ADMIN), (e) => e.code === 'MONITOR_CONFIG_INVALID');
  detail = await service.setOverrides(good.id, { ping_targets: ['10.0.0.1'], cpu_pct: 80 }, ADMIN);
  assert.equal(detail.config_revision, 3); assert.deepEqual(detail.effective_config.ping_targets, ['10.0.0.1']); assert.equal(detail.effective_config.heartbeat_interval, 15);
  const rejectedReply = await hb(good, { applied_revision: 2, apply_state: 'rejected', apply_error: 'destino não permitido neste equipamento' });
  detail = await service.getAgent(good.id);
  assert.equal(detail.apply_state, 'rejected'); assert.equal(detail.apply_error, 'destino não permitido neste equipamento'); assert.equal(rejectedReply.config.revision, 3);
  await hb(good, { applied_revision: 3, apply_state: 'applied' });
  detail = await service.rename(good.id, 'Servidor Financeiro 2', ADMIN);
  assert.equal(detail.display_name, 'Servidor Financeiro 2'); assert.equal(detail.hostname, 'DESKTOP-8XJ72', 'the real hostname is untouched'); assert.equal(detail.config_revision, 3, 'renaming does not touch the configuration');
  await hb(good, { hostname: 'NEW-HOSTNAME' });
  detail = await service.getAgent(good.id);
  assert.equal(detail.hostname, 'NEW-HOSTNAME'); assert.equal(detail.display_name, 'Servidor Financeiro 2', 'custom name survives a hostname change'); assert.equal(detail.key_fingerprint, agentCrypto.parsePublicKey(good.publicKey).fingerprint, 'identity is the key, not the name');
  await hb(good, { boot_id: 'boot-2', local_ips: ['192.168.0.99'] });
  const kinds = (await service.getAgent(good.id)).events.map((e) => e.kind);
  for (const kind of ['enrolled', 'approved', 'config_applied', 'profile_changed', 'config_changed', 'renamed', 'hostname_changed', 'ip_changed', 'reboot_detected']) assert.ok(kinds.includes(kind), `history has ${kind}`);
  assert.equal((await pg.query('SELECT COUNT(*)::int AS n FROM monitor_agents WHERE key_fingerprint = $1', [agentCrypto.parsePublicKey(good.publicKey).fingerprint])).rows[0].n, 1, 'no duplicate device after an IP/hostname change');

  // --- Transfer between customers keeps the past with the old one
  const before = (await service.getAgent(good.id)).events.filter((e) => e.company_id === COMPANY_A).length;
  detail = await service.link(good.id, { company_id: COMPANY_B, unit: 'Filial' }, ADMIN);
  assert.equal(detail.company_id, COMPANY_B);
  const transfer = detail.events.find((e) => e.kind === 'transferred');
  assert.equal(transfer.company_id, COMPANY_B); assert.equal(transfer.detail.from_company, COMPANY_A); assert.equal(transfer.detail.to_company, COMPANY_B);
  assert.equal(detail.events.filter((e) => e.company_id === COMPANY_A).length, before, 'earlier history still belongs to the first companyer');
  await service.link(good.id, { company_id: COMPANY_A, unit: 'Matriz' }, ADMIN);

  // --- Suspended and revoked agents
  await service.suspend(good.id, ADMIN);
  assert.deepEqual(Object.keys(await hb(good)).sort(), ['server_time', 'state'], 'suspended: presence only');
  await service.resume(good.id, ADMIN);
  assert.equal((await hb(good)).state, 'approved');
  await service.revoke(good.id, ADMIN);
  await assert.rejects(hb(good), code('MONITOR_AGENT_REVOKED', 403), 'a revoked identity is refused');
  await assert.rejects(service.resume(good.id, ADMIN), code('MONITOR_AGENT_STATE', 409), 'revocation is final');
  await assert.rejects(service.approve(good.id, {}, ADMIN), code('MONITOR_AGENT_STATE', 409));
  assert.deepEqual(await service.removeAgent(good.id), { removed: true });
  await assert.rejects(service.getAgent(good.id), code('MONITOR_AGENT_NOT_FOUND', 404));

  // --- Clone detection: the same identity on two machines
  const { agent: original } = await enrolNew((await service.createInvite({}, ADMIN)).token, 'CLONE-ME');
  await service.approve(original.id, { company_id: COMPANY_A }, ADMIN);
  await hb(original); await hb(original);
  const clone = { ...original, seq: 0 }; clone.sign = original.sign; // same key, its own counter
  const replayed = await (async () => { clone.seq += 1; const s = original.sign(now, { body: { seq: clone.seq, boot_id: 'other', hostname: 'CLONE' } }); const row = await service.authenticate(s); return service.heartbeat(row, s.body, {}); })();
  assert.equal(replayed.duplicate, true); assert.equal(replayed.config, undefined);
  detail = await service.getAgent(original.id);
  assert.equal(detail.state, 'suspended'); assert.equal(detail.duplicate_flag, true); assert.ok(detail.events.some((e) => e.kind === 'duplicate_identity'));
  detail = await service.resume(original.id, ADMIN);
  assert.equal(detail.state, 'approved'); assert.equal(detail.duplicate_flag, false);

  // --- Profiles
  await assert.rejects(service.createProfile({ name: 'Econômico', settings: {} }), code('MONITOR_PROFILE_EXISTS', 409));
  await assert.rejects(service.createProfile({ name: 'X', settings: { shell: 'rm' } }), (e) => e.code === 'MONITOR_CONFIG_INVALID');
  await assert.rejects(service.updateProfile(economico.id, { name: 'Y', settings: {} }), code('MONITOR_PROFILE_BUILTIN', 409));
  await assert.rejects(service.setProfileActive(economico.id, false), code('MONITOR_PROFILE_BUILTIN', 409));
  const custom = await service.duplicateProfile(critico.id, 'Link dedicado');
  assert.equal(custom.name, 'Link dedicado'); assert.equal(custom.builtin, false); assert.equal(custom.settings.ping_interval, 5);
  assert.equal((await service.duplicateProfile(critico.id)).name, 'Crítico (cópia)');
  const used = await service.bulkProfile({ profile_id: custom.id, agent_ids: [original.id] }, ADMIN);
  assert.equal(used.applied, false); assert.equal(used.impact.eligible, 1);
  assert.equal((await service.getAgent(original.id)).profile_name, 'Padrão', 'preview changes nothing');
  assert.equal((await service.bulkProfile({ profile_id: custom.id, agent_ids: [original.id, w1.agent.id, id(555)], confirm: true }, ADMIN)).impact.changed, 1);
  assert.deepEqual((await service.bulkProfile({ profile_id: custom.id, agent_ids: [w1.agent.id], confirm: true }, ADMIN)).impact.refused, [{ id: w1.agent.id, reason: 'estado' }], 'pending agents are not touched by a bulk change');
  const revisionBefore = (await service.getAgent(original.id)).config_revision;
  await service.updateProfile(custom.id, { name: 'Link dedicado', settings: { ping_interval: 20 } });
  assert.equal((await service.getAgent(original.id)).config_revision, revisionBefore + 1, 'editing a profile gives its agents a new revision');
  await assert.rejects(service.setProfileActive(custom.id, false), code('MONITOR_PROFILE_IN_USE', 409));
  assert.deepEqual((await service.profileAgents(custom.id)).map((a) => a.id), [original.id]);
  await assert.rejects(service.bulkProfile({ profile_id: custom.id, agent_ids: [] }), code('MONITOR_BULK_INVALID'));

  // --- Listing, filters, search, pagination
  const all = await service.listAgents({});
  assert.equal(all.total, 3); assert.equal(all.agents[0].state, 'pending', 'pending first'); assert.equal(all.counts.approved, 1);
  assert.equal((await service.listAgents({ filter: 'unlinked' })).total, 0);
  assert.equal((await service.listAgents({ filter: 'online' })).total, 1);
  clock += 10 * 60000;
  assert.equal((await service.listAgents({ filter: 'online' })).total, 0); assert.equal((await service.listAgents({ filter: 'offline' })).total, 1);
  assert.equal((await service.listAgents({ search: 'empresa a' })).total, 1, 'search by customer');
  assert.equal((await service.listAgents({ search: 'desktop-8xj' })).total, 1, 'search by hostname');
  assert.equal((await service.listAgents({ search: '203.0.113' })).total, 3, 'search by IP');
  assert.equal((await service.listAgents({ search: '%' })).total, 0, 'wildcards are literal');
  assert.equal((await service.listAgents({ page_size: 7 })).page_size, 20);
  await assert.rejects(service.listAgents({ filter: 'x; DROP' }), code('MONITOR_FILTER_INVALID'));
  await service.revoke(w1.agent.id, ADMIN); await service.reject(w2.agent.id, ADMIN);
  assert.equal((await service.listAgents({ filter: 'revoked' })).total, 2);
  assert.equal((await service.listAgents({ filter: 'pending' })).total, 0);
  await assert.rejects(service.removeAgent(original.id), code('MONITOR_AGENT_STATE', 409), 'an active agent is revoked before it is removed');


  // --- Companies (own to the module) and install links
  await pg.query("DELETE FROM monitor_agents");
  const created = await service.createCompany({ name: '  Padaria Central  ', responsible: 'Dona Rita' });
  assert.equal(created.name, 'Padaria Central'); assert.equal(created.responsible, 'Dona Rita'); assert.equal(created.agents, 0);
  await assert.rejects(service.createCompany({ name: 'padaria central' }), code('MONITOR_COMPANY_EXISTS', 409), 'names are unique, ignoring case');
  await assert.rejects(service.createCompany({ name: '   ' }), code('MONITOR_FIELD_REQUIRED'));
  await assert.rejects(service.updateCompany(created.id, { name: 'Empresa A' }), code('MONITOR_COMPANY_EXISTS', 409));
  assert.equal((await service.updateCompany(created.id, { name: 'Padaria Central', responsible: 'Rita Souza' })).responsible, 'Rita Souza');
  await assert.rejects(service.updateCompany(id(777), { name: 'X' }), code('MONITOR_COMPANY_NOT_FOUND', 404));
  assert.ok((await service.listCompanies()).some((c) => c.name === 'Empresa B' && c.responsible === 'Bruno'));

  await assert.rejects(service.createInvite({ company_id: id(777) }, ADMIN), code('MONITOR_COMPANY_NOT_FOUND', 404));
  await assert.rejects(service.createInvite({ auto_approve: true }, ADMIN), code('MONITOR_INVITE_COMPANY'), 'automatic approval needs a company');
  await assert.rejects(service.createInvite({ unit: 'Loja 1' }, ADMIN), code('MONITOR_INVITE_COMPANY'));
  await assert.rejects(service.createInvite({ company_id: created.id, max_uses: 0 }, ADMIN), code('MONITOR_INVITE_USES'));
  await assert.rejects(service.createInvite({ company_id: created.id, max_uses: 101 }, ADMIN), code('MONITOR_INVITE_USES'));
  await assert.rejects(service.createInvite({ company_id: created.id, auto_approve: 'yes' }, ADMIN), code('MONITOR_FIELD_INVALID'));
  const padrao = (await service.listProfiles()).find((p) => p.slug === 'padrao');
  const shareLink = await service.createInvite({ label: 'Link da padaria', company_id: created.id, unit: 'Loja 1', profile_id: padrao.id, max_uses: 2, ttl_minutes: 60 * 24 * 30 }, ADMIN);
  assert.ok(!JSON.stringify(await pg.query('SELECT * FROM monitor_enrollment_invites')).includes(shareLink.token), 'the link token is stored only as a hash');

  // The public page learns only what the person installing needs; never ids, the responsible or the profile.
  const info = await service.installInfo(shareLink.token);
  assert.deepEqual(Object.keys(info).sort(), ['company_name', 'expires_at', 'unit', 'uses_left']);
  assert.equal(info.company_name, 'Padaria Central'); assert.equal(info.unit, 'Loja 1'); assert.equal(info.uses_left, 2);
  assert.ok(!JSON.stringify(info).includes('Rita') && !JSON.stringify(info).includes(created.id) && !JSON.stringify(info).includes(padrao.id));
  for (const bad of [undefined, null, '', 'fpmi_short', 'x'.repeat(48), agentCrypto.generateInviteToken()]) await assert.rejects(service.installInfo(bad), code('MONITOR_INVITE_INVALID', 404), 'unknown or malformed tokens look alike');

  // One link, two machines: both arrive linked and pending, then it is exhausted.
  const caixa1 = await enrolNew(shareLink.token, 'CAIXA-1');
  assert.equal(caixa1.result.state, 'pending');
  let linked = await service.getAgent(caixa1.agent.id);
  assert.equal(linked.company_id, created.id); assert.equal(linked.company_name, 'Padaria Central'); assert.equal(linked.unit, 'Loja 1'); assert.equal(linked.profile_id, padrao.id); assert.equal(linked.state, 'pending');
  assert.equal((await service.installInfo(shareLink.token)).uses_left, 1);
  const caixa2 = await enrolNew(shareLink.token, 'CAIXA-2');
  assert.equal(caixa2.result.state, 'pending');
  await assert.rejects(enrolNew(shareLink.token, 'CAIXA-3'), code('MONITOR_ENROLL_DENIED', 403), 'a shareLink stops at max_uses');
  await assert.rejects(service.installInfo(shareLink.token), code('MONITOR_INVITE_INVALID', 404), 'an exhausted shareLink is not shown as valid');
  assert.equal((await service.listInvites()).find((i) => i.id === shareLink.id).status, 'used');

  // --- Installation code: one machine, one company, one name; arrives approved; only its hash is kept.
  await assert.rejects(service.createInstallCode({ company_id: created.id }, ADMIN), code('MONITOR_FIELD_REQUIRED'), 'the agent needs a name');
  await assert.rejects(service.createInstallCode({ name: 'Caixa 4' }, ADMIN), code('MONITOR_INVITE_COMPANY'), 'and a company');
  await assert.rejects(service.createInstallCode({ name: 'Caixa 4', company_id: id(777) }, ADMIN), code('MONITOR_COMPANY_NOT_FOUND', 404));
  await assert.rejects(service.createInstallCode({ name: 'Caixa 4', company_id: created.id, ttl_minutes: 1 }, ADMIN), code('MONITOR_INVITE_TTL'));
  const installCode = await service.createInstallCode({ name: 'Caixa 4 - Matriz', company_id: created.id, unit: 'Loja 1', profile_id: padrao.id }, ADMIN);
  assert.match(installCode.code, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/, 'XXXX-XXXX-XXXX in the unambiguous alphabet');
  const stored = JSON.stringify((await pg.query('SELECT * FROM monitor_enrollment_invites')).rows);
  assert.ok(!stored.includes(installCode.code) && !stored.includes(installCode.code.replace(/-/g, '')), 'the code is stored only as a hash');
  const codeRow = (await pg.query('SELECT max_uses, auto_approve, agent_name FROM monitor_enrollment_invites WHERE id = $1', [installCode.id])).rows[0];
  assert.deepEqual(codeRow, { max_uses: 1, auto_approve: true, agent_name: 'Caixa 4 - Matriz' }, 'single use, approved on arrival, carries the name');
  assert.ok(new Date(installCode.expires_at).getTime() - now() > 6.9 * 86400000, 'seven days by default');
  // Forgiving reading: lower case, no dashes, spaces, O for 0 and I/L for 1 are the same code; other strings are not.
  const sloppy = installCode.code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l');
  for (const bad of ['AAAA-AAAA-AAAA', installCode.code.slice(0, 13), `${installCode.code}X`, 'x'.repeat(60), 'ABCD EFGH IJKU']) await assert.rejects(enrolNew(bad, 'INTRUSO'), code('MONITOR_ENROLL_DENIED', 403), `refused: ${bad.slice(0, 20)}`);
  const caixa4 = await enrolNew(sloppy, 'DESKTOP-4XYZ');
  assert.equal(caixa4.result.state, 'approved', 'an administrator asked for exactly this machine');
  const named = await service.getAgent(caixa4.agent.id);
  assert.equal(named.display_name, 'Caixa 4 - Matriz'); assert.equal(named.name, 'Caixa 4 - Matriz'); assert.equal(named.hostname, 'DESKTOP-4XYZ');
  assert.equal(named.company_id, created.id); assert.equal(named.unit, 'Loja 1'); assert.equal(named.profile_id, padrao.id);
  await assert.rejects(enrolNew(installCode.code, 'OUTRO-PC'), code('MONITOR_ENROLL_DENIED', 403), 'a code serves a single machine');
  const listed = (await service.listInvites()).find((i) => i.id === installCode.id);
  assert.equal(listed.status, 'used'); assert.equal(listed.agent_name, 'Caixa 4 - Matriz');
  assert.ok(!JSON.stringify(await service.listInvites()).includes(installCode.code), 'the list never shows a code');
  // An expired or revoked code is refused like any invite.
  const lateCode = await service.createInstallCode({ name: 'Caixa 5', company_id: created.id, ttl_minutes: 5 }, ADMIN);
  await pg.query('UPDATE monitor_enrollment_invites SET expires_at = $2 WHERE id = $1', [lateCode.id, new Date(now() - 60000)]); // the service reads the test clock
  await assert.rejects(enrolNew(lateCode.code, 'TARDE'), code('MONITOR_ENROLL_DENIED', 403), 'expired');
  const cancelled = await service.createInstallCode({ name: 'Caixa 6', company_id: created.id }, ADMIN);
  await service.revokeInvite(cancelled.id);
  await assert.rejects(enrolNew(cancelled.code, 'CANCELADO'), code('MONITOR_ENROLL_DENIED', 403), 'revoked');
  assert.equal((await service.listInvites()).find((i) => i.id === shareLink.id).uses, 2);
  // Approving keeps what the shareLink decided; the Super Admin may still change it.
  let done = await service.approve(caixa1.agent.id, {}, ADMIN);
  assert.equal(done.company_name, 'Padaria Central'); assert.equal(done.unit, 'Loja 1'); assert.equal(done.profile_id, padrao.id); assert.equal(done.state, 'approved');
  done = await service.approve(caixa2.agent.id, { company_id: COMPANY_B, unit: 'Outra' }, ADMIN);
  assert.equal(done.company_name, 'Empresa B'); assert.equal(done.unit, 'Outra');
  await assert.rejects(service.removeCompany(created.id), code('MONITOR_COMPANY_IN_USE', 409), 'a company with machines is not removed');

  // A revoked shareLink stops working at once, for the page and for enrolment.
  const killed = await service.createInvite({ company_id: created.id, max_uses: 5 }, ADMIN);
  await service.revokeInvite(killed.id);
  await assert.rejects(service.installInfo(killed.token), code('MONITOR_INVITE_INVALID', 404));
  await assert.rejects(enrolNew(killed.token), code('MONITOR_ENROLL_DENIED', 403));

  // Automatic approval is opt-in per shareLink, recorded as automatic, and the machine gets its configuration.
  const auto = await service.createInvite({ company_id: COMPANY_A, unit: 'Matriz', auto_approve: true, max_uses: 1 }, ADMIN);
  const robot = await enrolNew(auto.token, 'AUTO-1');
  assert.equal(robot.result.state, 'approved');
  const robotDetail = await service.getAgent(robot.agent.id);
  assert.equal(robotDetail.state, 'approved'); assert.equal(robotDetail.company_name, 'Empresa A'); assert.equal(robotDetail.config_revision, 1);
  assert.ok(robotDetail.events.some((e) => e.kind === 'approved' && e.detail.auto === true && e.actor_id === null));
  assert.equal((await hb(robot.agent)).state, 'approved');
  const manual = await enrolNew((await service.createInvite({ company_id: COMPANY_A }, ADMIN)).token, 'MANUAL-1');
  assert.equal(manual.result.state, 'pending', 'automatic approval is off unless the shareLink says so');
  assert.equal((await service.createInvite({ company_id: COMPANY_A }, ADMIN)).id !== undefined, true);

  // Deleting a company removes its links; a company without machines can go.
  const empty = await service.createCompany({ name: 'Sem equipamentos' });
  const emptyLink = await service.createInvite({ company_id: empty.id }, ADMIN);
  await service.removeCompany(empty.id);
  await assert.rejects(service.installInfo(emptyLink.token), code('MONITOR_INVITE_INVALID', 404), 'the links of a removed company are gone');
  await assert.rejects(service.removeCompany(empty.id), code('MONITOR_COMPANY_NOT_FOUND', 404));
  // A failed enrolment gives the use back
  const keep = await service.createInvite({ company_id: COMPANY_A, max_uses: 2 }, ADMIN);
  await assert.rejects(service.enroll({ invite: keep.token, public_key: makeAgent().publicKey, hostname: '' }), code('MONITOR_FIELD_REQUIRED'));
  assert.equal((await service.installInfo(keep.token)).uses_left, 2, 'a refused enrolment does not use the link');

  // --- Flood guard
  await pg.query("DELETE FROM monitor_agents");
  await pg.query(`INSERT INTO monitor_agents (id, public_key, key_fingerprint, hostname, state) SELECT uuid_generate_v4(), 'k', md5(random()::text) || md5(random()::text), 'h', 'pending' FROM generate_series(1, 200)`);
  await service.openWindow({ minutes: 5, max: 5 });
  await assert.rejects(enrolNew(undefined), code('MONITOR_TOO_MANY_PENDING', 429));
  assert.equal((await service.windowStatus()).remaining, 5, 'a refused enrolment does not use a slot');
  console.log('test-monitor-agents: ok');
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
