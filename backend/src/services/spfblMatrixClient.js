const https = require('node:https');

// Client of the SPFBL Matrix API. Fixed host, TLS verified, no redirects, bounded response, and only fixed diagnostic tokens ever leave this
// module. The account's ACCESS KEY (spfbl_<id>_<secret>) goes in the Authorization header and nowhere else: a key that shows up in a URL or
// travels over plain HTTP is revoked by the provider on the spot, so the key never enters the query, and the response body never reaches
// logs, errors or the audit trail. (The stored "password" of a connection is that key; the field kept its old name.)
const MATRIX_HOST = 'matrix.spfbl.net';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20000;
// Read-only endpoints. Mutations (block / white) are added deliberately in the phase that needs them.
const ENDPOINTS = new Set(['history', 'registry', 'block', 'white']);
// Mutations: the provider must answer DONE, otherwise the outcome is NOT confirmed.
const MUTATIONS = new Set(['block', 'white']);

class MatrixError extends Error {
  constructor(message, code, statusCode = 502, diagnostic = '') {
    super(message);
    this.name = 'MatrixError';
    this.code = code;
    this.statusCode = statusCode;
    this.diagnostic = diagnostic;
  }
}

const RESULTS = new Set(['VALID', 'DONE', 'INVALID', 'EXPIRED', 'FAIL', 'NOTFOUND', 'UNAVAILABLE', 'INVALID_KEY', 'KEY_REVOKED', 'KEY_IN_URL', 'KEY_HTTPS', 'BANNED']);
// Why a key was revoked (the provider's `reason`), as fixed tokens.
const REVOKE_REASONS = new Set(['MANUAL', 'URL', 'HTTP', 'EXPIRED', 'UNUSED', 'ADMIN']);
const REVOKE_TEXT = Object.freeze({ MANUAL: 'foi revogada no painel', URL: 'foi revogada por aparecer numa URL', HTTP: 'foi revogada por trafegar sem HTTPS', EXPIRED: 'venceu', UNUSED: 'foi revogada por 180 dias sem uso', ADMIN: 'foi revogada pelo administrador do Matrix' });
const INFORMATION = new Map([
  ['valid credential', 'VALID_CREDENTIAL'],
  ['invalid credential', 'INVALID_CREDENTIAL'],
  ['expired session', 'EXPIRED_SESSION'],
  ['invalid key', 'INVALID_KEY'],
  ['registry not found', 'REGISTRY_NOT_FOUND'],
  ['you cannot define the credential here for security reasons', 'CREDENTIAL_MODE_REFUSED'],
  ['no parameters was provided', 'NO_PARAMETERS'],
  ['unavailable service', 'UNAVAILABLE_SERVICE'],
  ['sender whitelisted', 'SENDER_WHITELISTED'],
  ['sender blocked', 'SENDER_BLOCKED']
]);

const responseDiagnostic = (data) => {
  const result = data.result;
  const code = result === undefined || result === null ? 'MISSING'
    : typeof result !== 'string' ? 'INVALID_TYPE'
      : RESULTS.has(result) ? result : 'OTHER';
  const information = data.information;
  const info = information === undefined || information === null ? 'MISSING'
    : typeof information !== 'string' ? 'INVALID_TYPE'
      : INFORMATION.get(information) || 'OTHER';
  return ` result=${code} info=${info}`;
};

// Test hooks (connectTo, port, ca, maxBytes) are never passed by request(): production always connects to the fixed
// host over the system trust store. A total timer bounds the exchange (https.request's own timeout is idle-only).
const defaultTransport = ({ endpoint, query, authorization, timeoutMs, connectTo, port = 443, ca, maxBytes = MAX_RESPONSE_BYTES }) => new Promise((resolve, reject) => {
  let finished = false;
  let timer;
  const finish = (action, value) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    action(value);
  };
  const connectionFailed = () => new MatrixError('Falha de conexão com o Matrix.', 'MATRIX_CONNECTION_FAILED', 502);
  const request = https.request({
    host: connectTo || MATRIX_HOST,
    port,
    method: 'GET',
    path: query ? `/${endpoint}/?${query}` : `/${endpoint}/`,
    servername: MATRIX_HOST,
    rejectUnauthorized: true,
    ...(ca ? { ca } : {}),
    agent: false,
    timeout: timeoutMs,
    headers: { Accept: 'application/json', 'User-Agent': 'FullPassword-SPFBL/1', Host: MATRIX_HOST, Authorization: authorization }
  }, (response) => {
    const chunks = [];
    let size = 0;
    response.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        response.destroy();
        request.destroy();
        finish(reject, new MatrixError('Resposta do Matrix excedeu o limite.', 'MATRIX_RESPONSE_TOO_LARGE', 502));
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => finish(resolve, { status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    response.on('error', () => finish(reject, connectionFailed()));
  });
  const expire = () => { request.destroy(); finish(reject, connectionFailed()); };
  timer = setTimeout(expire, timeoutMs);
  request.on('timeout', expire);
  request.on('error', () => finish(reject, connectionFailed()));
  request.end();
});

const TRANSIENT_STATUS = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527]);
const pause = (ms) => new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

