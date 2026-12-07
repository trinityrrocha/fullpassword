const { getService, MonitorError } = require('../services/monitorService');
const { recordAuditEvent } = require('../services/auditService');
const { safeLogError } = require('../utils/safeLogger');

// Super Admin only (the router enforces it). Nothing returned here carries a private key, an invite token (except once, at creation) or a signature.
const fail = (res, error) => {
  if (error instanceof MonitorError || error?.code === 'MONITOR_CONFIG_INVALID') return res.status(error.statusCode || 400).json({ code: error.code, error: error.message });
  safeLogError('Falha na administração do Monitor Agent.', { name: error?.name, code: error?.code }, { includeStack: false });
  return res.status(500).json({ code: 'MONITOR_INTERNAL', error: 'Não foi possível concluir a operação.' });
};
const audit = (req, action, status, metadata) => recordAuditEvent({ user: req.user, action, status, req, metadata }).catch(() => {});

// One wrapper for every action: runs it, audits success/failure (never the payload), answers JSON.
const action = (name, run, { status = 200, meta = () => ({}) } = {}) => async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const result = await run(req, getService());
    if (name) await audit(req, name, 'success', { ...meta(req, result) });
    return res.status(status).json(result);
  } catch (error) {
    if (name) await audit(req, name, 'failed', { reason: error?.code || 'internal_error', ...meta(req, null) });
    return fail(res, error);
  }
};
const target = (req) => ({ agent: req.params.id });

