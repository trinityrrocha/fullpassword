const crypto = require('node:crypto');

// Ed25519 identity of a Monitor Agent and the signed-request scheme. Nothing here touches the database.
// Public keys travel as base64 of the 32 raw bytes; the SPKI wrapper is added only to hand them to node:crypto.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const MAX_SKEW_SECONDS = 120;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const SIGNATURE_VERSION = 'v1';

const sha256Hex = (value) => crypto.createHash('sha256').update(value).digest('hex');

const parsePublicKey = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
  const raw = Buffer.from(value, 'base64');
  if (raw.length !== 32) return null;
  try {
    const key = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
    return { key, raw, fingerprint: sha256Hex(raw) };
  } catch { return null; }
};

const rawPublicKeyOf = (keyObject) => keyObject.export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX.length).toString('base64');

// The exact text an agent signs for a request: version, method, path (with query), timestamp, nonce and the SHA-256 of the body.
const canonicalRequest = ({ method, path, timestamp, nonce, body }) =>
  [SIGNATURE_VERSION, String(method).toUpperCase(), path, String(timestamp), nonce, sha256Hex(body || Buffer.alloc(0))].join('\n');

const verifySignature = (publicKey, message, signatureBase64) => {
  if (typeof signatureBase64 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signatureBase64)) return false;
  try { return crypto.verify(null, Buffer.from(message), publicKey, Buffer.from(signatureBase64, 'base64')); } catch { return false; }
};

const timestampInWindow = (timestamp, nowMs = Date.now()) => {
  if (!/^\d{10}$/.test(String(timestamp))) return false;
  return Math.abs(nowMs / 1000 - Number(timestamp)) <= MAX_SKEW_SECONDS;
};

// Stable JSON (sorted keys) so the server signature does not depend on key order.
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
};

// What the SERVER signs when it hands a configuration to an agent: bound to the agent and the revision (no replay across agents/versions).
const configMessage = (agentId, revision, settings) => `fpcfg1\n${agentId}\n${revision}\n${canonicalJson(settings)}`;

const generateSigningKeyPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicKey: rawPublicKeyOf(publicKey), privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
};
const signMessage = (privateKeyPem, message) => crypto.sign(null, Buffer.from(message), crypto.createPrivateKey(privateKeyPem)).toString('base64');

const INVITE_PREFIX = 'fpmi_';
const generateInviteToken = () => `${INVITE_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
const hashInviteToken = (token) => sha256Hex(String(token));
const looksLikeInviteToken = (token) => typeof token === 'string' && /^fpmi_[A-Za-z0-9_-]{43}$/.test(token);

// Installation code: 12 symbols of Crockford base32 (no I, L, O, U) = 60 bits, typed by a person and used by ONE machine.
// Only its hash is stored; it is shown once. Reading is forgiving (case, dashes, spaces, O for 0, I/L for 1); generation never makes them.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const generateInstallCode = () => { // 256 is a multiple of 32, so `& 31` has no modulo bias
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (const byte of bytes) out += CODE_ALPHABET[byte & 31];
  return out;
};
const normalizeInstallCode = (value) => {
  if (typeof value !== 'string' || value.length > 40) return null;
  const compact = value.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(compact) ? compact : null;
};
const formatInstallCode = (code) => code.match(/.{4}/g).join('-');
const hashInstallCode = (code) => sha256Hex(`install-code:${code}`); // a different input space than the long tokens

module.exports = {
  generateInstallCode, normalizeInstallCode, formatInstallCode, hashInstallCode,
  MAX_SKEW_SECONDS, NONCE_PATTERN, SIGNATURE_VERSION, sha256Hex, parsePublicKey, rawPublicKeyOf, canonicalRequest, verifySignature,
  timestampInWindow, canonicalJson, configMessage, generateSigningKeyPair, signMessage, generateInviteToken, hashInviteToken, looksLikeInviteToken
};
