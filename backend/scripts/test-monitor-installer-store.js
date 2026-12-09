const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { inspectInstaller, createInstallerStore, chooseInstaller, InstallerError, MAX_BYTES, KEEP } = require('../src/services/monitorInstallerStore');
const { ensureMonitorSchema } = require('../src/config/monitorSchema');
const read = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');

const OLE = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
const msi = (extra = '', size = 4096) => Buffer.concat([OLE, Buffer.alloc(size, 7), Buffer.from(extra, 'utf16le')]);
const refused = (code, status) => (e) => e instanceof InstallerError && e.code === code && (status === undefined || e.statusCode === status);
const ADMIN = '00000000-0000-0000-0000-000000000001';

(async () => {
  // Pure checks
  const ok = inspectInstaller({ buffer: msi(), version: '1.2.3', fileName: 'C:\\Users\\x\\FullPassword-Agent-1.2.3.msi' });
  assert.equal(ok.version, '1.2.3');
  assert.equal(ok.file_name, 'FullPassword-Agent-1.2.3.msi', 'the folder part of a Windows path is dropped');
  assert.equal(ok.sha256, crypto.createHash('sha256').update(msi()).digest('hex'));
  assert.equal(ok.signature_marker, false);
  assert.equal(inspectInstaller({ buffer: msi('\u0005DigitalSignature'), version: '1.2.3', fileName: 'a.msi' }).signature_marker, true, 'a signature stream is noticed');
  assert.equal(inspectInstaller({ buffer: msi(), version: '1.2.3', fileName: '../../etc/passwd' }).file_name, 'FullPassword-Agent-1.2.3.msi', 'a name that is not .msi is replaced');
  assert.equal(inspectInstaller({ buffer: msi(), version: '1.2.3', fileName: 'we ird;name"x.msi' }).file_name, 'we_ird_name_x.msi', 'odd characters never reach the header');
  assert.throws(() => inspectInstaller({ buffer: Buffer.from('MZ not an msi'), version: '1.2.3', fileName: 'a.msi' }), refused('INSTALLER_NOT_MSI'));
  assert.throws(() => inspectInstaller({ buffer: Buffer.alloc(0), version: '1.2.3' }), refused('INSTALLER_EMPTY'));
  assert.throws(() => inspectInstaller({ buffer: undefined, version: '1.2.3' }), refused('INSTALLER_EMPTY'));
  for (const bad of ['1.2', '1.2.3.4', 'v1.2.3', '1.2.x', '', ' ', '1.2.3; DROP', undefined, 123]) {
    assert.throws(() => inspectInstaller({ buffer: msi(), version: bad }), refused('INSTALLER_VERSION_INVALID'), `version ${JSON.stringify(bad)}`);
  }
  assert.throws(() => inspectInstaller({ buffer: Buffer.concat([OLE, Buffer.alloc(MAX_BYTES)]), version: '1.2.3' }), refused('INSTALLER_TOO_LARGE', 413));

  // Choice between the published release and the uploads
  const upload = (version, extra = {}) => ({ id: `id-${version}`, version, file_name: `FullPassword-Agent-${version}.msi`, size_bytes: 10, sha256: 'a'.repeat(64), signature_marker: false, uploaded_at: 'x', uploaded_by_name: 'Ana', ...extra });
  const release = (version) => ({ version, name: `FullPassword-Agent-${version}.msi`, url: `https://github.com/r/${version}`, self_signed: false });
  assert.equal(chooseInstaller(null, []), null);
  assert.equal(chooseInstaller(release('0.3.0'), []).source, 'release');
  assert.equal(chooseInstaller(null, [upload('0.1.5')]).source, 'upload');
  assert.equal(chooseInstaller(release('0.3.0'), [upload('0.1.5')]).version, '0.3.0', 'a newer release beats an older upload');
  assert.equal(chooseInstaller(release('0.3.0'), [upload('0.10.0')]).version, '0.10.0', 'versions compare by number');
  assert.equal(chooseInstaller(release('0.3.0'), [upload('0.3.0')]).source, 'upload', 'on a tie the hand-uploaded file wins');
  const chosen = chooseInstaller(null, [upload('0.2.0'), upload('0.9.0'), upload('0.10.0')]);
  assert.equal(chosen.version, '0.10.0');
  assert.equal(chosen.url, '/api/monitor/installer/files/id-0.10.0', 'the download address is the panel route, built from the id');
  assert.equal(chosen.self_signed, true, 'no signature stream: the panel warns');

  // Database
  const pg = new PGlite({ extensions: { uuid_ossp } });
  await pg.exec(read('database/init.sql'));
  await pg.exec(read('database/migrations/56_monitor_installers.sql'));
  await pg.exec(read('database/migrations/56_monitor_installers.sql'));
  const fresh = new PGlite({ extensions: { uuid_ossp } });
  await fresh.exec('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE TABLE users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4()); CREATE TABLE clients (id UUID PRIMARY KEY DEFAULT uuid_generate_v4())');
  await ensureMonitorSchema(fresh); await ensureMonitorSchema(fresh);
  assert.equal((await fresh.query("SELECT 1 FROM information_schema.tables WHERE table_name = 'monitor_installers'")).rows.length, 1, 'the runtime schema creates the table on an empty database');
  await fresh.close();
  await pg.query(`INSERT INTO users(id,name,email,hash_senha_login,wrapped_key,crypto_salt,role,is_super_admin,is_active) VALUES ($1,'Admin','admin@example.invalid','H','W','S','admin',true,true)`, [ADMIN]);
  const store = createInstallerStore(pg);
  assert.deepEqual(await store.list(), []);
  const first = await store.save({ buffer: msi('a'), version: '0.1.1', fileName: 'FullPassword-Agent-0.1.1-TESTE.msi' }, ADMIN);
  assert.equal((await store.get(first.id)).content.length, msi('a').length);
  assert.deepEqual(Buffer.from((await store.get(first.id)).content), msi('a'), 'the stored file is byte for byte what was sent');
  const listed = await store.list();
  assert.equal(listed.length, 1); assert.equal(listed[0].uploaded_by_name, 'Admin');
  assert.ok(!('content' in listed[0]), 'the list never carries the file');
  // The same version replaces the file (one row per version)
  const again = await store.save({ buffer: msi('b'), version: '0.1.1', fileName: 'x.msi' }, ADMIN);
  assert.equal(again.id, first.id);
  assert.equal((await store.list()).length, 1);
  assert.equal((await store.get(first.id)).sha256, crypto.createHash('sha256').update(msi('b')).digest('hex'));
  // Only the newest KEEP versions stay
  for (let n = 2; n <= KEEP + 2; n += 1) await store.save({ buffer: msi(String(n)), version: `0.1.${n}`, fileName: 'x.msi' }, ADMIN);
  const kept = await store.list();
  assert.equal(kept.length, KEEP);
  assert.equal((await pg.query('SELECT count(*)::int AS n FROM monitor_installers')).rows[0].n, KEEP, 'older uploads are really deleted, not just hidden');
  assert.equal(await store.get('00000000-0000-0000-0000-0000000000ff'), null);
  await store.remove(kept[0].id);
  await assert.rejects(store.remove(kept[0].id), refused('INSTALLER_NOT_FOUND', 404));
  assert.equal((await store.list()).length, KEEP - 1);
  await pg.query('DELETE FROM users WHERE id = $1', [ADMIN]);
  assert.ok((await store.list()).every((row) => row.uploaded_by_name === null), 'deleting the uploader keeps the file');
  await pg.close();

  // Wiring that tests cannot reach without the whole server: the route is behind the re-authentication, the size cap and the multer limit.
  const routes = read('backend/src/routes/monitorRoutes.js');
  assert.match(routes, /router\.post\('\/installer', require\('\.\.\/services\/reauthService'\)\.guardFixed\('monitor_installer_upload'\), enforceContentLength\(MAX_BYTES/);
  assert.match(routes, /router\.delete\('\/installer\/files\/:id', uuidParam, require\('\.\.\/services\/reauthService'\)\.guardFixed\('monitor_installer_upload'\)/);
  assert.match(routes, /fileSize: MAX_BYTES, files: 1/);
  assert.match(read('backend/src/services/reauthService.js'), /\^monitor_installer_upload\$/);
  console.log('PASS monitor installer store: validation, hand-upload choice, database, retention, wiring');
})().catch((e) => { console.error(e); process.exitCode = 1; });
