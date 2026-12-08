// Installer-only: stores the MeshCentral settings of the Monitoring module (address, encrypted login key, service users, embedding).
// The JSON arrives on STDIN, so the key never appears in argv, the environment or logs; only its short fingerprint is printed.
const db = require('../src/config/database');
const { getService } = require('../src/services/monitorService');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readStdin = async () => { let text = ''; for await (const chunk of process.stdin) text += chunk; return text; };

const waitForDatabase = async () => {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try { await db.query('SELECT 1 FROM monitor_settings LIMIT 0'); return; } catch (error) {
      if (attempt === 30) throw error;
      await sleep(2000);
    }
  }
};

const main = async () => {
  const input = JSON.parse(await readStdin());
  const allowed = ['base_url', 'domain', 'user_view', 'user_control', 'token_minutes', 'embed', 'login_key'];
  const settings = Object.fromEntries(Object.entries(input).filter(([key]) => allowed.includes(key)));
  if (!settings.base_url || !settings.login_key) throw new Error('base_url e login_key são obrigatórios');
  await waitForDatabase();
  const saved = await getService().setMeshSettings(settings);
  console.log(`MeshCentral configurado em ${saved.base_url} (chave ${saved.key_fingerprint}; embutido: ${saved.embed ? 'sim' : 'não'}).`);
};

main()
  .then(() => db.pool.end())
  .catch(async (error) => {
    console.error('Erro ao configurar o MeshCentral:', error.message);
    await db.pool.end().catch(() => {});
    process.exit(1);
  });
