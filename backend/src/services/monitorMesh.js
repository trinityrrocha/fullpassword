// MeshCentral integration helpers. The FullPassword never performs remote control: it asks a MeshCentral server (run apart, same site)
// to show a device in an iframe, and signs the short-lived login token that lets the right person in without a second login.
// Format verified against MeshCentral 1.3.2 (webserver.js `?login=` and meshcentral.js encodeCookie/decodeCookie):
//   token = base64( iv(12) | gcmTag(16) | AES-256-GCM(JSON) ) with '+' -> '@' and '/' -> '$', key = the first 32 of 80 bytes,
//   JSON = { a: 3, u: 'user/<domain>/<name>', expire: <minutes>, once: <random>, time: <unix seconds> }.
const crypto = require('node:crypto');
const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');

class MeshError extends Error {
  constructor(message, code = 'MONITOR_MESH_INVALID', statusCode = 400) { super(message); this.name = 'MeshError'; this.code = code; this.statusCode = statusCode; }
}

const KEY_HEX = /^[0-9a-fA-F]{160}$/;                 // 80 bytes
const NODE_ID = /^node\/\/[A-Za-z0-9@$]{64}$/;       // as MeshCentral issues it (seen on a real agent)
const MESH_USER = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,63}$/;
const MESH_DOMAIN = /^[a-z0-9]{0,32}$/;               // '' is the default domain
const VIEWS = Object.freeze({ desktop: 11, terminal: 12, files: 13 });
const HIDE_ALL_CHROME = 15;                           // masthead | top bar | footer | titles

