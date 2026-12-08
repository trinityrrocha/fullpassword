const crypto = require('node:crypto');
const net = require('node:net');
const db = require('../config/database');
const { encryptConfigSecret, decryptConfigSecret } = require('./configSecretCrypto');
const agentCrypto = require('./monitorAgentCrypto');
const { BUILTIN_PROFILES, ConfigInvalid, validateSettings, effectiveSettings } = require('./monitorProfiles');

class MonitorError extends Error {
  constructor(message, code = 'MONITOR_INVALID', statusCode = 400, extra = {}) { super(message); this.name = 'MonitorError'; this.code = code; this.statusCode = statusCode; Object.assign(this, extra); }
}

const { createTelemetry } = require('./monitorTelemetry');
const mesh = require('./monitorMesh');

const API_VERSION = 1;
const MAX_PENDING = 200;
const INVITE_MAX_MINUTES = 30 * 24 * 60;
const INVITE_MAX_USES = 100;
const WINDOW_MAX_MINUTES = 120;
const WINDOW_MAX_ENROLLMENTS = 50;
const NONCE_RETENTION_MS = 10 * 60 * 1000;
const STATES = ['pending', 'approved', 'suspended', 'revoked', 'rejected'];
const PAGE_SIZES = [20, 40, 100];
const APPLY_STATES = ['applying', 'applied', 'rejected', 'failed'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value, max, { required = false, label = 'Campo' } = {}) => {
  if (value === undefined || value === null || value === '') { if (required) throw new MonitorError(`${label} é obrigatório.`, 'MONITOR_FIELD_REQUIRED'); return null; }
  if (typeof value !== 'string') throw new MonitorError(`${label} inválido.`, 'MONITOR_FIELD_INVALID');
  const trimmed = value.trim().replace(/[\u0000-\u001f\u007f]/g, '');
  if (!trimmed) { if (required) throw new MonitorError(`${label} é obrigatório.`, 'MONITOR_FIELD_REQUIRED'); return null; }
  if (trimmed.length > max) throw new MonitorError(`${label} passa de ${max} caracteres.`, 'MONITOR_FIELD_INVALID');
  return trimmed;
};
const publicAgent = (row, extra = {}) => ({
  id: row.id, state: row.state, hostname: row.hostname, display_name: row.display_name, name: row.display_name || row.hostname,
  os: row.os, os_version: row.os_version, agent_version: row.agent_version, company_id: row.company_id, company_name: row.company_name || null,
  unit: row.unit, profile_id: row.profile_id, profile_name: row.profile_name || null, config_revision: row.config_revision, applied_revision: row.applied_revision,
  apply_state: row.apply_state, apply_error: row.apply_error, local_ips: row.local_ips || [], observed_ip: row.observed_ip, last_seen_at: row.last_seen_at,
  duplicate_flag: row.duplicate_flag === true, remote_id: row.remote_id || null, mesh_node_id: row.mesh_node_id || null, created_at: row.created_at, approved_at: row.approved_at, key_fingerprint: row.key_fingerprint, ...extra
});
const AGENT_SELECT = `SELECT a.*, c.name AS company_name, p.name AS profile_name FROM monitor_agents a
  LEFT JOIN monitor_companies c ON c.id = a.company_id LEFT JOIN monitor_profiles p ON p.id = a.profile_id`;

