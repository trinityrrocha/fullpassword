const { getService, MonitorError } = require('../services/monitorService');
const { recordAuditEvent } = require('../services/auditService');
const { cachedDiscovery } = require('../services/monitorInstallerRelease');
const { createInstallerStore, chooseInstaller, InstallerError } = require('../services/monitorInstallerStore');
const db = require('../config/database');
const { safeLogError } = require('../utils/safeLogger');

// Super Admin only (the router enforces it). Nothing returned here carries a private key, an invite token (except once, at creation) or a signature.
const fail = (res, error) => {
  if (error instanceof MonitorError || error instanceof InstallerError || error?.code === 'MONITOR_CONFIG_INVALID') return res.status(error.statusCode || 400).json({ code: error.code, error: error.message });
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
const installerRelease = cachedDiscovery();
const installerStore = () => createInstallerStore(db);
// What the panel offers: the newest of the published release and the files uploaded by hand, plus the uploaded list.
const installerOverview = async () => {
  const [release, uploads] = await Promise.all([installerRelease(), installerStore().list()]);
  const installer = chooseInstaller(release.installer, uploads);
  return { state: installer ? 'available' : release.state === 'unavailable' ? 'unavailable' : 'none', installer, uploads: uploads.map((u) => ({ id: u.id, version: u.version, name: u.file_name, size: u.size_bytes, sha256: u.sha256, signature_marker: u.signature_marker, uploaded_at: u.uploaded_at, uploaded_by: u.uploaded_by_name || null })), checkedAt: release.checkedAt };
};
const downloadInstaller = async (req, res) => {
  try {
    const file = await installerStore().get(req.params.id);
    if (!file) return res.status(404).json({ code: 'INSTALLER_NOT_FOUND', error: 'Instalador não encontrado.' });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${file.file_name}"`);
    res.setHeader('Content-Length', String(file.content.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).end(file.content);
  } catch (error) { return fail(res, error); }
};
const target = (req) => ({ agent: req.params.id });

module.exports = {
  overview: action(null, async (_req, s) => { const [instance, window, list] = await Promise.all([s.instance(), s.windowStatus(), s.listAgents({ page_size: 20 })]); return { instance, window, counts: list.counts }; }),
  listAgents: action(null, (req, s) => s.listAgents({ filter: req.query.filter || 'all', search: req.query.search, page: req.query.page, page_size: req.query.page_size })),
  getAgent: action(null, (req, s) => s.getAgent(req.params.id)),
  getRemoteSettings: action(null, (_req, s) => s.getRemoteSettings()),
  setRemoteSettings: action('monitor_remote_settings_changed', (req, s) => s.setRemoteSettings(req.body), { meta: (req) => ({ configured: Boolean(req.body?.url_template) }) }),
  setRemote: action('monitor_agent_remote_changed', (req, s) => s.setRemote(req.params.id, req.body, req.user.id), { meta: (req) => ({ ...target(req), set: Boolean(req.body?.remote_id) }) }),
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
  // The install string is built from the configured address of this installation, never from the request.
  createInstallCode: action('monitor_install_code_created', async (req, s) => ({ ...(await s.createInstallCode(req.body, req.user.id)), server: process.env.APP_ORIGIN || null }), { status: 201, meta: (req, result) => ({ invite: result?.id || null, company: req.body?.company_id || null }) }),
  installer: action(null, () => installerOverview()),
  uploadInstaller: action('monitor_installer_uploaded', async (req) => {
    const info = await installerStore().save({ buffer: req.file?.buffer, version: req.body?.version, fileName: req.file?.originalname }, req.user.id);
    return { id: info.id, version: info.version, size: info.size_bytes, sha256: info.sha256, signature_marker: info.signature_marker };
  }, { status: 201, meta: (_req, result) => ({ version: result?.version || null, sha256: result?.sha256 || null, size: result?.size || null }) }),
  removeInstaller: action('monitor_installer_removed', async (req) => { await installerStore().remove(req.params.id); return { ok: true }; }, { meta: (req) => ({ installer: req.params.id }) }),
  downloadInstaller,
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
