// Installers (MSI) uploaded by the Super Admin in the panel. The file lives in the database; the server checks the shape (size, MSI container,
// version) and records the SHA-256, but it does NOT verify the Authenticode signature: that is what the signing flow and Windows do.
// The "signature_marker" only says that the container carries a signature stream, never that the signature is valid or trusted.
const crypto = require('node:crypto');

const MAX_BYTES = 40 * 1024 * 1024;
const KEEP = 5;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const OLE_MAGIC = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
const SIGNATURE_STREAM = Buffer.from('\u0005DigitalSignature', 'utf16le');

class InstallerError extends Error {
  constructor(code, message, statusCode = 400) { super(message); this.name = 'InstallerError'; this.code = code; this.statusCode = statusCode; }
}

const safeFileName = (name, version) => {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
  return /\.msi$/i.test(base) && base.length > 4 ? base : `FullPassword-Agent-${version}.msi`;
};

// Pure: everything that can be said about the file without a database.
function inspectInstaller({ buffer, version, fileName }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new InstallerError('INSTALLER_EMPTY', 'Escolha o arquivo do instalador (.msi).');
  if (buffer.length > MAX_BYTES) throw new InstallerError('INSTALLER_TOO_LARGE', 'O instalador excede 40 MB.', 413);
  if (typeof version !== 'string' || !VERSION.test(version.trim())) throw new InstallerError('INSTALLER_VERSION_INVALID', 'Informe a versão no formato 1.2.3.');
  if (!buffer.subarray(0, 8).equals(OLE_MAGIC)) throw new InstallerError('INSTALLER_NOT_MSI', 'O arquivo não é um pacote do Windows Installer (.msi).');
  return {
    version: version.trim(),
    file_name: safeFileName(fileName, version.trim()),
    size_bytes: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    signature_marker: buffer.includes(SIGNATURE_STREAM)
  };
}

const COLUMNS = 'i.id, i.version, i.file_name, i.size_bytes, i.sha256, i.signature_marker, i.uploaded_at, u.name AS uploaded_by_name';

function createInstallerStore(queryable) {
  return {
    async list() {
      const { rows } = await queryable.query(`SELECT ${COLUMNS} FROM monitor_installers i LEFT JOIN users u ON u.id = i.uploaded_by ORDER BY i.uploaded_at DESC LIMIT ${KEEP}`);
      return rows;
    },
    async save(input, userId) {
      const info = inspectInstaller(input);
      const { rows } = await queryable.query(
        `INSERT INTO monitor_installers (version, file_name, size_bytes, sha256, signature_marker, content, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (version) DO UPDATE SET file_name = EXCLUDED.file_name, size_bytes = EXCLUDED.size_bytes, sha256 = EXCLUDED.sha256,
           signature_marker = EXCLUDED.signature_marker, content = EXCLUDED.content, uploaded_by = EXCLUDED.uploaded_by, uploaded_at = CURRENT_TIMESTAMP
         RETURNING id`,
        [info.version, info.file_name, info.size_bytes, info.sha256, info.signature_marker, input.buffer, userId || null]);
      await queryable.query(
        `DELETE FROM monitor_installers WHERE id IN (SELECT id FROM monitor_installers ORDER BY uploaded_at DESC OFFSET ${KEEP})`);
      return { id: rows[0].id, ...info };
    },
    async get(id) {
      const { rows } = await queryable.query('SELECT id, version, file_name, size_bytes, sha256, content FROM monitor_installers WHERE id = $1', [id]);
      return rows[0] || null;
    },
    async remove(id) {
      const { rowCount } = await queryable.query('DELETE FROM monitor_installers WHERE id = $1', [id]);
      if (!rowCount) throw new InstallerError('INSTALLER_NOT_FOUND', 'Instalador não encontrado.', 404);
    }
  };
}

const compareVersions = (a, b) => {
  const x = a.split('.').map(Number); const y = b.split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

// The one the panel offers: the newest version; on a tie the one the Super Admin uploaded by hand wins over the published release.
function chooseInstaller(release, uploads) {
  const mine = (uploads || []).map((u) => ({
    version: u.version, name: u.file_name, url: `/api/monitor/installer/files/${u.id}`, size: u.size_bytes, sha256: u.sha256,
    published_at: u.uploaded_at, self_signed: !u.signature_marker, source: 'upload', signature_marker: u.signature_marker, uploaded_by: u.uploaded_by_name || null
  })).sort((a, b) => compareVersions(b.version, a.version));
  const upload = mine[0] || null;
  const published = release ? { ...release, source: 'release' } : null;
  if (upload && published) return compareVersions(upload.version, published.version) >= 0 ? upload : published;
  return upload || published;
}

module.exports = { inspectInstaller, createInstallerStore, chooseInstaller, InstallerError, MAX_BYTES, KEEP };