const createService = ({ queryable = db, now = () => Date.now() } = {}) => {
  const q = (sql, params) => queryable.query(sql, params);
  const nowDate = () => new Date(now());

  // ---- instance identity (the key the agents pin) -------------------------------------------------------------------------------
  const instanceKey = async () => {
    let row = (await q('SELECT instance_id, signing_public_key, signing_private_key_enc FROM monitor_settings WHERE id = 1')).rows[0];
    if (!row) { await q('INSERT INTO monitor_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING'); row = (await q('SELECT instance_id, signing_public_key, signing_private_key_enc FROM monitor_settings WHERE id = 1')).rows[0]; }
    if (row.signing_public_key && row.signing_private_key_enc) return row;
    const pair = agentCrypto.generateSigningKeyPair();
    // First writer wins: a concurrent instance that lost the race reads the winner's key.
    await q('UPDATE monitor_settings SET signing_public_key = $1, signing_private_key_enc = $2 WHERE id = 1 AND signing_public_key IS NULL', [pair.publicKey, encryptConfigSecret(pair.privateKeyPem)]);
    return (await q('SELECT instance_id, signing_public_key, signing_private_key_enc FROM monitor_settings WHERE id = 1')).rows[0];
  };
  const instance = async () => { const row = await instanceKey(); return { api_version: API_VERSION, instance_id: row.instance_id, public_key: row.signing_public_key }; };
  const signConfig = async (agentId, revision, settings) => {
    const row = await instanceKey();
    return agentCrypto.signMessage(decryptConfigSecret(row.signing_private_key_enc), agentCrypto.configMessage(agentId, revision, settings));
  };

  const event = (agentId, kind, { companyId = null, actorId = null, detail = {} } = {}) =>
    q('INSERT INTO monitor_agent_events (agent_id, kind, company_id, actor_id, detail) VALUES ($1, $2, $3, $4, $5::jsonb)', [agentId, kind, companyId, actorId, JSON.stringify(detail)]);

  // ---- profiles ----------------------------------------------------------------------------------------------------------------
  const ensureBuiltinProfiles = async () => {
    for (const profile of BUILTIN_PROFILES) {
      await q(`INSERT INTO monitor_profiles (slug, name, description, builtin, settings) VALUES ($1, $2, $3, TRUE, $4::jsonb) ON CONFLICT (slug) DO NOTHING`,
        [profile.slug, profile.name, profile.description, JSON.stringify(validateSettings(profile.settings))]);
    }
  };
  const listProfiles = async () => {
    await ensureBuiltinProfiles();
    const rows = (await q(`SELECT p.*, (SELECT COUNT(*) FROM monitor_agents a WHERE a.profile_id = p.id AND a.state IN ('approved','suspended'))::int AS agents
      FROM monitor_profiles p ORDER BY p.builtin DESC, p.name`)).rows;
    return rows.map((p) => ({ id: p.id, slug: p.slug, name: p.name, description: p.description, builtin: p.builtin, active: p.active, settings: p.settings, agents: p.agents }));
  };
  const getProfile = async (id) => {
    if (!UUID.test(String(id))) throw new MonitorError('Perfil não encontrado.', 'MONITOR_PROFILE_NOT_FOUND', 404);
    const row = (await q('SELECT * FROM monitor_profiles WHERE id = $1', [id])).rows[0];
    if (!row) throw new MonitorError('Perfil não encontrado.', 'MONITOR_PROFILE_NOT_FOUND', 404);
    return row;
  };
  const profileInput = (input) => ({
    name: text(input?.name, 80, { required: true, label: 'Nome do perfil' }),
    description: text(input?.description, 255, { label: 'Descrição' }),
    settings: validateSettings(input?.settings ?? {})
  });
  const nameTaken = async (name, exceptId = null) => (await q('SELECT 1 FROM monitor_profiles WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)', [name, exceptId])).rows.length > 0;
  const createProfile = async (input) => {
    const data = profileInput(input);
    if (await nameTaken(data.name)) throw new MonitorError('Já existe um perfil com esse nome.', 'MONITOR_PROFILE_EXISTS', 409);
    const row = (await q('INSERT INTO monitor_profiles (name, description, settings) VALUES ($1, $2, $3::jsonb) RETURNING id', [data.name, data.description, JSON.stringify(data.settings)])).rows[0];
    return (await listProfiles()).find((p) => p.id === row.id);
  };
  // A new revision for every agent that runs this profile: they pick it up on their next heartbeat.
  const bumpAgents = async (where, params) => q(`UPDATE monitor_agents SET config_revision = config_revision + 1, apply_state = 'waiting', apply_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE state IN ('approved','suspended') AND ${where}`, params);
  const updateProfile = async (id, input) => {
    const current = await getProfile(id);
    if (current.builtin) throw new MonitorError('Os perfis iniciais não podem ser editados. Duplique o perfil para personalizar.', 'MONITOR_PROFILE_BUILTIN', 409);
    const data = profileInput(input);
    if (await nameTaken(data.name, id)) throw new MonitorError('Já existe um perfil com esse nome.', 'MONITOR_PROFILE_EXISTS', 409);
    // Every agent using it must still end with a valid whole configuration (overrides included).
    const users = (await q("SELECT id, overrides FROM monitor_agents WHERE profile_id = $1 AND state IN ('approved','suspended')", [id])).rows;
    for (const agent of users) effectiveSettings(data.settings, agent.overrides);
    await q('UPDATE monitor_profiles SET name = $2, description = $3, settings = $4::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, data.name, data.description, JSON.stringify(data.settings)]);
    await bumpAgents('profile_id = $1', [id]);
    return (await listProfiles()).find((p) => p.id === id);
  };
  const duplicateProfile = async (id, name) => {
    const source = await getProfile(id);
    const copyName = text(name, 80) || `${source.name} (cópia)`;
    return createProfile({ name: copyName, description: source.description, settings: source.settings });
  };
  const setProfileActive = async (id, active) => {
    const current = await getProfile(id);
    if (typeof active !== 'boolean') throw new MonitorError('Informe se o perfil fica ativo.', 'MONITOR_FIELD_INVALID');
    if (current.builtin && !active) throw new MonitorError('Os perfis iniciais não podem ser desativados.', 'MONITOR_PROFILE_BUILTIN', 409);
    if (!active && (await q("SELECT 1 FROM monitor_agents WHERE profile_id = $1 AND state IN ('approved','suspended') LIMIT 1", [id])).rows.length) throw new MonitorError('Há agentes usando este perfil. Troque o perfil deles antes de desativar.', 'MONITOR_PROFILE_IN_USE', 409);
    await q('UPDATE monitor_profiles SET active = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, active]);
    return (await listProfiles()).find((p) => p.id === id);
  };
  const profileAgents = async (id) => { await getProfile(id); return (await q("SELECT id, display_name, hostname, state FROM monitor_agents WHERE profile_id = $1 ORDER BY lower(coalesce(display_name, hostname))", [id])).rows.map((a) => ({ id: a.id, name: a.display_name || a.hostname, state: a.state })); };

  // ---- companies (own to this module: name + responsible; no link with clients or users) ----------------------------------------
  const companyRow = async (id) => {
    if (!UUID.test(String(id))) throw new MonitorError('Empresa não encontrada.', 'MONITOR_COMPANY_NOT_FOUND', 404);
    const row = (await q('SELECT * FROM monitor_companies WHERE id = $1', [id])).rows[0];
    if (!row) throw new MonitorError('Empresa não encontrada.', 'MONITOR_COMPANY_NOT_FOUND', 404);
    return row;
  };
  const companyInput = (input) => { try { return companyInputRaw(input); } catch (error) { if (error instanceof mesh.MeshError) throw new MonitorError(error.message, error.code, error.statusCode); throw error; } };
  const companyInputRaw = (input) => ({
    name: text(input?.name, 120, { required: true, label: 'Nome da empresa' }),
    responsible: text(input?.responsible, 120, { label: 'Responsável' }),
    remote_install_url: input?.remote_install_url === undefined ? undefined : mesh.installUrl(input.remote_install_url) // undefined keeps what is saved
  });
  const companyNameTaken = async (name, exceptId = null) => (await q('SELECT 1 FROM monitor_companies WHERE lower(name) = lower($1) AND ($2::uuid IS NULL OR id <> $2)', [name, exceptId])).rows.length > 0;
  const publicCompany = (c) => ({ id: c.id, name: c.name, responsible: c.responsible, remote_install_url: c.remote_install_url || null, agents: c.agents ?? 0, active_links: c.active_links ?? 0, created_at: c.created_at });
  const listCompanies = async () => (await q(`SELECT c.*, (SELECT COUNT(*) FROM monitor_agents a WHERE a.company_id = c.id)::int AS agents,
      (SELECT COUNT(*) FROM monitor_enrollment_invites i WHERE i.company_id = c.id AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > $1)::int AS active_links
      FROM monitor_companies c ORDER BY lower(c.name)`, [nowDate()])).rows.map(publicCompany);
  const createCompany = async (input) => {
    const data = companyInput(input);
    if (await companyNameTaken(data.name)) throw new MonitorError('Já existe uma empresa com esse nome.', 'MONITOR_COMPANY_EXISTS', 409);
    const row = (await q('INSERT INTO monitor_companies (name, responsible, remote_install_url) VALUES ($1, $2, $3) RETURNING *', [data.name, data.responsible, data.remote_install_url ?? null])).rows[0];
    return publicCompany(row);
  };
  const updateCompany = async (id, input) => {
    await companyRow(id);
    const data = companyInput(input);
    if (await companyNameTaken(data.name, id)) throw new MonitorError('Já existe uma empresa com esse nome.', 'MONITOR_COMPANY_EXISTS', 409);
    const row = (await q('UPDATE monitor_companies SET name = $2, responsible = $3, remote_install_url = CASE WHEN $4::boolean THEN $5 ELSE remote_install_url END, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *', [id, data.name, data.responsible, data.remote_install_url !== undefined, data.remote_install_url ?? null])).rows[0];
    return publicCompany(row);
  };
  const removeCompany = async (id) => {
    await companyRow(id);
    if ((await q('SELECT 1 FROM monitor_agents WHERE company_id = $1 LIMIT 1', [id])).rows.length) throw new MonitorError('Há equipamentos desta empresa. Transfira ou remova os equipamentos antes.', 'MONITOR_COMPANY_IN_USE', 409);
    await q('DELETE FROM monitor_companies WHERE id = $1', [id]); // its links go with it (ON DELETE CASCADE)
    return { removed: true };
  };

  // ---- invites and the enrolment window ----------------------------------------------------------------------------------------
  // An invite is also the "install link": one that names a company (and unit/profile) makes every machine that enrols with it
  // arrive already linked, so the person installing types nothing. It can serve several machines (max_uses) and is revocable.
  const createInvite = async (input = {}, actorId = null) => {
    const { label, ttl_minutes: ttl } = input;
    const minutes = ttl === undefined ? 24 * 60 : ttl;
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > INVITE_MAX_MINUTES) throw new MonitorError('A validade do convite deve ficar entre 5 minutos e 30 dias.', 'MONITOR_INVITE_TTL');
    const maxUses = input.max_uses === undefined ? 1 : input.max_uses;
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > INVITE_MAX_USES) throw new MonitorError(`Informe de 1 a ${INVITE_MAX_USES} usos.`, 'MONITOR_INVITE_USES');
    const autoApprove = input.auto_approve === undefined ? false : input.auto_approve;
    if (typeof autoApprove !== 'boolean') throw new MonitorError('Informe se a aprovação é automática.', 'MONITOR_FIELD_INVALID');
    const companyId = await requireCompany(input.company_id);
    if (!companyId && (autoApprove || (input.unit !== undefined && input.unit !== null && input.unit !== ''))) throw new MonitorError('Escolha a empresa para usar unidade ou aprovação automática.', 'MONITOR_INVITE_COMPANY');
    const profileId = input.profile_id ? (await requireActiveProfile(input.profile_id)).id : null;
    const token = agentCrypto.generateInviteToken();
    const row = (await q(`INSERT INTO monitor_enrollment_invites (token_hash, label, expires_at, created_by, company_id, unit, profile_id, max_uses, auto_approve)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, expires_at`,
      [agentCrypto.hashInviteToken(token), text(label, 120, { label: 'Descrição' }), new Date(now() + minutes * 60000), actorId, companyId, text(input.unit, 120, { label: 'Unidade' }), profileId, maxUses, autoApprove])).rows[0];
    return { id: row.id, token, expires_at: row.expires_at }; // the only time the token exists in clear text
  };
  const inviteStatus = (i) => (i.revoked_at ? 'revoked' : i.used_at ? 'used' : new Date(i.expires_at).getTime() <= now() ? 'expired' : 'active');
  const listInvites = async () => (await q(`SELECT i.id, i.label, i.expires_at, i.used_at, i.revoked_at, i.created_at, i.used_by_agent, i.company_id, i.unit, i.profile_id, i.max_uses, i.uses, i.auto_approve,
      c.name AS company_name, p.name AS profile_name
      FROM monitor_enrollment_invites i LEFT JOIN monitor_companies c ON c.id = i.company_id LEFT JOIN monitor_profiles p ON p.id = i.profile_id
      ORDER BY i.created_at DESC LIMIT 100`)).rows.map((i) => ({ ...i, status: inviteStatus(i) }));
  // What the public install page may learn from a link: only what the person installing needs. Never the responsible, the profile or any id.
  const installInfo = async (token) => {
    const gone = () => new MonitorError('Link inválido, expirado ou esgotado.', 'MONITOR_INVITE_INVALID', 404);
    if (!agentCrypto.looksLikeInviteToken(token)) throw gone();
    const row = (await q(`SELECT i.expires_at, i.used_at, i.revoked_at, i.max_uses, i.uses, i.unit, c.name AS company_name
      FROM monitor_enrollment_invites i LEFT JOIN monitor_companies c ON c.id = i.company_id WHERE i.token_hash = $1`, [agentCrypto.hashInviteToken(token)])).rows[0];
    if (!row || inviteStatus(row) !== 'active') throw gone();
    return { company_name: row.company_name || null, unit: row.unit || null, expires_at: row.expires_at, uses_left: row.max_uses - row.uses };
  };
  const revokeInvite = async (id) => {
    if (!UUID.test(String(id))) throw new MonitorError('Convite não encontrado.', 'MONITOR_INVITE_NOT_FOUND', 404);
    const row = (await q('UPDATE monitor_enrollment_invites SET revoked_at = CURRENT_TIMESTAMP WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL RETURNING id', [id])).rows[0];
    if (!row) throw new MonitorError('Convite não encontrado ou já utilizado.', 'MONITOR_INVITE_NOT_FOUND', 404);
    return { revoked: true };
  };
  const windowStatus = async () => {
    const row = (await q('SELECT window_open_until, window_remaining FROM monitor_settings WHERE id = 1')).rows[0];
    const open = Boolean(row?.window_open_until) && new Date(row.window_open_until).getTime() > now() && row.window_remaining > 0;
    return { open, open_until: open ? row.window_open_until : null, remaining: open ? row.window_remaining : 0 };
  };
  const openWindow = async ({ minutes, max } = {}) => {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > WINDOW_MAX_MINUTES) throw new MonitorError(`A janela deve durar de 1 a ${WINDOW_MAX_MINUTES} minutos.`, 'MONITOR_WINDOW_INVALID');
    if (!Number.isInteger(max) || max < 1 || max > WINDOW_MAX_ENROLLMENTS) throw new MonitorError(`Informe de 1 a ${WINDOW_MAX_ENROLLMENTS} inscrições.`, 'MONITOR_WINDOW_INVALID');
    await instanceKey();
    await q('UPDATE monitor_settings SET window_open_until = $1, window_remaining = $2, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [new Date(now() + minutes * 60000), max]);
    return windowStatus();
  };
  const closeWindow = async () => { await q('UPDATE monitor_settings SET window_open_until = NULL, window_remaining = 0, updated_at = CURRENT_TIMESTAMP WHERE id = 1'); return windowStatus(); };

  // ---- enrolment ---------------------------------------------------------------------------------------------------------------
  const identification = (input) => ({
    hostname: text(input?.hostname, 255, { required: true, label: 'Nome do equipamento' }),
    os: text(input?.os, 40, { label: 'Sistema operacional' }),
    os_version: text(input?.os_version, 120, { label: 'Versão do sistema' }),
    agent_version: text(input?.agent_version, 40, { label: 'Versão do agente' })
  });
  const denyEnrol = () => new MonitorError('Convite inválido, expirado ou inscrições fechadas.', 'MONITOR_ENROLL_DENIED', 403);

  // The agent proves nothing yet: it is created PENDING and receives nothing until a Super Admin approves it. Same key twice = same agent.
  const enroll = async (input, { observedIp = null } = {}) => {
    const key = agentCrypto.parsePublicKey(input?.public_key);
    if (!key) throw new MonitorError('Chave pública inválida.', 'MONITOR_KEY_INVALID');
    const ident = identification(input);
    const existing = (await q('SELECT id, state FROM monitor_agents WHERE key_fingerprint = $1', [key.fingerprint])).rows[0];
    if (existing) return { agent_id: existing.id, state: existing.state };
    if ((await q("SELECT COUNT(*)::int AS n FROM monitor_agents WHERE state = 'pending'")).rows[0].n >= MAX_PENDING) throw new MonitorError('Há equipamentos demais aguardando aprovação. Tente mais tarde.', 'MONITOR_TOO_MANY_PENDING', 429);
    const agentId = crypto.randomUUID();
    let inviteId = null; let viaWindow = false; let bound = null;
    if (input?.invite !== undefined && input?.invite !== null && input?.invite !== '') {
      if (!agentCrypto.looksLikeInviteToken(input.invite)) throw denyEnrol();
      const claimed = (await q(`UPDATE monitor_enrollment_invites SET uses = uses + 1, used_at = CASE WHEN uses + 1 >= max_uses THEN $2::timestamptz ELSE used_at END, used_by_agent = $3
        WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2 RETURNING id, company_id, unit, profile_id, auto_approve`, [agentCrypto.hashInviteToken(input.invite), nowDate(), agentId])).rows[0];
      if (!claimed) throw denyEnrol();
      inviteId = claimed.id; bound = claimed;
    } else {
      const claimed = (await q(`UPDATE monitor_settings SET window_remaining = window_remaining - 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = 1 AND window_open_until > $1 AND window_remaining > 0 RETURNING window_remaining`, [nowDate()])).rows[0];
      if (!claimed) throw denyEnrol();
      viaWindow = true;
    }
    try {
      // An invite that names a company/unit/profile makes the machine arrive already linked (still pending unless the invite auto-approves).
      await q(`INSERT INTO monitor_agents (id, public_key, key_fingerprint, hostname, os, os_version, agent_version, state, observed_ip, enrolled_via, last_seen_at, company_id, unit, profile_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13)`,
      [agentId, input.public_key, key.fingerprint, ident.hostname, ident.os, ident.os_version, ident.agent_version, observedIp, inviteId, nowDate(), bound?.company_id || null, bound?.unit || null, bound?.profile_id || null]);
    } catch (error) {
      // Give the credential back: a failed enrolment must not burn an invite or a window slot.
      if (inviteId) await q('UPDATE monitor_enrollment_invites SET uses = GREATEST(uses - 1, 0), used_at = NULL, used_by_agent = NULL WHERE id = $1', [inviteId]);
      if (viaWindow) await q('UPDATE monitor_settings SET window_remaining = window_remaining + 1 WHERE id = 1');
      // Same key enrolled concurrently: answer like the idempotent path.
      const again = (await q('SELECT id, state FROM monitor_agents WHERE key_fingerprint = $1', [key.fingerprint])).rows[0];
      if (again) return { agent_id: again.id, state: again.state };
      throw error;
    }
    await event(agentId, 'enrolled', { companyId: bound?.company_id || null, detail: { via: inviteId ? 'invite' : 'window', hostname: ident.hostname, os: ident.os } });
    if (bound?.auto_approve && bound.company_id) { // the Super Admin chose this when creating the link
      await approve(agentId, { company_id: bound.company_id, unit: bound.unit, profile_id: bound.profile_id }, null, { auto: true });
      return { agent_id: agentId, state: 'approved' };
    }
    // `notify` is for the server only (the route strips it before answering the agent): it feeds the bell of the Super Admins.
    const company = bound?.company_id ? (await q('SELECT name FROM monitor_companies WHERE id = $1', [bound.company_id])).rows[0] : null;
    return { agent_id: agentId, state: 'pending', notify: { hostname: ident.hostname, company_name: company?.name || null } };
  };

  // ---- signed requests ---------------------------------------------------------------------------------------------------------
  const unauthorized = () => new MonitorError('Requisição do agente não autorizada.', 'MONITOR_AGENT_UNAUTHORIZED', 401);
  // Order: format, clock, agent, signature, and only THEN the nonce (so unauthenticated callers cannot fill the nonce table).
  const authenticate = async ({ agentId, timestamp, nonce, signature, method, path, rawBody }) => {
    if (!UUID.test(String(agentId || '')) || !agentCrypto.NONCE_PATTERN.test(String(nonce || '')) || !agentCrypto.timestampInWindow(timestamp, now())) throw unauthorized();
    const agent = (await q('SELECT * FROM monitor_agents WHERE id = $1', [agentId])).rows[0];
    if (!agent) throw unauthorized();
    const key = agentCrypto.parsePublicKey(agent.public_key);
    if (!key || !agentCrypto.verifySignature(key.key, agentCrypto.canonicalRequest({ method, path, timestamp, nonce, body: rawBody }), signature)) throw unauthorized();
    const fresh = (await q('INSERT INTO monitor_agent_nonces (agent_id, nonce, seen_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING nonce', [agent.id, nonce, nowDate()])).rows[0];
    if (!fresh) throw unauthorized();
    if (Math.random() < 0.02) await q('DELETE FROM monitor_agent_nonces WHERE seen_at < $1', [new Date(now() - NONCE_RETENTION_MS)]);
    if (agent.state === 'revoked' || agent.state === 'rejected') throw new MonitorError('Identidade do agente revogada.', 'MONITOR_AGENT_REVOKED', 403, { agentState: agent.state });
    return agent;
  };

  // ---- heartbeat ---------------------------------------------------------------------------------------------------------------
  const listOfIps = (value) => {
    if (value === undefined) return null;
    if (!Array.isArray(value) || value.length > 16 || !value.every((ip) => typeof ip === 'string' && net.isIP(ip))) throw new MonitorError('Lista de IPs inválida.', 'MONITOR_FIELD_INVALID');
    return [...new Set(value)].sort();
  };
  const heartbeat = async (agent, input, { observedIp = null } = {}) => {
    const ident = identification({ hostname: input?.hostname ?? agent.hostname, os: input?.os ?? agent.os, os_version: input?.os_version ?? agent.os_version, agent_version: input?.agent_version ?? agent.agent_version });
    const seq = input?.seq;
    if (!Number.isSafeInteger(seq) || seq < 0) throw new MonitorError('Sequência inválida.', 'MONITOR_FIELD_INVALID');
    const bootId = text(input?.boot_id, 64, { label: 'Identificador de boot' });
    // The sequence only ever grows. A valid signature with a sequence that went BACK means two machines use one identity (a cloned VM) or a restore:
    // suspend it and let a person decide, instead of letting both feed the same record.
    if (seq <= Number(agent.last_seq)) {
      if (agent.state === 'approved' && !agent.duplicate_flag) {
        await q("UPDATE monitor_agents SET duplicate_flag = TRUE, state = 'suspended', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [agent.id]);
        await event(agent.id, 'duplicate_identity', { companyId: agent.company_id, detail: { last_seq: Number(agent.last_seq), seen_seq: seq } });
      }
      return { state: 'suspended', desired_revision: agent.config_revision, duplicate: true };
    }
    const approved = agent.state === 'approved';
    const patch = { hostname: ident.hostname, os: ident.os, os_version: ident.os_version, agent_version: ident.agent_version };
    if (approved && patch.hostname !== agent.hostname) await event(agent.id, 'hostname_changed', { companyId: agent.company_id, detail: { from: agent.hostname, to: patch.hostname } });
    // Before approval only the minimum identification and presence is kept: no IPs, no apply state.
    let ips = agent.local_ips || [];
    if (approved) {
      const reported = listOfIps(input?.local_ips);
      if (reported && JSON.stringify(reported) !== JSON.stringify([...(agent.local_ips || [])].sort())) { ips = reported; await event(agent.id, 'ip_changed', { companyId: agent.company_id, detail: { from: agent.local_ips || [], to: reported } }); }
    }
    let applied = agent.applied_revision; let applyState = agent.apply_state; let applyError = agent.apply_error;
    if (approved) {
      const reportedRevision = input?.applied_revision;
      if (reportedRevision !== undefined) {
        if (!Number.isInteger(reportedRevision) || reportedRevision < 0 || reportedRevision > agent.config_revision) throw new MonitorError('Revisão informada inválida.', 'MONITOR_FIELD_INVALID');
        applied = reportedRevision;
      }
      if (input?.apply_state !== undefined) {
        if (!APPLY_STATES.includes(input.apply_state)) throw new MonitorError('Estado de aplicação inválido.', 'MONITOR_FIELD_INVALID');
        applyState = input.apply_state; applyError = applyState === 'rejected' || applyState === 'failed' ? text(input.apply_error, 255, { label: 'Motivo' }) : null;
      } else if (applied === agent.config_revision) { applyState = 'applied'; applyError = null; }
      else if (applyState === 'applied') applyState = 'waiting';
      if (applied !== agent.applied_revision) await event(agent.id, 'config_applied', { companyId: agent.company_id, detail: { revision: applied } });
    }
    const previousBoot = agent.boot_id;
    await q(`UPDATE monitor_agents SET hostname = $2, os = $3, os_version = $4, agent_version = $5, local_ips = $6::jsonb, observed_ip = $7, boot_id = $8,
        last_seq = $9, last_seen_at = $10, applied_revision = $11, apply_state = $12, apply_error = $13, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [agent.id, patch.hostname, patch.os, patch.os_version, patch.agent_version, JSON.stringify(ips), observedIp, bootId, seq, nowDate(), applied, applyState, applyError]);
    if (approved && bootId && previousBoot && previousBoot !== bootId) await event(agent.id, 'reboot_detected', { companyId: agent.company_id });
    if (approved && patch.agent_version && patch.agent_version !== agent.agent_version) await event(agent.id, 'version_changed', { companyId: agent.company_id, detail: { from: agent.agent_version, to: patch.agent_version } });
    const reply = { state: agent.state, server_time: nowDate().toISOString() };
    if (agent.state === 'suspended') return reply;
    if (!approved) return reply; // pending: no configuration, no other agent's data, nothing
    reply.desired_revision = agent.config_revision;
    if (applied !== agent.config_revision) {
      const profile = agent.profile_id ? (await q('SELECT settings FROM monitor_profiles WHERE id = $1', [agent.profile_id])).rows[0] : null;
      const settings = effectiveSettings(profile?.settings || {}, agent.overrides || {});
      reply.config = { revision: agent.config_revision, settings, signature: await signConfig(agent.id, agent.config_revision, settings) };
    }
    return reply;
  };

  // ---- administration ----------------------------------------------------------------------------------------------------------
  const getAgentRow = async (id) => {
    if (!UUID.test(String(id))) throw new MonitorError('Agente não encontrado.', 'MONITOR_AGENT_NOT_FOUND', 404);
    const row = (await q(`${AGENT_SELECT} WHERE a.id = $1`, [id])).rows[0];
    if (!row) throw new MonitorError('Agente não encontrado.', 'MONITOR_AGENT_NOT_FOUND', 404);
    return row;
  };
  const onlineSeconds = (row) => Math.max(90, 3 * Number(row.heartbeat_interval || 30));
  const withPresence = (row) => {
    const seen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
    return publicAgent(row, { online: row.state === 'approved' && seen > 0 && now() - seen <= onlineSeconds(row) * 1000 });
  };
  const FILTERS = {
    all: '', pending: "AND a.state = 'pending'", unlinked: "AND a.state IN ('approved','suspended') AND a.company_id IS NULL",
    suspended: "AND a.state = 'suspended'", revoked: "AND a.state IN ('revoked','rejected')",
    online: "AND a.state = 'approved' AND a.last_seen_at > $1", offline: "AND a.state = 'approved' AND (a.last_seen_at IS NULL OR a.last_seen_at <= $1)"
  };
  const listAgents = async ({ filter = 'all', search = '', page = 1, page_size: pageSize = 20 } = {}) => {
    if (!Object.prototype.hasOwnProperty.call(FILTERS, filter)) throw new MonitorError('Filtro inválido.', 'MONITOR_FILTER_INVALID');
    const size = PAGE_SIZES.includes(Number(pageSize)) ? Number(pageSize) : 20;
    const current = Math.max(1, Number.parseInt(page, 10) || 1);
    const needle = String(search || '').trim().slice(0, 80).toLowerCase();
    const params = [new Date(now() - 90 * 1000), needle ? `%${needle.replace(/[\\%_]/g, '\\$&')}%` : null];
    const where = `WHERE $1::timestamptz IS NOT NULL ${FILTERS[filter]} AND ($2::text IS NULL OR lower(coalesce(a.display_name,'')) LIKE $2 OR lower(coalesce(a.hostname,'')) LIKE $2 OR lower(coalesce(c.name,'')) LIKE $2
      OR lower(coalesce(a.unit,'')) LIKE $2 OR lower(coalesce(a.observed_ip,'')) LIKE $2 OR lower(a.local_ips::text) LIKE $2)`;
    const total = (await q(`SELECT COUNT(*)::int AS n FROM monitor_agents a LEFT JOIN monitor_companies c ON c.id = a.company_id ${where}`, params)).rows[0].n;
    const rows = (await q(`${AGENT_SELECT} ${where} ORDER BY (a.state = 'pending') DESC, lower(coalesce(a.display_name, a.hostname)) LIMIT ${size} OFFSET ${(current - 1) * size}`, params)).rows;
    const counts = (await q("SELECT state, COUNT(*)::int AS n FROM monitor_agents GROUP BY state")).rows.reduce((acc, r) => ({ ...acc, [r.state]: r.n }), {});
    return { agents: rows.map(withPresence), total, page: current, page_size: size, counts };
  };
  const getAgent = async (id) => {
    const row = await getAgentRow(id);
    const events = (await q('SELECT id, kind, company_id, actor_id, detail, created_at FROM monitor_agent_events WHERE agent_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100', [row.id])).rows;
    const profile = row.profile_id ? (await q('SELECT settings FROM monitor_profiles WHERE id = $1', [row.profile_id])).rows[0] : null;
    return { ...withPresence(row), overrides: row.overrides, effective_config: row.state === 'approved' || row.state === 'suspended' ? effectiveSettings(profile?.settings || {}, row.overrides) : null, events };
  };
  const requireCompany = async (companyId) => {
    if (companyId === null || companyId === undefined || companyId === '') return null;
    if (!UUID.test(String(companyId)) || !(await q('SELECT 1 FROM monitor_companies WHERE id = $1', [companyId])).rows.length) throw new MonitorError('Empresa não encontrada.', 'MONITOR_COMPANY_NOT_FOUND', 404);
    return companyId;
  };
  const requireActiveProfile = async (profileId) => {
    await ensureBuiltinProfiles();
    const row = profileId ? await getProfile(profileId) : (await q("SELECT * FROM monitor_profiles WHERE slug = 'padrao'")).rows[0];
    if (!row.active) throw new MonitorError('O perfil escolhido está desativado.', 'MONITOR_PROFILE_INACTIVE', 409);
    return row;
  };
  const approve = async (id, input = {}, actorId = null, { auto = false } = {}) => {
    const agent = await getAgentRow(id);
    if (agent.state !== 'pending') throw new MonitorError('Somente equipamentos aguardando aprovação podem ser aprovados.', 'MONITOR_AGENT_STATE', 409);
    // What a link already decided stays unless the Super Admin chooses otherwise.
    const companyId = await requireCompany(input.company_id === undefined ? agent.company_id : input.company_id);
    const profile = await requireActiveProfile(input.profile_id || agent.profile_id);
    const unit = input.unit === undefined ? agent.unit : text(input.unit, 120, { label: 'Unidade' });
    const claimed = (await q(`UPDATE monitor_agents SET state = 'approved', display_name = $2, company_id = $3, unit = $4, profile_id = $5, config_revision = 1, applied_revision = 0,
        apply_state = 'waiting', approved_at = $6, approved_by = $7, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND state = 'pending' RETURNING id`,
      [id, text(input.display_name, 120, { label: 'Nome' }), companyId, unit, profile.id, nowDate(), actorId])).rows[0];
    if (!claimed) throw new MonitorError('Este equipamento já foi decidido por outra pessoa.', 'MONITOR_AGENT_STATE', 409);
    await event(id, 'approved', { companyId, actorId, detail: { profile: profile.name, ...(auto ? { auto: true } : {}) } });
    return getAgent(id);
  };
  const reject = async (id, actorId = null) => {
    const agent = await getAgentRow(id);
    const claimed = (await q("UPDATE monitor_agents SET state = 'rejected', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND state = 'pending' RETURNING id", [id])).rows[0];
    if (!claimed) throw new MonitorError('Somente equipamentos aguardando aprovação podem ser recusados.', 'MONITOR_AGENT_STATE', 409);
    await event(id, 'rejected', { companyId: agent.company_id, actorId });
    return getAgent(id);
  };
  const transition = async (id, from, to, kind, actorId, { clearDuplicate = false } = {}) => {
    const agent = await getAgentRow(id);
    const claimed = (await q(`UPDATE monitor_agents SET state = $3, ${clearDuplicate ? 'duplicate_flag = FALSE,' : ''} updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND state = ANY($2::text[]) RETURNING id`, [id, from, to])).rows[0];
    if (!claimed) throw new MonitorError('Esta ação não é possível no estado atual do agente.', 'MONITOR_AGENT_STATE', 409);
    await event(id, kind, { companyId: agent.company_id, actorId });
    return getAgent(id);
  };
  const suspend = (id, actorId) => transition(id, ['approved'], 'suspended', 'suspended', actorId);
  const resume = async (id, actorId) => {
    const agent = await getAgentRow(id);
    // A duplicate-identity suspension is only lifted knowingly: the sequence restarts from what the agent reports next.
    if (agent.duplicate_flag) await q('UPDATE monitor_agents SET last_seq = 0 WHERE id = $1', [id]);
    return transition(id, ['suspended'], 'approved', 'resumed', actorId, { clearDuplicate: true });
  };
  const revoke = (id, actorId) => transition(id, ['approved', 'suspended', 'pending'], 'revoked', 'revoked', actorId);
  const rename = async (id, name, actorId) => {
    const agent = await getAgentRow(id);
    const display = text(name, 120, { label: 'Nome' });
    await q('UPDATE monitor_agents SET display_name = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, display]);
    await event(id, 'renamed', { companyId: agent.company_id, actorId, detail: { from: agent.display_name, to: display } });
    return getAgent(id);
  };
  const link = async (id, input = {}, actorId = null) => {
    const agent = await getAgentRow(id);
    if (!['approved', 'suspended'].includes(agent.state)) throw new MonitorError('Aprove o agente antes de vinculá-lo.', 'MONITOR_AGENT_STATE', 409);
    const companyId = input.company_id === undefined ? agent.company_id : await requireCompany(input.company_id);
    const unit = input.unit === undefined ? agent.unit : text(input.unit, 120, { label: 'Unidade' });
    await q('UPDATE monitor_agents SET company_id = $2, unit = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, companyId, unit]);
    // The transfer is written with BOTH customers: the history that already exists keeps pointing at the old one.
    await event(id, companyId === agent.company_id ? 'unit_changed' : 'transferred', { companyId, actorId, detail: { from_company: agent.company_id, to_company: companyId, from_unit: agent.unit, to_unit: unit } });
    return getAgent(id);
  };
  const setProfile = async (id, profileId, actorId) => {
    const agent = await getAgentRow(id);
    if (!['approved', 'suspended'].includes(agent.state)) throw new MonitorError('Aprove o agente antes de alterar o perfil.', 'MONITOR_AGENT_STATE', 409);
    const profile = await requireActiveProfile(profileId);
    effectiveSettings(profile.settings, agent.overrides);
    await q("UPDATE monitor_agents SET profile_id = $2, config_revision = config_revision + 1, apply_state = 'waiting', apply_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [id, profile.id]);
    await event(id, 'profile_changed', { companyId: agent.company_id, actorId, detail: { profile: profile.name } });
    return getAgent(id);
  };
  const setOverrides = async (id, overrides, actorId) => {
    const agent = await getAgentRow(id);
    if (!['approved', 'suspended'].includes(agent.state)) throw new MonitorError('Aprove o agente antes de configurá-lo.', 'MONITOR_AGENT_STATE', 409);
    const clean = validateSettings(overrides ?? {});
    const profile = agent.profile_id ? (await q('SELECT settings FROM monitor_profiles WHERE id = $1', [agent.profile_id])).rows[0] : null;
    effectiveSettings(profile?.settings || {}, clean);
    await q("UPDATE monitor_agents SET overrides = $2::jsonb, config_revision = config_revision + 1, apply_state = 'waiting', apply_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [id, JSON.stringify(clean)]);
    await event(id, 'config_changed', { companyId: agent.company_id, actorId, detail: { keys: Object.keys(clean) } });
    return getAgent(id);
  };
  // Mass change: previewed first (how many agents, how many would be refused) and applied only with confirmation of the same set.
  const bulkProfile = async ({ profile_id: profileId, agent_ids: ids, confirm = false } = {}, actorId = null) => {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every((v) => UUID.test(String(v)))) throw new MonitorError('Selecione de 1 a 500 agentes.', 'MONITOR_BULK_INVALID');
    const profile = await requireActiveProfile(profileId);
    const rows = (await q("SELECT id, overrides, state, profile_id FROM monitor_agents WHERE id = ANY($1::uuid[])", [[...new Set(ids)]])).rows;
    const eligible = []; const refused = [];
    for (const row of rows) {
      if (!['approved', 'suspended'].includes(row.state)) { refused.push({ id: row.id, reason: 'estado' }); continue; }
      try { effectiveSettings(profile.settings, row.overrides); eligible.push(row); } catch { refused.push({ id: row.id, reason: 'configuração incompatível' }); }
    }
    const impact = { profile: profile.name, eligible: eligible.length, refused, unchanged: eligible.filter((r) => r.profile_id === profile.id).length };
    if (confirm !== true) return { applied: false, impact };
    const toChange = eligible.filter((r) => r.profile_id !== profile.id).map((r) => r.id);
    if (toChange.length) {
      await q("UPDATE monitor_agents SET profile_id = $2, config_revision = config_revision + 1, apply_state = 'waiting', apply_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ANY($1::uuid[])", [toChange, profile.id]);
      for (const agentId of toChange) await event(agentId, 'profile_changed', { actorId, detail: { profile: profile.name, bulk: true } });
    }
    return { applied: true, impact: { ...impact, changed: toChange.length } };
  };
  const removeAgent = async (id) => {
    const agent = await getAgentRow(id);
    if (!['pending', 'rejected', 'revoked'].includes(agent.state)) throw new MonitorError('Revogue ou recuse o agente antes de remover o cadastro.', 'MONITOR_AGENT_STATE', 409);
    await q('DELETE FROM monitor_agents WHERE id = $1', [id]);
    return { removed: true };
  };

  // ---- remote access link ---------------------------------------------------------------------------------------------------------
  // FullPassword never performs remote control. It keeps the machine's ID in the remote-access tool (RustDesk, CortenDesk, DWService...) and
  // a URL template; the browser builds the link. Everything is validated here so no link can carry a script or credentials.
  const REMOTE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
  const remoteId = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const v = typeof value === 'string' ? value.replace(/[\s]/g, '') : '';
    if (!REMOTE_ID.test(v)) throw new MonitorError('ID de acesso remoto inválido: use de 3 a 64 letras, números, ponto, traço ou sublinhado.', 'MONITOR_REMOTE_ID_INVALID');
    return v;
  };
  // The template is an https URL with exactly one {id}. No credentials, no fragment, no control characters, no other scheme.
  const remoteTemplate = (value) => {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    const v = String(value).trim();
    const invalid = () => new MonitorError('Modelo de URL inválido: use https, sem usuário e senha, com {id} uma única vez (ex.: https://acesso.exemplo.com/connect/{id}).', 'MONITOR_REMOTE_TEMPLATE_INVALID');
    if (v.length > 300 || /[\u0000-\u0020\u007f"'<>\\`]/.test(v) || (v.match(/\{id\}/g) || []).length !== 1 || /[{}]/.test(v.replace('{id}', ''))) throw invalid();
    let url; try { url = new URL(v.replace('{id}', 'ID')); } catch { throw invalid(); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || !url.hostname.includes('.')) throw invalid();
    return v;
  };
  const getRemoteSettings = async () => {
    const row = (await q('SELECT remote_url_template FROM monitor_settings WHERE id = 1')).rows[0];
    return { url_template: row?.remote_url_template || null };
  };
  const setRemoteSettings = async (input) => {
    const template = remoteTemplate(input?.url_template);
    await q('INSERT INTO monitor_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
    await q('UPDATE monitor_settings SET remote_url_template = $1, updated_at = CURRENT_TIMESTAMP WHERE id = 1', [template]);
    return getRemoteSettings();
  };
  const setRemote = async (id, input, actorId) => {
    const agent = await getAgentRow(id);
    if (['rejected', 'pending'].includes(agent.state)) throw new MonitorError('Aprove o agente antes de vincular o acesso remoto.', 'MONITOR_AGENT_STATE', 409);
    const value = remoteId(input?.remote_id);
    await q('UPDATE monitor_agents SET remote_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, value]);
    await event(id, 'remote_changed', { companyId: agent.company_id, actorId, detail: { set: value !== null } }); // the ID itself is not copied into the history
    return getAgent(id);
  };

  // ---- MeshCentral (remote access shown inside the panel) ---------------------------------------------------------------------------
  // The login-token key can impersonate any MeshCentral user, so it is kept encrypted and NEVER returned: only whether it is set and a short
  // fingerprint, so the admin can tell which key is configured without seeing it.
  const asMonitorError = async (fn) => {
    try { return await fn(); } catch (error) { if (error instanceof mesh.MeshError) throw new MonitorError(error.message, error.code, error.statusCode); throw error; }
  };
  const MESH_COLUMNS = 'mesh_base_url, mesh_login_key_enc, mesh_domain, mesh_user_view, mesh_user_control, mesh_token_minutes, mesh_embed';
  const meshRow = async () => (await q(`SELECT ${MESH_COLUMNS} FROM monitor_settings WHERE id = 1`)).rows[0] || {};
  const publicMesh = (row) => {
    let fingerprint = null;
    if (row.mesh_login_key_enc) { try { fingerprint = mesh.keyFingerprint(decryptConfigSecret(row.mesh_login_key_enc)); } catch { fingerprint = null; } }
    return { base_url: row.mesh_base_url || null, domain: row.mesh_domain || '', user_view: row.mesh_user_view || null, user_control: row.mesh_user_control || null,
      token_minutes: row.mesh_token_minutes || 5, embed: row.mesh_embed === true, key_configured: Boolean(row.mesh_login_key_enc), key_fingerprint: fingerprint };
  };
  const getMeshSettings = async () => publicMesh(await meshRow());
  // Partial update: only the fields that are present change. `login_key` replaces the key; `clear_key: true` removes it.
  const setMeshSettings = (input = {}) => asMonitorError(async () => {
    const current = await meshRow();
    const next = {
      mesh_base_url: input.base_url === undefined ? (current.mesh_base_url || null) : mesh.baseUrl(input.base_url),
      mesh_domain: input.domain === undefined ? (current.mesh_domain || '') : mesh.meshDomain(input.domain),
      mesh_user_view: input.user_view === undefined ? (current.mesh_user_view || null) : mesh.meshUser(input.user_view, 'Usuário de visualização'),
      mesh_user_control: input.user_control === undefined ? (current.mesh_user_control || null) : mesh.meshUser(input.user_control, 'Usuário de controle'),
      mesh_token_minutes: input.token_minutes === undefined ? (current.mesh_token_minutes || 5) : mesh.tokenMinutes(input.token_minutes),
      mesh_embed: input.embed === undefined ? current.mesh_embed === true : input.embed === true
    };
    if (input.embed !== undefined && typeof input.embed !== 'boolean') throw new MonitorError('Informe verdadeiro ou falso para o modo embutido.', 'MONITOR_FIELD_INVALID');
    let keyEnc = current.mesh_login_key_enc || null;
    if (input.clear_key === true) keyEnc = null;
    else if (input.login_key !== undefined && input.login_key !== null && String(input.login_key).trim() !== '') keyEnc = encryptConfigSecret(mesh.loginKey(input.login_key));
    await q('INSERT INTO monitor_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
    await q(`UPDATE monitor_settings SET mesh_base_url = $1, mesh_domain = $2, mesh_user_view = $3, mesh_user_control = $4, mesh_token_minutes = $5, mesh_embed = $6,
      mesh_login_key_enc = $7, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
    [next.mesh_base_url, next.mesh_domain, next.mesh_user_view, next.mesh_user_control, next.mesh_token_minutes, next.mesh_embed, keyEnc]);
    return getMeshSettings();
  });
  // Tells whether the configured MeshCentral answers (its /health.ashx). Never returns the response body.
  const testMesh = (options = {}) => asMonitorError(async () => {
    const row = await meshRow();
    if (!row.mesh_base_url) throw new MonitorError('Informe o endereço do MeshCentral antes de testar.', 'MONITOR_MESH_NOT_CONFIGURED', 409);
    return mesh.testConnection(row.mesh_base_url, options);
  });
  // The device's ID in MeshCentral. Only the fact that it changed goes to the history.
  const setMeshNode = (id, input, actorId) => asMonitorError(async () => {
    const agent = await getAgentRow(id);
    if (['rejected', 'pending'].includes(agent.state)) throw new MonitorError('Aprove o agente antes de vincular o acesso remoto.', 'MONITOR_AGENT_STATE', 409);
    const value = mesh.nodeId(input?.mesh_node_id);
    await q('UPDATE monitor_agents SET mesh_node_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, value]);
    await event(id, 'mesh_node_changed', { companyId: agent.company_id, actorId, detail: { set: value !== null } });
    return getAgent(id);
  });

  // Opens a remote screen: a single-use login token for ONE MeshCentral user, bound to the device. Looking only needs the view-only user;
  // anything that changes the machine (control, terminal, files) uses the control user. The URL is returned once and never stored.
  const createMeshSession = (id, input = {}, actorId = null) => asMonitorError(async () => {
    const agent = await getAgentRow(id);
    if (agent.state !== 'approved') throw new MonitorError('O equipamento precisa estar aprovado (e não suspenso) para abrir uma sessão remota.', 'MONITOR_AGENT_STATE', 409);
    const view = input?.view;
    if (!mesh.VIEWS[view]) throw new MonitorError('Tipo de sessão inválido: use desktop, terminal ou files.', 'MONITOR_MESH_VIEW_INVALID');
    const control = input?.control === true;
    if (view !== 'desktop' && !control) throw new MonitorError('Terminal e arquivos exigem o acesso com controle.', 'MONITOR_MESH_VIEW_INVALID');
    const row = await meshRow();
    const user = control ? row.mesh_user_control : row.mesh_user_view;
    if (!row.mesh_base_url || !row.mesh_login_key_enc || !user) throw new MonitorError(`Configure o MeshCentral (endereço, chave e o usuário ${control ? 'com controle' : 'de visualização'}) antes de abrir uma sessão.`, 'MONITOR_MESH_NOT_CONFIGURED', 409);
    if (!agent.mesh_node_id) throw new MonitorError('Informe o ID do dispositivo no MeshCentral antes de abrir uma sessão.', 'MONITOR_MESH_NODE_MISSING', 409);
    const minutes = row.mesh_token_minutes || 5;
    const token = mesh.loginToken({ keyHex: decryptConfigSecret(row.mesh_login_key_enc), user: mesh.userId(row.mesh_domain || '', user), minutes, now: now() });
    await event(id, 'mesh_session_opened', { companyId: agent.company_id, actorId, detail: { view, control } });
    return { url: mesh.sessionUrl({ base: row.mesh_base_url, token, node: agent.mesh_node_id, view }), embed: row.mesh_embed === true, view, control, expires_in: minutes * 60, logout_url: `${row.mesh_base_url}/logout` };
  });

  // ---- telemetry (storage and validation live in monitorTelemetry.js) --------------------------------------------------------------
  const telemetry = createTelemetry({ q, now, error: (...args) => new MonitorError(...args) });
  const ingestTelemetry = (agent, input) => telemetry.ingest(agent, input);
  const agentTelemetry = async (id, range) => {
    const row = await getAgentRow(id);
    return { agent_id: row.id, ...(await telemetry.agentSeries(row.id, range)) };
  };
  // Everything the dashboard of one company needs, in two queries: its agents (with presence) and their latest values.
  const companyOverview = async (id) => {
    const company = await companyRow(id);
    const rows = (await q(`${AGENT_SELECT} WHERE a.company_id = $1 AND a.state <> 'rejected' ORDER BY lower(coalesce(a.display_name, a.hostname))`, [company.id])).rows;
    const latest = await telemetry.latestByAgent(rows.map((r) => r.id));
    const agents = rows.map((row) => {
      const base = withPresence(row);
      const m = latest.get(row.id) || null;
      const pings = m?.ping || [];
      const num = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
      return { id: base.id, name: base.name, hostname: base.hostname, unit: base.unit, state: base.state, online: base.online, last_seen_at: base.last_seen_at, os: base.os,
        metrics: m && { collected_at: m.collected_at, cpu_pct: num(m.cpu_pct), memory_pct: num(m.memory_pct), disk_pct: num(m.disk_pct),
          loss_pct: pings.length ? num(Math.max(...pings.map((p) => Number(p.loss_pct ?? 0)))) : null,
          latency_ms: pings.filter((p) => p.latency_ms !== null).length ? num(pings.filter((p) => p.latency_ms !== null).reduce((a, p) => a + Number(p.latency_ms), 0) / pings.filter((p) => p.latency_ms !== null).length) : null,
          ping: pings.map((p) => ({ target: p.target, loss_pct: num(p.loss_pct), latency_ms: num(p.latency_ms), jitter_ms: num(p.jitter_ms) })) } };
    });
    return { company: publicCompany({ ...company, agents: agents.length, active_links: 0 }), totals: { agents: agents.length, online: agents.filter((a) => a.online).length, offline: agents.filter((a) => a.state === 'approved' && !a.online).length, pending: agents.filter((a) => a.state === 'pending').length }, agents };
  };
  const purgeTelemetry = () => telemetry.purge();

  return {
    ingestTelemetry, agentTelemetry, companyOverview, purgeTelemetry, setRemote, getRemoteSettings, setRemoteSettings, getMeshSettings, setMeshSettings, testMesh, setMeshNode, createMeshSession,
    instance, instanceKey, signConfig, ensureBuiltinProfiles, listProfiles, createProfile, updateProfile, duplicateProfile, setProfileActive, profileAgents,
    listCompanies, createCompany, updateCompany, removeCompany, installInfo,
    createInvite, listInvites, revokeInvite, windowStatus, openWindow, closeWindow, enroll, authenticate, heartbeat,
    listAgents, getAgent, approve, reject, suspend, resume, revoke, rename, link, setProfile, setOverrides, bulkProfile, removeAgent
  };
};

let shared = null;
const getService = () => { shared = shared || createService(); return shared; };

module.exports = { createService, getService, MonitorError, ConfigInvalid, STATES, PAGE_SIZES };