module.exports = {
  overview: action(null, async (_req, s) => { const [instance, window, list] = await Promise.all([s.instance(), s.windowStatus(), s.listAgents({ page_size: 20 })]); return { instance, window, counts: list.counts }; }),
  listAgents: action(null, (req, s) => s.listAgents({ filter: req.query.filter || 'all', search: req.query.search, page: req.query.page, page_size: req.query.page_size })),
  getAgent: action(null, (req, s) => s.getAgent(req.params.id)),
  getRemoteSettings: action(null, (_req, s) => s.getRemoteSettings()),
  setRemoteSettings: action('monitor_remote_settings_changed', (req, s) => s.setRemoteSettings(req.body), { meta: (req) => ({ configured: Boolean(req.body?.url_template) }) }),
  setRemote: action('monitor_agent_remote_changed', (req, s) => s.setRemote(req.params.id, req.body, req.user.id), { meta: (req) => ({ ...target(req), set: Boolean(req.body?.remote_id) }) }),
  getMeshSettings: action(null, (_req, s) => s.getMeshSettings()),
  setMeshSettings: action('monitor_mesh_settings_changed', (req, s) => s.setMeshSettings(req.body), { meta: (req) => ({ fields: Object.keys(req.body || {}).filter((k) => ['base_url', 'login_key', 'clear_key', 'domain', 'user_view', 'user_control', 'token_minutes', 'embed'].includes(k)) }) }),
  // The answer carries a single-use login URL: never audited, never logged. The audit records who opened what, not the address.
  openMeshSession: action('monitor_mesh_session_opened', (req, s) => s.createMeshSession(req.params.id, req.body, req.user.id), { meta: (req) => ({ ...target(req), view: typeof req.body?.view === 'string' ? req.body.view.slice(0, 12) : null, control: req.body?.control === true }) }),
  testMesh: action('monitor_mesh_tested', (_req, s) => s.testMesh(), { meta: (_req, result) => ({ ok: Boolean(result?.ok) }) }),
  setMeshNode: action('monitor_agent_mesh_node_changed', (req, s) => s.setMeshNode(req.params.id, req.body, req.user.id), { meta: (req) => ({ ...target(req), set: Boolean(req.body?.mesh_node_id) }) }),
  agentTelemetry: action(null, (req, s) => s.agentTelemetry(req.params.id, req.query.range)),
  companyOverview: action(null, (req, s) => s.companyOverview(req.params.id)),
  approve: action('monitor_agent_approved', (req, s) => s.approve(req.params.id, req.body, req.user.id), { meta: (req) => ({ ...target(req), company: req.body?.company_id || null, profile: req.body?.profile_id || null }) }),
  reject: action('monitor_agent_rejected', (req, s) => s.reject(req.params.id, req.user.id), { meta: target }),
  suspend: action('monitor_agent_suspended', (req, s) => s.suspend(req.params.id, req.user.id), { meta: target }),
  resume: action('monitor_agent_resumed', (req, s) => s.resume(req.params.id, req.user.id), { meta: target }),
  revoke: action('monitor_agent_revoked', (req, s) => s.revoke(req.params.id, req.user.id), { meta: target }),
  rename: action('monitor_agent_renamed', (req, s) => s.rename(req.params.id, req.body?.name, req.user.id), { meta: target }),
  link: action('monitor_agent_linked', (req, s) => s.link(req.params.id, req.body, req.user.id), { meta: (req) => ({ ...target(req), company: req.body?.company_id ?? null }) }),
  setProfile: action('monitor_agent_profile_changed', (req, s) => s.setProfile(req.params.id, req.body?.profile_id, req.user.id), { meta: (req) => ({ ...target(req), profile: req.body?.profile_id || null }) }),
  setOverrides: action('monitor_agent_config_changed', (req, s) => s.setOverrides(req.params.id, req.body?.overrides, req.user.id), { meta: (req) => ({ ...target(req), keys: Object.keys(req.body?.overrides || {}).slice(0, 40) }) }),
  removeAgent: action('monitor_agent_removed', (req, s) => s.removeAgent(req.params.id), { meta: target }),
  bulkProfile: action('monitor_agents_bulk_profile', (req, s) => s.bulkProfile(req.body, req.user.id), { meta: (req, result) => ({ profile: req.body?.profile_id || null, applied: result?.applied === true, changed: result?.impact?.changed ?? 0 }) }),
  listCompanies: action(null, async (_req, s) => ({ companies: await s.listCompanies() })),
  createCompany: action('monitor_company_created', (req, s) => s.createCompany(req.body), { status: 201, meta: (_req, result) => ({ company: result?.id || null }) }),
  updateCompany: action('monitor_company_updated', (req, s) => s.updateCompany(req.params.id, req.body), { meta: (req) => ({ company: req.params.id }) }),
  removeCompany: action('monitor_company_removed', (req, s) => s.removeCompany(req.params.id), { meta: (req) => ({ company: req.params.id }) }),
  listInvites: action(null, async (_req, s) => ({ invites: await s.listInvites() })),
  createInvite: action('monitor_invite_created', (req, s) => s.createInvite(req.body, req.user.id), { status: 201, meta: (req, result) => ({ invite: result?.id || null, company: req.body?.company_id || null, max_uses: req.body?.max_uses ?? 1, auto_approve: req.body?.auto_approve === true }) }),
  revokeInvite: action('monitor_invite_revoked', (req, s) => s.revokeInvite(req.params.id), { meta: (req) => ({ invite: req.params.id }) }),
  getWindow: action(null, (_req, s) => s.windowStatus()),
  openWindow: action('monitor_window_opened', (req, s) => s.openWindow(req.body), { meta: (req) => ({ minutes: req.body?.minutes, max: req.body?.max }) }),
  closeWindow: action('monitor_window_closed', (_req, s) => s.closeWindow()),
  listProfiles: action(null, async (_req, s) => ({ profiles: await s.listProfiles() })),
  createProfile: action('monitor_profile_created', (req, s) => s.createProfile(req.body), { status: 201, meta: (_req, result) => ({ profile: result?.id || null }) }),
  updateProfile: action('monitor_profile_updated', (req, s) => s.updateProfile(req.params.id, req.body), { meta: (req) => ({ profile: req.params.id }) }),
  duplicateProfile: action('monitor_profile_created', (req, s) => s.duplicateProfile(req.params.id, req.body?.name), { status: 201, meta: (_req, result) => ({ profile: result?.id || null, duplicated_from: _req.params.id }) }),
  setProfileActive: action('monitor_profile_updated', (req, s) => s.setProfileActive(req.params.id, req.body?.active), { meta: (req) => ({ profile: req.params.id, active: req.body?.active }) }),
  profileAgents: action(null, async (req, s) => ({ agents: await s.profileAgents(req.params.id) }))
};