const request = async (endpoint, { user, password, params = {} }, { transport = defaultTransport, timeoutMs = REQUEST_TIMEOUT_MS, retryDelayMs = 2000 } = {}) => {
  if (!ENDPOINTS.has(endpoint)) throw new MatrixError('Operação Matrix não permitida.', 'MATRIX_ENDPOINT_FORBIDDEN', 403);
  let diagnostic = endpoint;
  const fail = (message, code, statusCode = 502) => { throw new MatrixError(message, code, statusCode, diagnostic); };
  if (!user || !password) {
    diagnostic += ' NOT_CONFIGURED';
    fail('Matrix não configurado. Salve o usuário e a chave de acesso antes de testar.', 'MATRIX_NOT_CONFIGURED', 422);
  }
  // Only the parameters of the operation go in the URL; the key travels in the Authorization header.
  const query = new URLSearchParams(params).toString();
  let response;
  try {
    response = await transport({ endpoint, query, authorization: `Bearer ${password}`, timeoutMs });
    // The Matrix sits behind Cloudflare: 520-527 (and 502-504) mean the provider's own server failed for a moment. A read is repeated once after
    // a short pause; an action (block / white) is never repeated, because it may have been carried out.
    if (!MUTATIONS.has(endpoint) && TRANSIENT_STATUS.has(Number(response?.status))) {
      await pause(retryDelayMs);
      response = await transport({ endpoint, query, authorization: `Bearer ${password}`, timeoutMs });
    }
  } catch (error) {
    if (error instanceof MatrixError) { error.diagnostic = `${diagnostic} ${error.code === 'MATRIX_RESPONSE_TOO_LARGE' ? 'RESPONSE_TOO_LARGE' : 'CONNECTION_FAILED'}`; throw error; }
    diagnostic += ' CONNECTION_FAILED';
    return fail('Não foi possível concluir a conexão com o Matrix.', 'MATRIX_CONNECTION_FAILED');
  }
  diagnostic += ` HTTP=${Number(response?.status) || 0}`;
  if (TRANSIENT_STATUS.has(Number(response?.status))) fail(`O Matrix (atrás do Cloudflare) respondeu com erro temporário ${Number(response.status)}: o servidor do SPFBL falhou neste momento, não é a sua chave. A coleta tenta de novo sozinha; se persistir por horas, avise o suporte do SPFBL com o horário e o código ${Number(response.status)}.`, 'MATRIX_UNAVAILABLE', 503);
  if (response?.status !== 200) fail('O Matrix retornou um HTTP inesperado. Tente novamente mais tarde.', 'MATRIX_HTTP_UNEXPECTED');
  const body = typeof response.body === 'string' ? response.body : '';
  if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) { diagnostic += ' RESPONSE_TOO_LARGE'; fail('Resposta do Matrix excedeu o limite.', 'MATRIX_RESPONSE_TOO_LARGE'); }
  let data;
  // Provider keys and cursors may exceed 2^53: keep them lossless as strings (a rounded key would address another record).
  const lossless = body.replace(/("(?:key|timekey|next)"\s*:\s*)(-?\d+)(?=\s*[,}\]])/g, '$1"$2"');
  try { data = JSON.parse(lossless); } catch { diagnostic += ' INVALID_JSON'; return fail('Resposta JSON inválida do Matrix.', 'MATRIX_INVALID_JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) { diagnostic += ' INVALID_JSON_SHAPE'; return fail('Formato JSON inesperado do Matrix.', 'MATRIX_INVALID_SHAPE'); }
  diagnostic += responseDiagnostic(data);
  // Problems with the key come as HTTP 200 with one of these results. A revoked key is final: retrying only adds failed logins of this IP.
  if (data.result === 'INVALID_KEY' || data.result === 'EXPIRED') fail('O Matrix não reconheceu a chave de acesso. Crie uma chave no painel do Matrix (Chaves de acesso) e salve-a na conexão do servidor.', 'MATRIX_ACCESS_KEY_INVALID', 422);
  if (data.result === 'KEY_REVOKED' || data.result === 'KEY_IN_URL' || data.result === 'KEY_HTTPS') {
    const reason = data.result === 'KEY_IN_URL' ? 'URL' : data.result === 'KEY_HTTPS' ? 'HTTP' : (REVOKE_REASONS.has(data.reason) ? data.reason : null);
    diagnostic += ` reason=${reason || 'OTHER'}`;
    fail(`A chave de acesso do Matrix ${reason ? REVOKE_TEXT[reason] : 'foi revogada ou venceu'}. Crie uma nova no painel do Matrix (Chaves de acesso) e salve-a na conexão do servidor.`, 'MATRIX_ACCESS_KEY_REVOKED', 422);
  }
  if (data.result === 'BANNED') {
    const wait = Number.isInteger(data.wait) && data.wait >= 0 && data.wait < 1e7 ? data.wait : null;
    if (wait !== null) diagnostic += ` wait=${wait}`;
    fail(`O Matrix bloqueou temporariamente este IP por falhas recentes${wait ? ` (espere cerca de ${Math.ceil(wait / 60)} min)` : ''}. Confira a chave de acesso e tente de novo mais tarde.`, 'MATRIX_BANNED', 429);
  }
  if (MUTATIONS.has(endpoint)) {
    if (data.result !== 'DONE') fail('O SPFBL não confirmou a operação. Confira o resultado no fornecedor antes de repetir.', 'MATRIX_MUTATION_NOT_CONFIRMED');
    return { data: { result: 'DONE' }, diagnostic };
  }
  if (data.result !== 'VALID') {
    if (data.result === 'NOTFOUND') fail('O Matrix não encontrou este registro na consulta individual. Atualize o Histórico; se persistir, encaminhe o código de diagnóstico ao administrador.', 'MATRIX_RECORD_NOT_FOUND', 409);
    if (data.information === 'invalid key') fail('O Matrix recusou a chave deste registro. Atualize o Histórico e encaminhe o código de diagnóstico ao administrador.', 'MATRIX_KEY_REFUSED', 409);
    if (data.result === 'INVALID' || data.result === 'EXPIRED') fail('O Matrix recusou a consulta. Revise a chave de acesso.', 'MATRIX_AUTH_REFUSED', 422);
    fail('O Matrix não confirmou a consulta. Encaminhe o código de diagnóstico ao administrador.', 'MATRIX_NOT_CONFIRMED');
  }
  return { data, diagnostic };
};

// Validates credentials by reading one page of history; the content is never returned or stored.
const testConnection = async (credentials, options) => {
  const { data, diagnostic } = await request('history', credentials, options);
  if (!Array.isArray(data.message)) {
    throw new MatrixError('Estrutura do histórico do Matrix inesperada.', 'MATRIX_INVALID_SHAPE', 502, `${diagnostic} MESSAGE_NOT_LIST`);
  }
  return { ok: true, diagnostic };
};

const bounded = (key) => {
  if (typeof key !== 'string' || key === '' || key.length > 128) throw new MatrixError('Chave do registro inválida.', 'MATRIX_KEY_INVALID', 422);
  return key;
};

// One page of history. Cursor and keys stay strings; the signature detects a provider that repeats a page.
const historyPage = async (credentials, cursor, options) => {
  const params = cursor === null || cursor === undefined ? {} : { begin: String(cursor) };
  const { data, diagnostic } = await request('history', { ...credentials, params }, options);
  if (!Array.isArray(data.message)) throw new MatrixError('Estrutura do histórico do Matrix inesperada.', 'MATRIX_INVALID_SHAPE', 502, `${diagnostic} MESSAGE_NOT_LIST`);
  const next = data.next;
  if (next !== undefined && next !== null && typeof next !== 'string' && typeof next !== 'number') throw new MatrixError('Cursor do Matrix inválido.', 'MATRIX_INVALID_CURSOR', 503, diagnostic);
  return { messages: data.message, next: next === undefined || next === null || String(next) === '' ? null : String(next),
    signature: require('node:crypto').createHash('sha256').update(JSON.stringify(data.message)).digest('hex') };
};

// Individual lookup of one record (current provider status). Read-only.
const registry = async (credentials, key, options) => {
  const { data, diagnostic } = await request('registry', { ...credentials, params: { timekey: bounded(key) } }, options);
  if (!data.message || typeof data.message !== 'object' || Array.isArray(data.message)) throw new MatrixError('Registro Matrix inválido.', 'MATRIX_INVALID_SHAPE', 502, `${diagnostic} MESSAGE_NOT_OBJECT`);
  return data.message;
};

// Mutations never retry and never throw away the diagnostic: callers record the outcome as "uncertain" on any failure.
const block = async (credentials, key, options) => request('block', { ...credentials, params: { timekey: bounded(key) } }, options);
const unlock = async (credentials, key, options) => request('white', { ...credentials, params: { timekey: bounded(key) } }, options);

module.exports = { MATRIX_HOST, MatrixError, request, testConnection, historyPage, registry, block, unlock, defaultTransport };