// An https origin with a host NAME (no IP literal), no credentials, path, query or fragment.
const baseUrl = (value) => {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const invalid = () => new MeshError('Endereço do MeshCentral inválido: use https, um nome de host (sem IP), sem usuário, senha ou caminho. Ex.: https://acesso.exemplo.com', 'MONITOR_MESH_URL_INVALID');
  const text = String(value).trim();
  if (text.length > 200 || /[\u0000- \u007f"'<>\\`]/.test(text)) throw invalid();
  let url; try { url = new URL(text); } catch { throw invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '') || !url.hostname.includes('.') || net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw invalid();
  return url.origin;
};

const loginKey = (value) => {
  const text = String(value ?? '').trim();
  if (!KEY_HEX.test(text)) throw new MeshError('Chave inválida: informe os 160 caracteres hexadecimais (80 bytes) configurados no MeshCentral.', 'MONITOR_MESH_KEY_INVALID');
  return text.toLowerCase();
};
const keyFingerprint = (hex) => crypto.createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex').slice(0, 8);

const meshUser = (value, label) => {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (!MESH_USER.test(text)) throw new MeshError(`${label} inválido: use letras, números, ponto, traço, sublinhado ou @ (até 64).`, 'MONITOR_MESH_USER_INVALID');
  return text;
};
const meshDomain = (value) => {
  const text = String(value ?? '').trim().toLowerCase();
  if (!MESH_DOMAIN.test(text)) throw new MeshError('Domínio do MeshCentral inválido: use letras minúsculas e números (vazio é o domínio padrão).', 'MONITOR_MESH_DOMAIN_INVALID');
  return text;
};
const tokenMinutes = (value) => {
  if (value === undefined || value === null || value === '') return 5;
  if (!Number.isInteger(value) || value < 1 || value > 30) throw new MeshError('A validade do token deve ficar entre 1 e 30 minutos.', 'MONITOR_MESH_TTL_INVALID');
  return value;
};
const nodeId = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const text = typeof value === 'string' ? value.trim() : '';
  if (!NODE_ID.test(text)) throw new MeshError('ID do dispositivo no MeshCentral inválido. Ele começa com node// e tem 64 caracteres (ex.: node//AbC…).', 'MONITOR_MESH_NODE_INVALID');
  return text;
};

// The agent invitation link of a company, as MeshCentral gives it (https, a host name, no credentials, no fragment; the query holds the invite code).
const installUrl = (value) => {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const invalid = () => new MeshError('Link de instalação inválido: use um endereço https com nome de host (sem IP, usuário ou senha). Ex.: https://acesso.exemplo.com/agentinvite?c=…', 'MONITOR_MESH_INSTALL_URL_INVALID');
  const text = String(value).trim();
  if (text.length > 300 || /[\u0000-\u0020\u007f"'<>\\`]/.test(text)) throw invalid();
  let url; try { url = new URL(text); } catch { throw invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !url.hostname.includes('.') || net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw invalid();
  return url.href;
};

// `user/<domain>/<lowercase name>`: how MeshCentral identifies a user.
const userId = (domain, name) => `user/${domain}/${String(name).toLowerCase()}`;

// The login token. Short (minutes), single use (`once`), and bound to ONE MeshCentral user.
const loginToken = ({ keyHex, user, minutes = 5, now = Date.now(), random = crypto.randomBytes }) => {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 80) throw new MeshError('Chave inválida.', 'MONITOR_MESH_KEY_INVALID');
  const iv = random(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key.subarray(0, 32), iv);
  const payload = JSON.stringify({ a: 3, u: user, expire: minutes, once: random(8).toString('hex'), time: Math.floor(now / 1000) });
  const data = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64').replace(/\+/g, '@').replace(/\//g, '$');
};
// The same check MeshCentral does. Used by tests, and handy to prove the format with a real key.
const decodeLoginToken = ({ keyHex, token, now = Date.now() }) => {
  const key = Buffer.from(keyHex, 'hex');
  const raw = Buffer.from(String(token).replace(/@/g, '+').replace(/\$/g, '/'), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key.subarray(0, 32), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const o = JSON.parse(decipher.update(raw.subarray(28), undefined, 'utf8') + decipher.final('utf8'));
  const age = now - o.time * 1000;
  if (age > o.expire * 60000 || age < -30000) return null;
  return o;
};

// The address the iframe (or the new tab) opens. The token travels in the query string once, and is single use.
const sessionUrl = ({ base, token, node, view }) => {
  if (!VIEWS[view]) throw new MeshError('Tipo de sessão inválido.', 'MONITOR_MESH_VIEW_INVALID');
  const query = new URLSearchParams({ login: token, viewmode: String(VIEWS[view]), gotonode: node, hide: String(HIDE_ALL_CHROME) });
  return `${base}/?${query.toString()}`;
};

// Connection test: GET <base>/health.ashx. No redirects, short timeout, tiny body. Loopback and link-local addresses are refused even when a
// name resolves to them (a private network address is allowed: the MeshCentral server may well live on one).
const forbiddenAddress = (address) => {
  if (net.isIPv4(address)) { const [a, b] = address.split('.').map(Number); return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224; }
  const a = address.toLowerCase();
  return a === '::' || a === '::1' || a.startsWith('fe80:') || a.startsWith('::ffff:127.') || a.startsWith('::ffff:169.254.') || a.startsWith('ff');
};
const safeLookup = (host, options, callback) => dns.lookup(host, options, (err, address, family) => {
  if (err) return callback(err);
  const list = Array.isArray(address) ? address : [{ address, family }];
  if (list.some((item) => forbiddenAddress(item.address))) return callback(new Error('address not allowed'));
  return callback(null, address, family);
});
const testConnection = async (base, { request = https.request, timeoutMs = 5000 } = {}) => {
  const started = Date.now();
  return new Promise((resolve) => {
    const done = (value) => resolve({ ...value, ms: Date.now() - started });
    const req = request(`${base}/health.ashx`, { method: 'GET', timeout: timeoutMs, lookup: safeLookup, headers: { Accept: 'text/plain', 'User-Agent': 'FullPassword-MeshCheck' } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { if (body.length < 64) body += chunk.toString('utf8').slice(0, 64); else res.destroy(); });
      res.on('end', () => done({ ok: res.statusCode === 200 && body.trim() === 'ok', status: res.statusCode }));
      res.on('error', () => done({ ok: false, status: null }));
    });
    req.on('timeout', () => { req.destroy(); done({ ok: false, status: null, reason: 'timeout' }); });
    req.on('error', () => done({ ok: false, status: null }));
    req.end();
  });
};

module.exports = { MeshError, VIEWS, baseUrl, loginKey, keyFingerprint, meshUser, meshDomain, tokenMinutes, nodeId, installUrl, userId, loginToken, decodeLoginToken, sessionUrl, testConnection, forbiddenAddress, NODE_ID };
