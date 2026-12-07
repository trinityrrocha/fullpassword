// Declarative monitoring configuration. The server can only ever send VALUES for the parameters below; the agent validates them again
// with the same bounds and has its own hard local limits. Nothing here can carry a command, a script, a file path or a query.
const INTEGER_PARAMS = Object.freeze({
  ping_interval: [5, 3600], ping_count: [1, 10], ping_timeout_ms: [200, 10000],
  dns_interval: [10, 3600], https_interval: [10, 3600],
  cpu_interval: [10, 3600], memory_interval: [10, 3600], disk_interval: [30, 86400],
  interfaces_interval: [10, 3600], services_interval: [30, 3600],
  heartbeat_interval: [10, 600], telemetry_interval: [10, 3600], public_ip_interval: [60, 86400],
  alert_failures: [1, 20], recovery_successes: [1, 20],
  loss_pct: [0, 100], latency_ms: [1, 10000], jitter_ms: [1, 5000],
  cpu_pct: [1, 100], memory_pct: [1, 100], disk_pct: [1, 100]
});
const BOOLEAN_PARAMS = Object.freeze(['enable_ping', 'enable_dns', 'enable_https', 'enable_cpu', 'enable_memory', 'enable_disk', 'enable_interfaces', 'enable_services', 'enable_public_ip']);
const MAX_TARGETS = 10;

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]{2,39}$/i;
const SERVICE_NAME = /^[A-Za-z0-9_.@-]{1,64}$/;
const INTERFACE_NAME = /^[A-Za-z0-9_.:@ -]{1,64}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

class ConfigInvalid extends Error {
  constructor(message) { super(message); this.name = 'ConfigInvalid'; this.code = 'MONITOR_CONFIG_INVALID'; this.statusCode = 400; }
}
const bad = (message) => { throw new ConfigInvalid(message); };

const isHostOrIp = (value) => typeof value === 'string' && (HOSTNAME.test(value) || IPV4.test(value) || (value.includes(':') && IPV6.test(value)));
const httpsTarget = (value) => {
  if (typeof value !== 'string' || value.length > 300) return false;
  let url; try { url = new URL(value); } catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash && isHostOrIp(url.hostname.replace(/^\[|\]$/g, '')) && (!url.port || url.port === '443');
};

const list = (value, name, check, label) => {
  if (!Array.isArray(value) || value.length > (name === 'services' ? 30 : name === 'interfaces' ? 20 : MAX_TARGETS)) bad(`${label}: lista inválida ou grande demais.`);
  const seen = new Set();
  for (const item of value) {
    if (!check(item)) bad(`${label}: valor inválido.`);
    if (seen.has(item)) bad(`${label}: valor repetido.`);
    seen.add(item);
  }
  return [...value];
};

const windows = (value, label) => {
  if (!Array.isArray(value) || value.length > 10) bad(`${label}: no máximo 10 janelas.`);
  return value.map((item) => {
    const days = item?.days;
    if (!Array.isArray(days) || days.length === 0 || days.length > 7 || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(days).size !== days.length) bad(`${label}: dias inválidos.`);
    if (!TIME.test(item.start) || !TIME.test(item.end)) bad(`${label}: horário inválido (HH:MM).`);
    return { days: [...days].sort(), start: item.start, end: item.end };
  });
};

// Validates (and normalises) a PARTIAL settings object: unknown keys are refused, every value is range-checked.
const validateSettings = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('Configuração inválida.');
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (Object.prototype.hasOwnProperty.call(INTEGER_PARAMS, key)) {
      const [min, max] = INTEGER_PARAMS[key];
      if (!Number.isInteger(value) || value < min || value > max) bad(`${key}: informe um número inteiro entre ${min} e ${max}.`);
      out[key] = value;
    } else if (BOOLEAN_PARAMS.includes(key)) {
      if (typeof value !== 'boolean') bad(`${key}: informe verdadeiro ou falso.`);
      out[key] = value;
    } else if (key === 'ping_targets') out[key] = list(value, key, isHostOrIp, 'Destinos de ping');
    else if (key === 'gateways') out[key] = list(value, key, (v) => typeof v === 'string' && (IPV4.test(v) || (v.includes(':') && IPV6.test(v))), 'Gateways');
    else if (key === 'dns_targets') out[key] = list(value, key, (v) => typeof v === 'string' && HOSTNAME.test(v), 'Destinos de DNS');
    else if (key === 'https_targets') out[key] = list(value, key, httpsTarget, 'Destinos HTTPS (somente https, porta 443, sem usuário e senha)');
    else if (key === 'services') out[key] = list(value, key, (v) => typeof v === 'string' && SERVICE_NAME.test(v), 'Serviços');
    else if (key === 'interfaces') out[key] = list(value, key, (v) => typeof v === 'string' && INTERFACE_NAME.test(v), 'Interfaces');
    else if (key === 'maintenance_windows') out[key] = windows(value, 'Janelas de manutenção');
    else if (key === 'working_hours') out[key] = windows(value, 'Horários de funcionamento');
    else bad(`Parâmetro desconhecido: ${String(key).slice(0, 40)}.`);
  }
  return out;
};

const DEFAULTS = Object.freeze({
  ping_interval: 10, ping_count: 3, ping_timeout_ms: 2000, dns_interval: 60, https_interval: 60,
  cpu_interval: 60, memory_interval: 60, disk_interval: 300, interfaces_interval: 60, services_interval: 60,
  heartbeat_interval: 30, telemetry_interval: 60, public_ip_interval: 600, alert_failures: 3, recovery_successes: 2,
  loss_pct: 20, latency_ms: 300, jitter_ms: 100, cpu_pct: 90, memory_pct: 90, disk_pct: 90,
  enable_ping: true, enable_dns: true, enable_https: true, enable_cpu: true, enable_memory: true, enable_disk: true,
  enable_interfaces: true, enable_services: false, enable_public_ip: true,
  ping_targets: ['1.1.1.1', '8.8.8.8'], gateways: [], dns_targets: ['google.com'], https_targets: ['https://www.google.com'],
  services: [], interfaces: [], maintenance_windows: [], working_hours: []
});

const BUILTIN_PROFILES = Object.freeze([
  { slug: 'economico', name: 'Econômico', description: 'Menor consumo de rede e processamento.', settings: { ping_interval: 60, dns_interval: 300, https_interval: 300, heartbeat_interval: 60, cpu_interval: 300, memory_interval: 300, disk_interval: 900 } },
  { slug: 'padrao', name: 'Padrão', description: 'Equilíbrio entre detalhe e consumo.', settings: { ping_interval: 10, dns_interval: 60, https_interval: 60, heartbeat_interval: 30, cpu_interval: 60, memory_interval: 60, disk_interval: 300 } },
  { slug: 'critico', name: 'Crítico', description: 'Monitoramento detalhado para links e equipamentos críticos.', settings: { ping_interval: 5, dns_interval: 30, https_interval: 30, heartbeat_interval: 15, cpu_interval: 30, memory_interval: 30, disk_interval: 60 } }
]);

// The configuration an agent runs: defaults, then its profile, then the per-agent overrides. Always re-validated as a whole.
const effectiveSettings = (profileSettings = {}, overrides = {}) => ({ ...DEFAULTS, ...validateSettings(profileSettings || {}), ...validateSettings(overrides || {}) });

module.exports = { INTEGER_PARAMS, BOOLEAN_PARAMS, DEFAULTS, BUILTIN_PROFILES, ConfigInvalid, validateSettings, effectiveSettings };
