const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const { getClientIpRateLimitKey } = require('../services/clientIpService');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const RATE_LIMIT_MESSAGE = 'Muitas requisições. Aguarde alguns instantes e tente novamente.';
const SMTP_TEST_RATE_LIMIT_MESSAGE = 'Limite de testes SMTP atingido. Aguarde alguns minutos antes de tentar novamente.';
const PASSWORD_RESET_RATE_LIMIT_MESSAGE = 'Muitas tentativas de recuperação. Aguarde alguns minutos e tente novamente.';
const SHORT_RATE_LIMIT_MESSAGE = 'Muitas tentativas em pouco tempo. Aguarde alguns segundos e tente novamente.';

const hashRateLimitValue = (value) => (
  crypto.createHash('sha256').update(String(value || '').trim().toLowerCase()).digest('hex')
);

const passwordResetRateLimitResponse = {
  code: 'PASSWORD_RESET_RATE_LIMITED',
  error: PASSWORD_RESET_RATE_LIMIT_MESSAGE,
  message: PASSWORD_RESET_RATE_LIMIT_MESSAGE
};

const createPasswordResetLimiter = ({ limit, keyGenerator }) => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator,
  message: passwordResetRateLimitResponse
});

const createWriteRateLimiter = ({
  windowMs,
  limit,
  code = 'RATE_LIMIT_EXCEEDED',
  message = RATE_LIMIT_MESSAGE,
  keyPrefix = 'write',
  keyGenerator
}) => rateLimit({
  windowMs,
  limit,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => !MUTATING_METHODS.has(req.method),
  keyGenerator: keyGenerator || ((req) => `${keyPrefix}:${req.user?.id || getClientIpRateLimitKey(req)}`),
  message: {
    code,
    error: message,
    message
  },
  handler: (req, res, _next, options) => {
    const resetTime = req.rateLimit?.resetTime instanceof Date
      ? req.rateLimit.resetTime.getTime()
      : Date.now() + windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetTime - Date.now()) / 1000));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(options.statusCode).json({
      ...options.message,
      retry_after_seconds: retryAfterSeconds
    });
  }
});

const generalWriteLimiter = createWriteRateLimiter({
  windowMs: 60 * 1000,
  limit: 60
});

const vaultWriteLimiter = createWriteRateLimiter({
  windowMs: 60 * 1000,
  limit: 30
});

const sensitiveOperationLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyPrefix: 'sensitive-operation'
});

const cloudBackupConfigLimiter = createWriteRateLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  code: 'CLOUD_BACKUP_CONFIG_RATE_LIMITED',
  message: SHORT_RATE_LIMIT_MESSAGE,
  keyPrefix: 'cloud-backup-config'
});

const cloudBackupOperationLimiter = createWriteRateLimiter({
  windowMs: 60 * 1000,
  limit: 5,
  code: 'CLOUD_BACKUP_OPERATION_RATE_LIMITED',
  message: SHORT_RATE_LIMIT_MESSAGE,
  keyPrefix: 'cloud-backup-operation'
});

const systemUpdateLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  code: 'SYSTEM_UPDATE_RATE_LIMITED',
  message: SHORT_RATE_LIMIT_MESSAGE,
  keyPrefix: 'system-update'
});

const domainManagerSyncLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  code: 'DOMAIN_MANAGER_SYNC_RATE_LIMITED',
  message: 'Limite de sincronizações atingido. Aguarde alguns minutos antes de tentar novamente.'
});

const spfblTestLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  code: 'SPFBL_TEST_RATE_LIMITED',
  message: 'Limite de testes do SPFBL atingido. Aguarde alguns minutos antes de tentar novamente.'
});

// Requests and decisions are deliberate, low-volume actions; this only bounds abuse, it must not get in the way of a review session.
const spfblActionLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  code: 'SPFBL_ACTION_RATE_LIMITED',
  message: 'Muitas ações no SPFBL em pouco tempo. Aguarde alguns minutos antes de continuar.'
});

