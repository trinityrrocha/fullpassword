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
  linked: 'Vínculo alterado', remote_changed: 'Acesso remoto alterado', mesh_node_changed: 'Dispositivo do MeshCentral alterado', profile_changed: 'Perfil alterado', config_changed: 'Configuração alterada', duplicate_detected: 'Identidade duplicada detectada'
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

// ---- telemetry display helpers -------------------------------------------------------------------------------------------------
export const RANGES = Object.freeze([{ value: '1h', label: '1 hora' }, { value: '6h', label: '6 horas' }, { value: '24h', label: '24 horas' }, { value: '7d', label: '7 dias' }]);
// 75 % and 90 % are the usual "watch it" and "act now" marks; the profile thresholds only drive alerts, which come later.
export const levelTone = (pct) => (pct === null || pct === undefined ? 'slate' : pct >= 90 ? 'red' : pct >= 75 ? 'amber' : 'green');
// Packet loss has its own scale: a few percent already hurts a video call, 20 % is the default alert threshold.
export const lossTone = (pct) => (pct === null || pct === undefined ? 'slate' : pct >= 20 ? 'red' : pct >= 5 ? 'amber' : 'green');
export const formatPct = (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(Number(v) >= 10 ? 0 : 1)}%`);
export const formatMs = (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(Number(v) >= 100 ? 0 : 1)} ms`);
export const formatBytes = (n) => {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB']; let v = Number(n); let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
};
export const lastValue = (points, key) => { for (let i = (points || []).length - 1; i >= 0; i -= 1) if (points[i][key] !== null && points[i][key] !== undefined) return points[i]; return null; };
// "há 3 min" / "há 2 h": how old the latest value is, so a stale reading never looks current.
export const ageLabel = (iso, now = Date.now()) => {
  const secs = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (Number.isNaN(secs)) return '';
  if (secs < 90) return 'agora';
  if (secs < 5400) return `há ${Math.round(secs / 60)} min`;
  if (secs < 129600) return `há ${Math.round(secs / 3600)} h`;
  return `há ${Math.round(secs / 86400)} dias`;
};
export const TONE_TEXT = Object.freeze({ green: 'text-emerald-800', amber: 'text-amber-900', red: 'text-red-800', slate: 'text-slate-600' });
// SVG fills (literal class names, so Tailwind generates them), with a lighter shade on the dark theme.
export const TONE_BAR = Object.freeze({ green: 'fill-emerald-600 dark:fill-emerald-400', amber: 'fill-amber-500 dark:fill-amber-300', red: 'fill-red-600 dark:fill-red-400', slate: 'fill-slate-400' });

// ---- remote access links --------------------------------------------------------------------------------------------------------
// FullPassword does not perform remote control: it keeps the machine's ID in the remote tool and opens that tool's link. The links are built
// here from values the server already validated, and checked again, so a stored value can never turn into a script or a foreign scheme.
const REMOTE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
export const isRemoteId = (value) => REMOTE_ID.test(String(value || ''));
export const remoteLinks = (remoteId, template) => {
  if (!isRemoteId(remoteId)) return { desktop: null, browser: null };
  const id = encodeURIComponent(remoteId);
  let browser = null;
  if (typeof template === 'string' && template.split('{id}').length === 2) {
    try {
      const url = new URL(template.replace('{id}', id));
      if (url.protocol === 'https:' && !url.username && !url.password) browser = url.toString();
    } catch { browser = null; }
  }
  return { desktop: `rustdesk://connection/new/${id}`, browser };
};
export const validRemoteTemplate = (value) => {
  const v = String(value || '').trim();
  if (!v) return true;
  const unsafe = [...v].some((ch) => ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 127 || '"\'<>\\`'.includes(ch)); // controls, spaces and characters that could break out of an attribute
  if (v.length > 300 || unsafe || v.split('{id}').length !== 2 || /[{}]/.test(v.replace('{id}', ''))) return false;
  try { const url = new URL(v.replace('{id}', 'ID')); return url.protocol === 'https:' && !url.username && !url.password && !url.hash && url.hostname.includes('.'); } catch { return false; }
};

// ---- MeshCentral ------------------------------------------------------------------------------------------------------------------
// Same rules as the server (which decides): the ID MeshCentral issues for a device, and an https origin with a host name.
export const isMeshNodeId = (value) => /^node\/\/[A-Za-z0-9@$]{64}$/.test(String(value || ''));
export const isMeshBaseUrl = (value) => {
  const v = String(value || '').trim();
  if (!v) return true;
  if (v.length > 200 || [...v].some((ch) => ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 127 || '"\'<>\\`'.includes(ch))) return false;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && (url.pathname === '/' || url.pathname === '') && url.hostname.includes('.') && !/^[\d.]+$/.test(url.hostname) && !url.hostname.startsWith('[');
  } catch { return false; }
};
export const isMeshInstallUrl = (value) => {
  const v = String(value || '').trim();
  if (!v) return true;
  if (v.length > 300 || [...v].some((ch) => ch.charCodeAt(0) <= 32 || ch.charCodeAt(0) === 127 || '"\'<>\\`'.includes(ch))) return false;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && url.hostname.includes('.') && !/^[\d.]+$/.test(url.hostname) && !url.hostname.startsWith('[');
  } catch { return false; }
};
export const isMeshKey = (value) => /^[0-9a-fA-F]{160}$/.test(String(value || '').trim());
