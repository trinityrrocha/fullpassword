const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
require('dotenv').config();

require('./config/security');
const { ensureSecuritySchema } = require('./config/securitySchema');
const db = require('./config/database');
const { assertNavigationPreferencesSchema } = require('./config/navigationPreferences');
const { SCHEMA_VERSION } = require('./config/runtimeReadiness');
const { ipSecurityMiddleware } = require('./middleware/ipSecurityMiddleware');
const { csrfProtection } = require('./middleware/csrfMiddleware');
const {
  DEFAULT_JSON_LIMIT_BYTES,
  VAULT_JSON_LIMIT_BYTES,
  defaultJsonParser,
  vaultJsonParser,
  enforceContentLength,
  validateEncryptedVaultPayload,
  payloadTooLargeErrorHandler
} = require('./middleware/requestLimits');
const {
  generalWriteLimiter,
  vaultWriteLimiter,
  sensitiveOperationLimiter,
  systemUpdateLimiter
} = require('./middleware/writeRateLimiters');
const { safeLogError } = require('./utils/safeLogger');
const { getClientIpMode, validateTrustedProxyCidrs, clientIpMiddleware, getClientIpRateLimitKey } = require('./services/clientIpService');

// Importação das rotas (serão criadas nos próximos passos)
const authRoutes = require('./routes/authRoutes');
const clientRoutes = require('./routes/clientRoutes');
const vaultRoutes = require('./routes/vaultRoutes');
const userRoutes = require('./routes/userRoutes');
const systemRoutes = require('./routes/systemRoutes');
const groupRoutes = require('./routes/groupRoutes');
const integrationRoutes = require('./routes/integrationRoutes');
const cloudBackupRoutes = require('./routes/cloudBackupRoutes');
const { startCloudBackupScheduler } = require('./services/cloudBackupScheduler');
const { startDomainExpirationScheduler } = require('./services/domainExpirationScheduler');

const app = express();
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
const PORT = process.env.PORT || 3000;
let schemaReady = false;

app.set('trust proxy', 1);
// Only Nginx may reach the private backend. Nginx REPLACES XFF with one address;
// it never appends client-supplied chains. See docs/trusted-client-ip.md.
getClientIpMode();
validateTrustedProxyCidrs();
if (!process.env.CLIENT_IP_MODE) console.warn('CLIENT_IP_MODE ausente: modo seguro direct; configure explicitamente a topologia antes de usar Cloudflare.');
app.use(clientIpMiddleware);

const authenticationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  // Limite de contenção acima do maior limiar configurável (15). A política
  // persistida aplica os bloqueios temporários antes deste teto de emergência.
  limit: 100,
  keyGenerator: getClientIpRateLimitKey,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Muitas tentativas. Aguarde 15 minutos e tente novamente.' }
});

const mfaLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  keyGenerator: getClientIpRateLimitKey,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' }
});

// A API recebe headers via Helmet. O documento estático do frontend recebe sua
// política de conteúdo no Nginx de borda, evitando políticas CSP conflitantes.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"]
    }
  },
  frameguard: { action: 'deny' },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'display-capture=(), camera=(), microphone=(), geolocation=()');
  next();
});
const allowedOrigin = process.env.APP_ORIGIN;
if (!allowedOrigin) throw new Error('Variável obrigatória ausente: APP_ORIGIN');
app.use(cors({ origin: allowedOrigin, credentials: true }));
app.use(cookieParser());
app.use('/api/auth/login', authenticationLimiter);
app.use('/api/auth/bootstrap', authenticationLimiter);
app.use('/api/auth/mfa', mfaLimiter);
app.use('/api/users/profile/mfa', mfaLimiter);

