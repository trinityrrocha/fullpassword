// Labels and small helpers of the Monitoring panel (pure, no network).
export const AGENT_FILTERS = Object.freeze([
  { value: 'all', label: 'Todos' }, { value: 'pending', label: 'Aguardando aprovação' }, { value: 'unlinked', label: 'Não vinculados' },
  { value: 'online', label: 'Online' }, { value: 'offline', label: 'Offline' }, { value: 'suspended', label: 'Suspensos' }, { value: 'revoked', label: 'Revogados' }
]);
const STATE_LABELS = Object.freeze({ pending: 'Aguardando aprovação', approved: 'Aprovado', suspended: 'Suspenso', revoked: 'Revogado', rejected: 'Rejeitado' });
export const agentStatus = (agent) => {
  if (agent.duplicate_flag) return { label: 'Identidade duplicada', tone: 'red' };
  if (agent.state === 'approved') return agent.online ? { label: 'Online', tone: 'green' } : { label: 'Offline', tone: 'slate' };
  return { label: STATE_LABELS[agent.state] || agent.state, tone: agent.state === 'pending' ? 'amber' : 'red' };
};
export const TONES = Object.freeze({
  green: 'bg-emerald-100 text-emerald-800', slate: 'bg-slate-200 text-slate-800', amber: 'bg-amber-100 text-amber-900', red: 'bg-red-100 text-red-900'
});
const EVENT_LABELS = Object.freeze({
  enrolled: 'Inscrito', approved: 'Aprovado', rejected: 'Rejeitado', suspended: 'Suspenso', resumed: 'Reativado', revoked: 'Revogado', renamed: 'Renomeado',
  linked: 'Vínculo alterado', profile_changed: 'Perfil alterado', config_changed: 'Configuração alterada', duplicate_detected: 'Identidade duplicada detectada'
});
export const eventLabel = (kind) => EVENT_LABELS[kind] || kind;
export const INVITE_STATUS = Object.freeze({ active: 'Ativo', used: 'Usado', expired: 'Expirado', revoked: 'Revogado' });
// Parses the advanced-settings JSON typed by the admin. Returns { value } or { error }; the server remains the validator.
export const parseSettingsJson = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return { value: {} };
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'Informe um objeto JSON, por exemplo {"ping_interval": 10}.' };
    return { value };
  } catch { return { error: 'JSON inválido.' }; }
};
export const formatSettingsJson = (settings) => (settings && Object.keys(settings).length ? JSON.stringify(settings, null, 2) : '');
// The token travels in the URL fragment so it is never sent to the server in a request line or written to access logs.
export const installLink = (token) => `${window.location.origin}/instalar-agente#${token}`;
export const installCommand = (token, origin = window.location.origin) => `.\\fpagent.exe install -server ${origin} -invite ${token}`;
