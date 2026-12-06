const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
Object.assign(process.env, {
  DB_HOST: 'test', DB_USER: 'test', DB_PASSWORD: 'TEST_ONLY_PASSWORD', DB_NAME: 'test',
  JWT_SECRET: 'TEST_ONLY_JWT_'.repeat(8), ADMIN_BOOTSTRAP_TOKEN: 'TEST_BOOTSTRAP_'.repeat(6),
  APP_ORIGIN: 'https://example.invalid', SUPER_ADMIN_EMAIL: 'admin@example.invalid', NODE_ENV: 'production',
  BACKEND_APP_COMMIT: 'a'.repeat(40), CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64')
});
const read = (relativePath) => fs.readFileSync(path.join(__dirname, '../..', relativePath), 'utf8');
const db = require('../src/config/database');
const { ensureSecuritySchema } = require('../src/config/securitySchema');
const { BACKUP_TABLES } = require('../src/config/backupTables');
const servers = require('../src/services/spfblServersService');
const matrix = require('../src/services/spfblMatrixClient');
const controller = require('../src/controllers/spfblController');

const pg = new PGlite({ extensions: { uuid_ossp } });
// Existing ensure* helpers send multi-statement DDL; a prepared statement refuses it, so route it through exec.
const query = async (sql, params) => (!params && /;\s*\S/.test(sql.trim()) ? pg.exec(sql) : pg.query(sql, params));
db.query = query;
db.pool.connect = async () => ({ query, release() {} });
const response = () => ({ code: 200, setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
const request = (user, extra = {}) => ({ user, params: {}, body: {}, get: () => 'test-agent', headers: {}, socket: { remoteAddress: '127.0.0.1' }, ...extra });

const MATRIX_SECRET = 'spfbl_9F3ASENT_KeySentinelMatrixSecret0123456789abcdefghij'; // an access key: 58 characters
const WHM_SECRET = 'WHMTOKENSENTINEL0123456789ABCDEF';
const leaks = (value) => JSON.stringify(value ?? null).includes('SENTINEL');
const serverRow = async (id) => (await pg.query('SELECT * FROM spfbl_whm_servers WHERE id = $1', [id])).rows[0];

async function run() {
  await pg.exec(read('database/init.sql'));
  const adminId = '00000000-0000-0000-0000-0000000000a1';
  await pg.query("INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt) VALUES ($1,'T','admin@example.invalid','H','W','S')", [adminId]);
  const admin = { id: adminId, email: 'admin@example.invalid', role: 'admin', is_super_admin: true };
  await ensureSecuritySchema();
  const migration = read('database/migrations/33_spfbl_whm_servers.sql');
  await pg.exec(migration); await pg.exec(migration); // idempotent
  const kindMigration = read('database/migrations/34_spfbl_server_kind.sql');
  await pg.exec(kindMigration); await pg.exec(kindMigration); // idempotent
  await assert.rejects(pg.query("INSERT INTO spfbl_whm_servers(name,server_kind,host,whm_user,encrypted_token) VALUES ('x','windows','x.example.com','root','t')"), /./, 'only known types are accepted by the database');
  assert.deepEqual(await servers.listServers(), []);
  assert.ok(BACKUP_TABLES.includes('spfbl_whm_servers') && BACKUP_TABLES.indexOf('spfbl_whm_servers') < BACKUP_TABLES.indexOf('spfbl_domains'), 'servers are restored before the domains that point to them');

  // Validation: anything sent is checked, a bad value is an error and nothing is stored.
  const bad = async (input, code) => assert.rejects(servers.createServer(input, adminId), { code }, JSON.stringify(input).replace(/SENTINEL\w*/g, 'S'));
  const good = { name: 'Servidor 1', host: 'srv.example.com', whm_user: 'root', token: WHM_SECRET, matrix_user: 'ops@example.com', matrix_password: MATRIX_SECRET };
  await bad(null, 'SPFBL_SERVER_INVALID'); await bad([], 'SPFBL_SERVER_INVALID');
  for (const name of ['', '   ', 'x'.repeat(81), 'a<b', 'a\nb', 5]) await bad({ ...good, name }, 'SPFBL_SERVER_NAME_INVALID');
  for (const host of ['https://x.example.com', 'x.example.com:2087', '10.0.0.1', 'localhost', 'a b.example.com', 'x.example.com/path']) await bad({ ...good, host }, 'SPFBL_WHM_HOST_INVALID');
  await bad({ ...good, host: '' }, 'SPFBL_WHM_INCOMPLETE'); await bad({ ...good, whm_user: '' }, 'SPFBL_WHM_INCOMPLETE');
  for (const user of ['Root', 'root@example.com', '1root', 'a'.repeat(33), 'ro ot', 'root;x']) await bad({ ...good, whm_user: user }, 'SPFBL_WHM_USER_INVALID');
  for (const token of ['', 'short', 'has space 0123456789ABCDEF', 'a/b/0123456789ABCDEF', 'x'.repeat(257)]) await bad({ ...good, token }, 'SPFBL_WHM_TOKEN_INVALID');
  await bad({ ...good, matrix_password: 'not a key' }, 'SPFBL_MATRIX_KEY_INVALID'); await bad({ ...good, matrix_password: '' }, 'SPFBL_MATRIX_INCOMPLETE'); await bad({ ...good, matrix_user: '' }, 'SPFBL_MATRIX_INCOMPLETE');
  assert.equal((await servers.listServers()).length, 0, 'nothing was stored');

  // Create: sealed, target-bound, never returned; the host is normalised; the token is trimmed.
  let created = await servers.createServer({ ...good, host: ' SRV.Example.COM ', token: ` ${WHM_SECRET} ` }, adminId);
  const srv1 = created.server;
  assert.equal(created.whm_token_changed, true); assert.equal(created.matrix_password_changed, true);
  // the spam service: on when a connection is given at creation, its credentials stay saved while it is off, and it cannot be turned on without them
  assert.deepEqual([srv1.spam_enabled, srv1.spam_provider], [true, 'spfbl'], 'a server created with the provider\'s credentials has the service on');

  assert.deepEqual(Object.keys(srv1).sort(), ['domains_active', 'domains_total', 'has_matrix_password', 'has_token', 'history_last_run_at', 'host', 'id', 'kind', 'matrix_configured', 'matrix_user', 'name', 'spam_enabled', 'spam_provider', 'sync_at', 'sync_status', 'updated_at', 'whm_user']);
  assert.equal(srv1.kind, 'cpanel', 'the default type is cPanel');
  await bad({ ...good, name: 'Outro tipo', host: 'k.example.com', matrix_user: 'k@example.com', kind: 'outro' }, 'SPFBL_SERVER_KIND_INVALID');
  const typed = (await servers.createServer({ ...good, name: 'Tipo explícito', host: 'k.example.com', matrix_user: 'k@example.com', kind: 'cpanel' }, adminId)).server;
  assert.equal(typed.kind, 'cpanel'); await servers.removeServer(typed.id, true);
  assert.equal(srv1.host, 'srv.example.com'); assert.equal(srv1.has_token, true); assert.equal(srv1.matrix_configured, true); assert.equal(leaks(srv1), false);
  const stored = await serverRow(srv1.id);
  for (const column of ['encrypted_token', 'encrypted_matrix_password']) assert.match(stored[column], /^[^:]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.equal(JSON.stringify(stored).includes('SENTINEL'), false, 'secrets are encrypted at rest');
  assert.deepEqual(await servers.getWhmCredentials(srv1.id), { host: 'srv.example.com', user: 'root', token: WHM_SECRET });
  assert.deepEqual({ ...(await servers.getMatrixCredentials(srv1.id)) }, { user: 'ops@example.com', password: MATRIX_SECRET, serverId: srv1.id });
  // A server without a Matrix connection is valid: it only lists domains.
  const srv2 = (await servers.createServer({ name: 'Servidor 2', host: 'two.example.com', whm_user: 'root', token: WHM_SECRET }, adminId)).server;
  assert.equal(srv2.matrix_configured, false);
  await assert.rejects(servers.getMatrixCredentials(srv2.id), { code: 'MATRIX_NOT_CONFIGURED', statusCode: 422 });
  // Uniqueness: name (any case), host+user, Matrix account.
  await bad({ ...good, name: 'servidor 1', host: 'x.example.com', matrix_user: 'a@example.com' }, 'SPFBL_SERVER_NAME_EXISTS');
  await bad({ ...good, name: 'Outro', matrix_user: 'a@example.com' }, 'SPFBL_SERVER_EXISTS');
  await bad({ ...good, name: 'Outro', host: 'x.example.com', matrix_user: 'OPS@example.com' }, 'SPFBL_MATRIX_IN_USE');

  // Edit: rename and token rotation keep everything else; changing host/user or the Matrix user asks for the secret again.
  let edited = await servers.updateServer(srv1.id, { name: 'Principal' }, adminId);
  assert.equal(edited.server.name, 'Principal'); assert.equal(edited.whm_token_changed, false); assert.equal((await servers.getWhmCredentials(srv1.id)).token, WHM_SECRET);
  await assert.rejects(servers.updateServer(srv1.id, { host: 'other.example.com' }, adminId), { code: 'SPFBL_SECRET_REENTRY_REQUIRED' });
  await assert.rejects(servers.updateServer(srv1.id, { whm_user: 'reseller1' }, adminId), { code: 'SPFBL_SECRET_REENTRY_REQUIRED' });
  await assert.rejects(servers.updateServer(srv1.id, { matrix_user: 'new@example.com' }, adminId), { code: 'SPFBL_SECRET_REENTRY_REQUIRED' });
  assert.equal((await serverRow(srv1.id)).host, 'srv.example.com', 'a refused change is not applied');
  await assert.rejects(servers.updateServer(srv1.id, { name: 'Servidor 2' }, adminId), { code: 'SPFBL_SERVER_NAME_EXISTS' });
  await assert.rejects(servers.updateServer(srv1.id, { token: 'short' }, adminId), { code: 'SPFBL_WHM_TOKEN_INVALID' });
  edited = await servers.updateServer(srv1.id, { host: 'other.example.com', token: WHM_SECRET }, adminId);
  assert.equal((await servers.getWhmCredentials(srv1.id)).host, 'other.example.com');
  edited = await servers.updateServer(srv1.id, { matrix_user: 'new@example.com', matrix_password: MATRIX_SECRET }, adminId);
  assert.equal(edited.matrix_user_changed, true); assert.equal(edited.previous_matrix_user, 'ops@example.com');
  edited = await servers.updateServer(srv2.id, { matrix_user: 'two@example.com', matrix_password: MATRIX_SECRET }, adminId);
  assert.equal(edited.server.matrix_configured, true, 'a Matrix connection can be added to a server later');
  await assert.rejects(servers.updateServer(srv2.id, { matrix_password: MATRIX_SECRET, matrix_user: '' }, adminId), { code: 'SPFBL_MATRIX_INCOMPLETE' });
  edited = await servers.updateServer(srv2.id, { remove_matrix: true }, adminId);
  assert.equal(edited.server.matrix_configured, false); assert.equal((await serverRow(srv2.id)).encrypted_matrix_password, null);
  await assert.rejects(servers.updateServer(srv2.id, { remove_matrix: 'yes' }, adminId), { code: 'SPFBL_SERVER_INVALID' });
  await assert.rejects(servers.updateServer('00000000-0000-0000-0000-00000000dead', {}, adminId), { code: 'SPFBL_SERVER_NOT_FOUND', statusCode: 404 });
  await assert.rejects(servers.updateServer('not-a-uuid', {}, adminId), { code: 'SPFBL_SERVER_NOT_FOUND' });

  // Target binding: a ciphertext copied to another host/user/purpose never opens into a usable secret.
  await pg.query("UPDATE spfbl_whm_servers SET host = 'attacker.example.net' WHERE id = $1", [srv1.id]);
  await assert.rejects(servers.getWhmCredentials(srv1.id), { code: 'SPFBL_CREDENTIAL_TARGET_MISMATCH' });
  await pg.query("UPDATE spfbl_whm_servers SET host = 'other.example.com' WHERE id = $1", [srv1.id]);
  await pg.query('UPDATE spfbl_whm_servers SET encrypted_token = encrypted_matrix_password WHERE id = $1', [srv1.id]);
  await assert.rejects(servers.getWhmCredentials(srv1.id), { code: 'SPFBL_CREDENTIAL_TARGET_MISMATCH' }, 'a Matrix ciphertext is not a WHM token');
  await pg.query("UPDATE spfbl_whm_servers SET encrypted_token = 'garbage' WHERE id = $1", [srv1.id]);
  await assert.rejects(servers.getWhmCredentials(srv1.id), { name: 'ConfigEncryptionError' });
  await servers.updateServer(srv1.id, { token: WHM_SECRET }, adminId);
  assert.equal((await servers.getWhmCredentials(srv1.id)).token, WHM_SECRET);

  // Removing asks what to do with the domains. Kept domains end up WITHOUT a server (history only); removed ones go with their access links.
  await assert.rejects(servers.removeServer(srv2.id, undefined), { code: 'SPFBL_REMOVE_CHOICE_REQUIRED', statusCode: 422 });
  await assert.rejects(servers.removeServer(srv2.id, 'yes'), { code: 'SPFBL_REMOVE_CHOICE_REQUIRED' });
  await pg.query("INSERT INTO spfbl_domains(name,source,server_id) VALUES ('keep.example.com','whm',$1),('gone.example.com','whm',$2),('gone2.example.com','whm',$2),('manual.example.com','manual',NULL)", [srv1.id, srv2.id]);
  assert.equal((await servers.listServers()).find((s) => s.id === srv2.id).domains_total, 2);
  const keptResult = await servers.removeServer(srv1.id, false);
  assert.deepEqual([keptResult.domains_kept, keptResult.domains_removed, keptResult.name], [1, 0, 'Principal']);
  const kept = (await pg.query("SELECT server_id, source, active FROM spfbl_domains WHERE name = 'keep.example.com'")).rows[0];
  assert.deepEqual([kept.server_id, kept.source, kept.active], [null, 'whm', true], 'the domain stays, active, without a query server');
  const goneResult = await servers.removeServer(srv2.id, true);
  assert.deepEqual([goneResult.domains_removed, goneResult.domains_kept], [2, 0]);
  assert.equal((await pg.query("SELECT 1 FROM spfbl_domains WHERE name LIKE 'gone%'")).rowCount, 0);
  assert.equal((await pg.query("SELECT 1 FROM spfbl_domains WHERE name IN ('keep.example.com','manual.example.com')")).rowCount, 2, 'other domains are untouched');
  assert.deepEqual(await servers.listServers(), []);
  await assert.rejects(servers.removeServer(srv2.id, true), { code: 'SPFBL_SERVER_NOT_FOUND' });

  // The old single server and Matrix connection are moved into the list, once (migration 33 / startup).
  await pg.query("UPDATE spfbl_settings SET whm_host = 'legacy.example.com', whm_user = 'root', matrix_user = 'legacy@example.com' WHERE id = 1");
  await pg.query("UPDATE spfbl_settings SET encrypted_whm_token = $1, encrypted_matrix_password = $2 WHERE id = 1", ['legacy-token', 'legacy-matrix']);
  await pg.query("INSERT INTO spfbl_domains(name,source) VALUES ('legacy-domain.example.com','whm')");
  await pg.exec(migration);
  const moved = (await pg.query("SELECT * FROM spfbl_whm_servers WHERE host = 'legacy.example.com'")).rows;
  assert.equal(moved.length, 1); assert.equal(moved[0].name, 'legacy.example.com'); assert.equal(moved[0].matrix_user, 'legacy@example.com'); assert.equal(moved[0].encrypted_token, 'legacy-token'); assert.equal(moved[0].encrypted_matrix_password, 'legacy-matrix');
  assert.equal((await pg.query("SELECT server_id FROM spfbl_domains WHERE name = 'legacy-domain.example.com'")).rows[0].server_id, moved[0].id, 'imported domains are linked to the moved server');
  const cleared = (await pg.query('SELECT whm_host, whm_user, encrypted_whm_token, matrix_user, encrypted_matrix_password FROM spfbl_settings WHERE id = 1')).rows[0];
  assert.deepEqual(Object.values(cleared), ['', '', null, '', null], 'the legacy columns are cleared once moved');
  await pg.exec(migration); assert.equal((await pg.query('SELECT 1 FROM spfbl_whm_servers')).rowCount, 1, 'running it again changes nothing, even after the admin removes the server');
  await servers.removeServer(moved[0].id, true); await pg.exec(migration);
  assert.equal((await pg.query('SELECT 1 FROM spfbl_whm_servers')).rowCount, 0, 'a removed server does not come back from the legacy columns');
  await pg.query("DELETE FROM spfbl_domains WHERE name = 'legacy-domain.example.com'");
  const sealed = await servers.createServer({ ...good, name: 'Servidor A' }, adminId); const A = sealed.server.id;

  // Matrix adapter with a simulated transport (never run against the real provider).
  const creds = { user: 'ops@example.com', password: MATRIX_SECRET };
  const answer = (status, body) => async () => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const ok = await matrix.testConnection(creds, { transport: answer(200, { result: 'VALID', information: 'valid credential', message: [] }) });
  assert.equal(ok.ok, true); assert.equal(ok.diagnostic, 'history HTTP=200 result=VALID info=VALID_CREDENTIAL');
  let seen;
  await matrix.testConnection(creds, { transport: async (call) => { seen = call; return { status: 200, body: JSON.stringify({ result: 'VALID', message: [{ x: 1 }] }) }; } });
  assert.equal(seen.endpoint, 'history');
  assert.equal(seen.query, '', 'nothing about the account goes in the URL');
  assert.equal(seen.authorization, `Bearer ${MATRIX_SECRET}`, 'the access key travels in the Authorization header');
  const fails = async (transport, code, status) => {
    const error = await matrix.testConnection(creds, { transport }).then(() => null, (e) => e);
    assert.ok(error instanceof matrix.MatrixError, String(error)); assert.equal(error.code, code);
    if (status) assert.equal(error.statusCode, status);
    assert.equal(leaks(error.message) || leaks(error.diagnostic) || error.message.includes('example.com') || error.diagnostic.includes('example.com'), false, 'no credentials or URLs in errors');
    return error;
  };
  await fails(answer(200, { result: 'INVALID', information: 'invalid credential' }), 'MATRIX_AUTH_REFUSED', 422);
  await fails(answer(200, { result: 'EXPIRED' }), 'MATRIX_ACCESS_KEY_INVALID', 422);
  // The key problems of the new API come as HTTP 200 with their own result.
  assert.match((await fails(answer(200, { result: 'INVALID_KEY' }), 'MATRIX_ACCESS_KEY_INVALID', 422)).message, /Chaves de acesso/);
  const revoked = await fails(answer(200, { result: 'KEY_REVOKED', reason: 'UNUSED', id: 'abc', revoked: 1795162201845 }), 'MATRIX_ACCESS_KEY_REVOKED', 422);
  assert.match(revoked.message, /180 dias sem uso/); assert.equal(revoked.diagnostic, 'history HTTP=200 result=KEY_REVOKED info=MISSING reason=UNUSED');
  assert.match((await fails(answer(200, { result: 'KEY_REVOKED', reason: `x ${MATRIX_SECRET}` }), 'MATRIX_ACCESS_KEY_REVOKED', 422)).diagnostic, /reason=OTHER$/, 'an unknown reason becomes a fixed token');
  await fails(answer(200, { result: 'KEY_IN_URL' }), 'MATRIX_ACCESS_KEY_REVOKED', 422);
  await fails(answer(200, { result: 'KEY_HTTPS' }), 'MATRIX_ACCESS_KEY_REVOKED', 422);
  const banned = await fails(answer(200, { result: 'BANNED', wait: 900 }), 'MATRIX_BANNED', 429);
  assert.match(banned.message, /15 min/); assert.match(banned.diagnostic, /wait=900$/);
  const unknown = await fails(answer(200, { result: 'WHATEVER', information: `echo ${MATRIX_SECRET}` }), 'MATRIX_NOT_CONFIRMED');
  assert.equal(unknown.diagnostic, 'history HTTP=200 result=OTHER info=OTHER', 'unknown provider text is reduced to fixed tokens');
  await fails(answer(200, { result: 'VALID', message: { a: 1 } }), 'MATRIX_INVALID_SHAPE');
  await fails(answer(200, { message: [] }), 'MATRIX_NOT_CONFIRMED');
  await fails(answer(500, `boom ${MATRIX_SECRET}`), 'MATRIX_HTTP_UNEXPECTED');
  await fails(answer(302, ''), 'MATRIX_HTTP_UNEXPECTED');
  // Cloudflare errors (520...) are the provider's own failure: one repeat for a read, a clear message, never a repeat for an action.
  let attempts = 0;
  const flaky = async () => { attempts += 1; return attempts === 1 ? { status: 520, body: '' } : { status: 200, body: JSON.stringify({ result: 'VALID', message: [] }) }; };
  assert.equal((await matrix.testConnection(creds, { transport: flaky, retryDelayMs: 0 })).ok, true); assert.equal(attempts, 2, 'a read is repeated once');
  attempts = 0; const down = async () => { attempts += 1; return { status: 520, body: '' }; };
  const unavailable = await matrix.testConnection(creds, { transport: down, retryDelayMs: 0 }).then(() => null, (e) => e);
  assert.deepEqual([unavailable.code, unavailable.statusCode, attempts], ['MATRIX_UNAVAILABLE', 503, 2]); assert.match(unavailable.message, /Cloudflare.*520/); assert.equal(unavailable.diagnostic, 'history HTTP=520');
  attempts = 0; await assert.rejects(matrix.request('white', creds, { transport: down, retryDelayMs: 0 }), { code: 'MATRIX_UNAVAILABLE' }); assert.equal(attempts, 1, 'an action is never repeated');
  await fails(answer(200, 'not json'), 'MATRIX_INVALID_JSON');
  await fails(answer(200, '[1,2]'), 'MATRIX_INVALID_SHAPE');
  await fails(answer(200, 'null'), 'MATRIX_INVALID_SHAPE');
  await fails(answer(200, 'x'.repeat(4 * 1024 * 1024 + 1)), 'MATRIX_RESPONSE_TOO_LARGE');
  await fails(async () => { throw new Error(`socket hang up for ${MATRIX_SECRET}`); }, 'MATRIX_CONNECTION_FAILED');
  await assert.rejects(matrix.request('delete', creds, { transport: answer(200, { result: 'VALID' }) }), { code: 'MATRIX_ENDPOINT_FORBIDDEN', statusCode: 403 }, 'only the reviewed endpoints exist');
  // Mutations are confirmed only by DONE; anything else (VALID, NOTFOUND, FAIL...) is "not confirmed".
  await assert.rejects(matrix.request('white', creds, { transport: answer(200, { result: 'VALID' }) }), { code: 'MATRIX_MUTATION_NOT_CONFIRMED' });
  await assert.rejects(matrix.request('white', creds, { transport: answer(200, { result: 'NOTFOUND' }) }), { code: 'MATRIX_MUTATION_NOT_CONFIRMED' });
  await assert.rejects(matrix.request('block', creds, { transport: answer(200, { result: 'FAIL' }) }), { code: 'MATRIX_MUTATION_NOT_CONFIRMED' });
  assert.deepEqual((await matrix.request('white', creds, { transport: answer(200, { result: 'DONE' }) })).data, { result: 'DONE' });
  await assert.rejects(matrix.request('white', creds, { transport: answer(200, { result: 'KEY_REVOKED', reason: 'MANUAL' }) }), { code: 'MATRIX_ACCESS_KEY_REVOKED' }, 'a key problem on an action is reported as such');
  await assert.rejects(matrix.testConnection({ user: '', password: 'x' }, { transport: answer(200, {}) }), { code: 'MATRIX_NOT_CONFIGURED', statusCode: 422 });

  // Credentials typed in the form: resolved WITHOUT storing; a blank secret means the saved one, only for the same target.
  const rows0 = (await pg.query('SELECT count(*)::int AS n FROM spfbl_whm_servers')).rows[0].n;
  assert.deepEqual(await servers.credentialsToValidate({ host: ' SRV.example.com ', whm_user: 'root', token: ` ${WHM_SECRET} ` }), { host: 'srv.example.com', user: 'root', token: WHM_SECRET });
  assert.deepEqual(await servers.credentialsToValidate({ id: A, host: 'srv.example.com', whm_user: 'root' }), { host: 'srv.example.com', user: 'root', token: WHM_SECRET }, 'blank token + same target = the saved token');
  await assert.rejects(servers.credentialsToValidate({ id: A, host: 'other.example.com', whm_user: 'root' }), { code: 'SPFBL_SECRET_REENTRY_REQUIRED' });
  await assert.rejects(servers.credentialsToValidate({ host: 'srv.example.com', whm_user: 'root' }), { code: 'SPFBL_WHM_TOKEN_INVALID' });
  await assert.rejects(servers.credentialsToValidate({ host: 'https://x.example.com', whm_user: 'root', token: WHM_SECRET }), { code: 'SPFBL_WHM_HOST_INVALID' });
  await assert.rejects(servers.credentialsToValidate({ host: '', whm_user: '' }), { code: 'SPFBL_WHM_INCOMPLETE' });
  await assert.rejects(servers.credentialsToValidate(null), { code: 'SPFBL_SERVER_INVALID' });
  await assert.rejects(servers.credentialsToValidate({ id: '00000000-0000-0000-0000-00000000dead', host: 'srv.example.com', whm_user: 'root' }), { code: 'SPFBL_SERVER_NOT_FOUND' });
  assert.deepEqual(await servers.matrixCredentialsToValidate({ matrix_user: 'a@example.com', matrix_password: ` ${MATRIX_SECRET} ` }), { user: 'a@example.com', password: MATRIX_SECRET }, 'the key is trimmed');
  assert.deepEqual(await servers.matrixCredentialsToValidate({ id: A, matrix_user: 'ops@example.com' }), { user: 'ops@example.com', password: MATRIX_SECRET });
  await assert.rejects(servers.matrixCredentialsToValidate({ id: A, matrix_user: 'other@example.com' }), { code: 'SPFBL_SECRET_REENTRY_REQUIRED' });
  await assert.rejects(servers.matrixCredentialsToValidate({ matrix_user: 'a@example.com' }), { code: 'SPFBL_MATRIX_INCOMPLETE' });
  await assert.rejects(servers.matrixCredentialsToValidate({ matrix_password: 'x' }), { code: 'SPFBL_MATRIX_INCOMPLETE' });
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM spfbl_whm_servers')).rows[0].n, rows0, 'validating stores nothing');
  // The spam service of a server: its provider's credentials stay saved while it is off, and it cannot be on without them.
  const spamSrv = (await servers.createServer({ name: 'Servidor SPAM', host: 'spam.example.com', whm_user: 'root', token: WHM_SECRET }, adminId)).server;
  assert.deepEqual([spamSrv.spam_enabled, spamSrv.spam_provider], [false, 'spfbl'], 'without credentials the service is off: the received mail comes from the cPanel');
  await assert.rejects(servers.updateServer(spamSrv.id, { spam_enabled: true }, adminId), { code: 'SPFBL_SPAM_CREDENTIALS_REQUIRED' });
  await assert.rejects(servers.updateServer(spamSrv.id, { spam_enabled: 'yes' }, adminId), { code: 'SPFBL_SPAM_INVALID' });
  await assert.rejects(servers.updateServer(spamSrv.id, { spam_provider: 'other' }, adminId), { code: 'SPFBL_SPAM_PROVIDER_INVALID' });
  const on = await servers.updateServer(spamSrv.id, { spam_enabled: true, matrix_user: 'spam@example.com', matrix_password: MATRIX_SECRET }, adminId);
  assert.equal(on.server.spam_enabled, true); assert.equal((await servers.matrixServers()).some((x) => x.id === spamSrv.id), true);
  const off = await servers.updateServer(spamSrv.id, { spam_enabled: false }, adminId);
  assert.deepEqual([off.server.spam_enabled, off.server.matrix_configured], [false, true], 'the credentials stay saved while it is off');
  assert.equal((await servers.matrixServers()).some((x) => x.id === spamSrv.id), false, 'a server with the service off is not collected from the provider');
  await assert.rejects(servers.getMatrixCredentials(spamSrv.id), { code: 'SPAM_SERVICE_OFF', statusCode: 409 });
  assert.equal((await servers.updateServer(spamSrv.id, { spam_enabled: true }, adminId)).server.spam_enabled, true, 'turned on again without typing the credentials');
  const gone = await servers.updateServer(spamSrv.id, { remove_matrix: true }, adminId);
  assert.deepEqual([gone.server.spam_enabled, gone.server.matrix_configured], [false, false], 'removing the connection turns the service off');
  await servers.removeServer(spamSrv.id, true);

  // Only an access key is accepted; a password saved before the change is never sent to the provider.
  for (const bad of ['short', 'password-with-no-prefix-0123456789abcdefghijklmnopqrstuvwx', `${MATRIX_SECRET}x`, MATRIX_SECRET.slice(1), MATRIX_SECRET.replace('spfbl_', 'spfbx_')]) {
    await assert.rejects(servers.matrixCredentialsToValidate({ matrix_user: 'a@example.com', matrix_password: bad }), { code: 'SPFBL_MATRIX_KEY_INVALID' }, bad.slice(0, 12));
  }
  await assert.rejects(servers.updateServer(A, { matrix_user: 'ops@example.com', matrix_password: 'old password' }, adminId), { code: 'SPFBL_MATRIX_KEY_INVALID' });
  const settingsService = require('../src/services/spfblSettingsService');
  const savedRow = (await pg.query('SELECT encrypted_matrix_password, matrix_user FROM spfbl_whm_servers WHERE id = $1', [A])).rows[0];
  const savedSecret = savedRow.encrypted_matrix_password;
  await pg.query('UPDATE spfbl_whm_servers SET encrypted_matrix_password = $2 WHERE id = $1', [A, settingsService.sealSecret(settingsService.PURPOSES.matrix, savedRow.matrix_user, 'a-password-from-before')]);
  await assert.rejects(servers.getMatrixCredentials(A), { code: 'MATRIX_KEY_REQUIRED', statusCode: 409 });
  await assert.rejects(servers.matrixCredentialsToValidate({ id: A, matrix_user: savedRow.matrix_user }), { code: 'SPFBL_MATRIX_KEY_INVALID' });
  await pg.query('UPDATE spfbl_whm_servers SET encrypted_matrix_password = $2 WHERE id = $1', [A, savedSecret]);

  // Controller: audit trail holds no secrets, hosts or users; responses never carry credentials.
  const user = admin;
  let res = response();
  await controller.createWhmServer(request(user, { body: { name: 'Servidor B', host: 'b.example.com', whm_user: 'root', token: WHM_SECRET, matrix_user: 'b@example.com', matrix_password: MATRIX_SECRET } }), res);
  assert.equal(res.code, 201); assert.equal(leaks(res.body), false); const B = res.body.server.id;
  res = response();
  await controller.createWhmServer(request(user, { body: { name: 'Ruim', host: 'https://x.example.com', whm_user: 'root', token: WHM_SECRET } }), res);
  assert.equal(res.code, 400); assert.equal(res.body.code, 'SPFBL_WHM_HOST_INVALID'); assert.equal(leaks(res.body), false);
  res = response(); await controller.updateWhmServer(request(user, { params: { id: B }, body: { name: 'Servidor B2' } }), res);
  assert.equal(res.code, 200); assert.equal(res.body.server.name, 'Servidor B2');
  res = response(); await controller.listWhmServers(request(user), res);
  assert.equal(res.code, 200); assert.equal(res.body.servers.length, 2); assert.equal(leaks(res.body), false);
  assert.ok(res.body.servers.every((s) => !('encrypted_token' in s) && !('token' in s) && !('matrix_password' in s)));
  res = response(); await controller.removeWhmServer(request(user, { params: { id: B }, body: {} }), res);
  assert.equal(res.code, 422); assert.equal(res.body.code, 'SPFBL_REMOVE_CHOICE_REQUIRED', 'the choice about the domains is mandatory');
  res = response(); await controller.removeWhmServer(request(user, { params: { id: B }, body: { remove_domains: false } }), res);
  assert.equal(res.code, 200); assert.deepEqual([res.body.domains_removed, res.body.domains_kept], [0, 0]);
  const audit = (await pg.query("SELECT action, status, metadata FROM system_audit_events WHERE action LIKE 'spfbl_whm_server_%' ORDER BY created_at, id")).rows;
  assert.deepEqual(audit.map((e) => `${e.action}:${e.status}`), ['spfbl_whm_server_added:success', 'spfbl_whm_server_added:failed', 'spfbl_whm_server_updated:success', 'spfbl_whm_server_removed:failed', 'spfbl_whm_server_removed:success']);
  assert.deepEqual(audit[0].metadata, { server: 'Servidor B', matrix_password_changed: true, whm_token_changed: true });
  assert.deepEqual(audit[4].metadata, { server: 'Servidor B2', remove_domains: false, domains_removed: 0, domains_kept: 0 });
  assert.equal(JSON.stringify(audit).includes('example.com'), false, 'no hosts or users in the audit trail');
  assert.equal(leaks(audit), false);

  // Matrix test endpoint: single-flight, cool-down (also after failures), audited with fixed tokens only.
  const realTest = matrix.testConnection;
  controller.resetTestState();
  matrix.testConnection = async () => ({ ok: true, diagnostic: 'history HTTP=200 result=VALID info=VALID_CREDENTIAL' });
  res = response(); await controller.testMatrix(request(user, { params: { id: A } }), res);
  assert.equal(res.code, 200); assert.equal(res.body.ok, true);
  res = response(); await controller.testMatrix(request(user, { params: { id: A } }), res);
  assert.equal(res.code, 429); assert.equal(res.body.code, 'SPFBL_TEST_COOLDOWN'); assert.ok(res.body.retry_after_seconds >= 1 && res.body.retry_after_seconds <= 30);
  controller.resetTestState();
  matrix.testConnection = async () => { throw new matrix.MatrixError('O Matrix recusou a autenticação. Revise o usuário e a senha.', 'MATRIX_AUTH_REFUSED', 422, 'history HTTP=200 result=INVALID info=INVALID_CREDENTIAL'); };
  res = response(); await controller.testMatrix(request(user, { params: { id: A } }), res);
  assert.equal(res.code, 422); assert.equal(res.body.code, 'MATRIX_AUTH_REFUSED');
  res = response(); await controller.testMatrix(request(user, { params: { id: A } }), res);
  assert.equal(res.code, 429, 'a failed test also starts the cool-down');
  controller.resetTestState();
  let release; matrix.testConnection = () => new Promise((resolve) => { release = resolve; });
  const first = (async () => { const r = response(); await controller.testMatrix(request(user, { params: { id: A } }), r); return r; })();
  await new Promise((resolve) => setTimeout(resolve, 20));
  res = response(); await controller.testMatrix(request(user, { params: { id: A } }), res);
  assert.equal(res.code, 429); assert.equal(res.body.code, 'SPFBL_TEST_BUSY');
  release({ ok: true, diagnostic: 'history HTTP=200 result=VALID info=VALID_CREDENTIAL' });
  assert.equal((await first).code, 200);
  controller.resetTestState();
  matrix.testConnection = realTest;
  await servers.updateServer(A, { remove_matrix: true }, adminId);
  res = response(); await controller.testMatrix(request(user, { params: { id: A } }), res);
  assert.equal(res.code, 422); assert.equal(res.body.code, 'MATRIX_NOT_CONFIGURED');
  const testAudit = (await pg.query("SELECT status, metadata FROM system_audit_events WHERE action = 'spfbl_matrix_test' ORDER BY created_at, id")).rows;
  assert.deepEqual(testAudit.map((e) => e.status), ['success', 'failed', 'success', 'failed']);
  assert.deepEqual(testAudit[1].metadata, { reason: 'MATRIX_AUTH_REFUSED', diagnostic: 'history HTTP=200 result=INVALID info=INVALID_CREDENTIAL' });
  assert.equal(leaks(testAudit), false);

  // Validation endpoints (typed credentials, nothing stored): single-flight, short cool-down per kind, audited with fixed tokens only.
  const domainsService = require('../src/services/spfblDomainsService');
  const realCreate = domainsService.internals.createClient;
  const countServers = async () => (await pg.query('SELECT count(*)::int AS n FROM spfbl_whm_servers')).rows[0].n;
  const serversBefore = await countServers();
  controller.resetValidateState();
  matrix.testConnection = async (c) => { assert.equal(c.password, MATRIX_SECRET); return { ok: true, diagnostic: 'history HTTP=200 result=VALID info=VALID_CREDENTIAL' }; };
  res = response(); await controller.validateMatrix(request(user, { body: { matrix_user: 'typed@example.com', matrix_password: MATRIX_SECRET } }), res);
  assert.equal(res.code, 200); assert.deepEqual(res.body, { ok: true, message: 'Conexão com o Matrix confirmada.' });
  res = response(); await controller.validateMatrix(request(user, { body: { matrix_user: 'typed@example.com', matrix_password: MATRIX_SECRET } }), res);
  assert.equal(res.code, 429); assert.equal(res.body.code, 'SPFBL_TEST_COOLDOWN'); assert.ok(res.body.retry_after_seconds >= 1 && res.body.retry_after_seconds <= 5, 'a short cool-down, not the 30 s of the saved-connection test');
  controller.resetValidateState();
  res = response(); await controller.validateMatrix(request(user, { body: { matrix_user: 'typed@example.com' } }), res);
  assert.equal(res.code, 400); assert.equal(res.body.code, 'SPFBL_MATRIX_INCOMPLETE'); assert.equal(leaks(res.body), false);
  controller.resetValidateState();
  matrix.testConnection = async () => { throw new matrix.MatrixError('O Matrix recusou a autenticação. Revise o usuário e a senha.', 'MATRIX_AUTH_REFUSED', 422, 'history HTTP=200 result=INVALID info=INVALID_CREDENTIAL'); };
  res = response(); await controller.validateMatrix(request(user, { body: { matrix_user: 'typed@example.com', matrix_password: MATRIX_SECRET } }), res);
  assert.equal(res.code, 422); assert.equal(res.body.code, 'MATRIX_AUTH_REFUSED'); assert.equal(leaks(res.body), false);
  controller.resetValidateState();
  domainsService.internals.createClient = (c) => { assert.deepEqual([c.host, c.user, c.token], ['typed.example.com', 'root', WHM_SECRET]); return { listDomains: async () => ({ accounts: 2, domains: [{ suspended: false }, { suspended: true }], skipped: 0 }) }; };
  res = response(); await controller.validateWhm(request(user, { body: { host: 'typed.example.com', whm_user: 'root', token: WHM_SECRET } }), res);
  assert.equal(res.code, 200); assert.deepEqual(res.body, { accounts: 2, domains: 2, active: 1, suspended: 1, skipped: 0 });
  controller.resetValidateState();
  res = response(); await controller.validateWhm(request(user, { body: { host: 'typed.example.com', whm_user: 'root' } }), res);
  assert.equal(res.code, 400); assert.equal(res.body.code, 'SPFBL_WHM_TOKEN_INVALID');
  domainsService.internals.createClient = realCreate; matrix.testConnection = realTest;
  assert.equal(await countServers(), serversBefore, 'validating never stores a server or a secret');
  const validateAudit = (await pg.query("SELECT action, status, metadata FROM system_audit_events WHERE action IN ('spfbl_whm_test','spfbl_matrix_test') AND created_at > now() - interval '1 minute' ORDER BY created_at, id")).rows;
  assert.equal(leaks(validateAudit), false); assert.equal(JSON.stringify(validateAudit).includes('typed'), false, 'no typed host or user in the audit trail');

  // Wiring: authenticate, then module toggle, then Super Admin (+ reauth for writes, limiter for the test).
  const routes = read('backend/src/routes/spfblRoutes.js');
  assert.ok(routes.indexOf('router.use(verifyToken)') < routes.indexOf("router.use(requireModuleEnabled('spfbl'))") && routes.indexOf("router.use(requireModuleEnabled('spfbl'))") < routes.indexOf("router.get('/whm-servers'"));
  assert.match(routes, /router\.get\('\/whm-servers', requireSuperAdmin,/);
  for (const line of ["router.post('/whm-servers/validate/whm', requireSuperAdmin, spfblTestLimiter,", "router.post('/whm-servers/validate/matrix', requireSuperAdmin, spfblTestLimiter,"]) assert.ok(routes.includes(line), line);
  for (const line of ["router.post('/whm-servers', requireSuperAdmin, guardFixed('spfbl_settings')", "router.put('/whm-servers/:id', requireSuperAdmin, uuidParam('id'), guardFixed('spfbl_settings')", "router.delete('/whm-servers/:id', requireSuperAdmin, uuidParam('id'), guardFixed('spfbl_settings')"]) assert.ok(routes.includes(line), `${line} needs the reauthentication grant`);
  assert.match(routes, /router\.post\('\/whm-servers\/:id\/matrix\/test', requireSuperAdmin, uuidParam\('id'\), spfblTestLimiter,/);
  // Notifications (5 routes, reviewed in test-mailreport-notifications.js): all Super Admin only, behind the module gate; the manual send is rate limited.
  for (const line of ["router.get('/notifications/settings', requireSuperAdmin,", "router.put('/notifications/settings', requireSuperAdmin,", "router.get('/notifications/users/:id', requireSuperAdmin, uuidParam('id'),", "router.put('/notifications/users/:id', requireSuperAdmin, uuidParam('id'),", "router.post('/notifications/users/:id/send', requireSuperAdmin, uuidParam('id'), spfblActionLimiter,"]) assert.ok(routes.includes(line), line);
  assert.equal((routes.match(/router\.(get|put|post|delete|patch)\(/g) || []).length, 43, 'every route must be reviewed here (domains: test-spfbl-whm.js, access: test-spfbl-access.js, sent mail: test-spfbl-sent.js and test-spfbl-history.js, notifications: test-mailreport-notifications.js)');
  const server = read('backend/src/server.js');
  assert.ok(server.indexOf("app.use('/api/spfbl', require('./routes/spfblRoutes'))") < server.indexOf("function apiNotFound"));
  // sensitiveOperationLimiter allows 5 mutations per 15 min (sized for backup export): wrong for routine admin work.
  assert.doesNotMatch(server, /app\.use\('\/api\/spfbl', sensitiveOperationLimiter\)/);
  assert.match(server, /app\.use\(\[[^\]]*'\/api\/spfbl'[^\]]*\], generalWriteLimiter\)/, 'the normal 60/min write limiter covers the module');
  assert.match(read('backend/src/services/reauthService.js'), /\^spfbl_settings\$/);
  console.log('PASS spfbl settings: encrypted+target-bound credentials, no secrets in responses/audit, Matrix adapter contract (simulated), single-flight test with cool-down.');
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => { await pg.close(); await db.pool.end(); });