// Each manual lookup contacts a registry and the domain's own server: bounded per account/IP, on top of the per-domain cooldown.
// Monitor Agent enrolment is unauthenticated: tight, per client address.
const monitorEnrollLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyPrefix: 'monitor-enroll',
  code: 'MONITOR_ENROLL_RATE_LIMITED',
  message: 'Muitas tentativas de registro. Aguarde alguns minutos.'
});
// Heartbeats: per agent (several agents can share one office address), generous for a 10 s interval plus retries.
// The public install page reads a link's company name. Tokens are 256-bit, so guessing is hopeless; this only bounds noise.
const monitorInstallInfoLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  keyPrefix: 'monitor-install-info',
  code: 'MONITOR_INSTALL_INFO_RATE_LIMITED',
  message: 'Muitas consultas. Aguarde alguns minutos.'
});
const monitorAgentLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 400,
  code: 'MONITOR_AGENT_RATE_LIMITED',
  message: 'Muitas requisições do agente.',
  keyGenerator: (req) => `monitor-agent:${String(req.get('x-fp-agent') || '').slice(0, 36)}:${getClientIpRateLimitKey(req)}`
});

// Per agent (not per address): many agents behind one office NAT must not starve each other. 1 flush a minute is 15 per 15 min; the rest is room for queue catch-up.
const monitorTelemetryLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  code: 'MONITOR_TELEMETRY_RATE_LIMITED',
  message: 'Muitas requisições de telemetria do agente.',
  keyGenerator: (req) => `monitor-telemetry:${String(req.get('x-fp-agent') || '').slice(0, 36)}:${getClientIpRateLimitKey(req)}`
});

const domainManagerLookupLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  code: 'DOMAIN_MANAGER_LOOKUP_RATE_LIMITED',
  message: 'Muitas consultas de domínio em pouco tempo. Aguarde alguns minutos antes de tentar novamente.'
});

const smtpTestLimiter = createWriteRateLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  code: 'SMTP_TEST_RATE_LIMITED',
  message: SMTP_TEST_RATE_LIMIT_MESSAGE
});

const passwordResetRequestIpLimiter = createPasswordResetLimiter({
  limit: 3,
  keyGenerator: (req) => `password-reset-request-ip:${getClientIpRateLimitKey(req)}`
});

const passwordResetRequestLimiter = createPasswordResetLimiter({
  limit: 3,
  keyGenerator: (req) => (
    `password-reset-request-email:${hashRateLimitValue(req.body?.email)}`
  )
});

const passwordResetValidateLimiter = createPasswordResetLimiter({
  limit: 20,
  keyGenerator: (req) => `password-reset-validate:${getClientIpRateLimitKey(req)}`
});

const passwordResetCompleteLimiter = createPasswordResetLimiter({
  limit: 5,
  keyGenerator: (req) => (
    `password-reset-complete:${getClientIpRateLimitKey(req)}:${hashRateLimitValue(req.body?.token)}`
  )
});

module.exports = {
  RATE_LIMIT_MESSAGE,
  SMTP_TEST_RATE_LIMIT_MESSAGE,
  PASSWORD_RESET_RATE_LIMIT_MESSAGE,
  SHORT_RATE_LIMIT_MESSAGE,
  createWriteRateLimiter,
  generalWriteLimiter,
  vaultWriteLimiter,
  sensitiveOperationLimiter,
  cloudBackupConfigLimiter,
  cloudBackupOperationLimiter,
  systemUpdateLimiter,
  smtpTestLimiter,
  spfblTestLimiter,
  domainManagerSyncLimiter,
  spfblActionLimiter,
  domainManagerLookupLimiter,
  monitorEnrollLimiter,
  monitorInstallInfoLimiter,
  monitorAgentLimiter,
  monitorTelemetryLimiter,
  passwordResetRequestIpLimiter,
  passwordResetRequestLimiter,
  passwordResetValidateLimiter,
  passwordResetCompleteLimiter
};