// Rota de verificação de saúde (Healthcheck)
app.get('/api/health', async (_req, res) => {
  try {
    if (!schemaReady) throw new Error('Schema não inicializado');
    await assertNavigationPreferencesSchema(db);
    res.status(200).json({ status: 'ok', schema_ready: true, schema_version: SCHEMA_VERSION, commit: process.env.BACKEND_APP_COMMIT || 'unknown' });
  } catch {
    res.status(503).json({ status: 'unavailable', schema_ready: false });
  }
});

app.use('/api', ipSecurityMiddleware);
app.use('/api', csrfProtection);

// Limites de escrita são aplicados antes da leitura e do parsing do corpo.
// Backup, restore e atualização recebem uma contenção ainda mais restritiva.
app.use('/api/system/backup', sensitiveOperationLimiter);
app.use('/api/system/update', systemUpdateLimiter);
app.use('/api/integrations/google-drive', sensitiveOperationLimiter);
app.use(['/api/clients', '/api/users', '/api/system', '/api/groups', '/api/spfbl', '/api/domain-manager', '/api/dashboard'], generalWriteLimiter);

// O vault transporta anexos já criptografados no navegador e precisa de uma
// exceção controlada. Todas as demais rotas JSON permanecem no limite padrão.
app.use(
  '/api/vault-items',
  vaultWriteLimiter,
  enforceContentLength(VAULT_JSON_LIMIT_BYTES, { jsonOnly: true }),
  vaultJsonParser,
  validateEncryptedVaultPayload,
  vaultRoutes
);
app.use('/api/crypto', vaultWriteLimiter, enforceContentLength(18 * 1024 * 1024, { jsonOnly: true }), express.json({limit:18 * 1024 * 1024}), require('./routes/vaultCryptoRoutes'));
// Monitor Agent endpoints read the raw body (it is part of the signature) and must come BEFORE the global JSON parser.
app.use('/api/monitor/agent', require('./routes/monitorAgentRoutes'));
app.use('/api', enforceContentLength(DEFAULT_JSON_LIMIT_BYTES, { jsonOnly: true }), defaultJsonParser);

// Configuração das rotas da API
app.use('/api/auth', authRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/users', userRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/cloud-backup', cloudBackupRoutes);
app.use('/api/spfbl', require('./routes/spfblRoutes'));
app.use('/api/domain-manager', require('./routes/domainManagerRoutes'));
app.use('/api/dashboard', require('./routes/dashboardRoutes'));
app.use('/api/monitor', require('./routes/monitorRoutes'));
// JSON 404 instead of Express's HTML page, which names the framework.
app.use('/api', function apiNotFound(_req, res) { res.status(404).json({ error: 'Rota não encontrada' }); });

app.use(payloadTooLargeErrorHandler);

// Middleware para tratamento de erros não capturados
app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido.' });
  safeLogError('Erro não tratado na API.', err);
  res.status(500).json({ 
    error: 'Erro interno do servidor',
    message: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// Inicialização do servidor
const startServer = async () => {
  schemaReady = false;
  try {
    if (process.env.DB_SCHEMA_MODE === 'verify') await require('./config/verifyRuntimeSchema').verifyRuntimeSchema();
    else await ensureSecuritySchema();
    schemaReady = true;
    console.log('Schema de segurança validado e confirmado no banco.');
    return app.listen(PORT, () => {
      console.log(`Servidor backend rodando na porta ${PORT}`);
      console.log(`Ambiente: ${process.env.NODE_ENV || 'development'}`);
      startCloudBackupScheduler();
      startDomainExpirationScheduler();
      require('./services/spfblHistoryScheduler').startSpfblHistoryScheduler();
      require('./services/domainManagerScheduler').startDomainManagerScheduler();
      require('./services/mailreportNotificationScheduler').startMailreportNotificationScheduler();
      require('./services/monitorTelemetryScheduler').startMonitorTelemetryScheduler();
    });
  } catch (error) {
    safeLogError('Falha ao garantir o schema de segurança.', error, { includeStack: false });
    process.exit(1);
  }
};

if (require.main === module) startServer();
module.exports = { app, startServer };
