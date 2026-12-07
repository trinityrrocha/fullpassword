import axios from 'axios';
import api from './api';

// Thin wrappers over the Monitoring admin API (Super Admin only). The server validates and audits everything.
const enc = encodeURIComponent;
export const getMonitorOverview = async () => (await api.get('/monitor/overview')).data;
export const listMonitorAgents = async (params) => (await api.get('/monitor/agents', { params })).data;
export const getMonitorAgent = async (id) => (await api.get(`/monitor/agents/${enc(id)}`)).data;
export const approveMonitorAgent = async (id, payload) => (await api.post(`/monitor/agents/${enc(id)}/approve`, payload)).data;
export const monitorAgentAction = async (id, action) => (await api.post(`/monitor/agents/${enc(id)}/${action}`, {})).data;
export const renameMonitorAgent = async (id, name) => (await api.put(`/monitor/agents/${enc(id)}/name`, { name })).data;
export const linkMonitorAgent = async (id, payload) => (await api.put(`/monitor/agents/${enc(id)}/link`, payload)).data;
export const setMonitorAgentProfile = async (id, profileId) => (await api.put(`/monitor/agents/${enc(id)}/profile`, { profile_id: profileId })).data;
export const setMonitorAgentOverrides = async (id, overrides) => (await api.put(`/monitor/agents/${enc(id)}/overrides`, { overrides })).data;
export const removeMonitorAgent = async (id) => (await api.delete(`/monitor/agents/${enc(id)}`)).data;
export const bulkMonitorProfile = async (payload) => (await api.post('/monitor/agents/bulk-profile', payload)).data;
export const listMonitorInvites = async () => (await api.get('/monitor/invites')).data.invites || [];
export const createMonitorInvite = async (payload) => (await api.post('/monitor/invites', payload)).data;
export const revokeMonitorInvite = async (id) => (await api.delete(`/monitor/invites/${enc(id)}`)).data;
export const getMonitorWindow = async () => (await api.get('/monitor/window')).data;
export const openMonitorWindow = async (payload) => (await api.post('/monitor/window', payload)).data;
export const closeMonitorWindow = async () => (await api.delete('/monitor/window')).data;
export const listMonitorProfiles = async () => (await api.get('/monitor/profiles')).data.profiles || [];
export const createMonitorProfile = async (payload) => (await api.post('/monitor/profiles', payload)).data;
export const updateMonitorProfile = async (id, payload) => (await api.put(`/monitor/profiles/${enc(id)}`, payload)).data;
export const duplicateMonitorProfile = async (id, name) => (await api.post(`/monitor/profiles/${enc(id)}/duplicate`, { name })).data;
export const setMonitorProfileActive = async (id, active) => (await api.put(`/monitor/profiles/${enc(id)}/active`, { active })).data;
export const listMonitorProfileAgents = async (id) => (await api.get(`/monitor/profiles/${enc(id)}/agents`)).data.agents || [];
export const listMonitorCompanies = async () => (await api.get('/monitor/companies')).data.companies || [];
export const createMonitorCompany = async (payload) => (await api.post('/monitor/companies', payload)).data;
export const updateMonitorCompany = async (id, payload) => (await api.put(`/monitor/companies/${enc(id)}`, payload)).data;
export const removeMonitorCompany = async (id) => (await api.delete(`/monitor/companies/${enc(id)}`)).data;
// Public (no session, no CSRF): used by the install page of a shared link. A plain client is used on purpose so the app's
// interceptors (CSRF, session redirects) never run for a visitor without an account. The token travels in the body.
export const getInstallInfo = async (token) => (await axios.post(`${api.defaults.baseURL}/monitor/agent/install-info`, { token }, { withCredentials: false })).data;
export const getMonitorAgentTelemetry = async (id, range) => (await api.get(`/monitor/agents/${enc(id)}/telemetry`, { params: { range } })).data;
export const getMonitorCompanyOverview = async (id) => (await api.get(`/monitor/companies/${enc(id)}/overview`)).data;
export const setMonitorAgentRemote = async (id, remoteId) => (await api.put(`/monitor/agents/${enc(id)}/remote`, { remote_id: remoteId })).data;
export const getMonitorRemoteSettings = async () => (await api.get('/monitor/remote-settings')).data;
export const saveMonitorRemoteSettings = async (urlTemplate) => (await api.put('/monitor/remote-settings', { url_template: urlTemplate })).data;
export const getMonitorMeshSettings = async () => (await api.get('/monitor/mesh-settings')).data;
export const saveMonitorMeshSettings = async (payload) => (await api.put('/monitor/mesh-settings', payload)).data;
export const testMonitorMesh = async () => (await api.post('/monitor/mesh-settings/test', {})).data;
export const setMonitorAgentMeshNode = async (id, meshNodeId) => (await api.put(`/monitor/agents/${enc(id)}/mesh-node`, { mesh_node_id: meshNodeId })).data;
export const openMonitorMeshSession = async (id, view, control) => (await api.post(`/monitor/agents/${enc(id)}/mesh-session`, { view, control })).data;
