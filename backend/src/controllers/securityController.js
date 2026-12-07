const db = require('../config/database');
const { getClientIp } = require('../services/clientIpService');
const { isSuperAdmin } = require('../config/security');
const { recordAuditEvent } = require('../services/auditService');
const { normalizeIp, isCidr, ruleTargetMatchesIp, getLoginSecurityPolicy, hasActiveAllowRule } = require('../services/ipSecurityService');
const { normalizeIpv4Cidr } = require('../utils/ipCidr');

const THRESHOLDS = new Set([5, 10, 15]);
const WINDOWS = new Set([10, 15, 30, 60]);
const DURATIONS = new Set([10, 15, 30, 60, 120, 240, 360, 720, 1440]);
const RULE_TYPES = new Set(['block', 'allow', 'temporary_block']);
const NOTIFICATION_ACTIONS = [
  'backup_export_denied',
  'backup_export_failed',
  'backup_restore_denied',
  'backup_restore_dry_run_failed',
  'backup_restore_failed',
  'csrf_denied',
  // Domain Manager: a domain close to (or past) its expiry, for Super Admins who chose to be notified.
  'domain_manager_expiry_alert',
  'ip_access_blocked',
  'ip_block_denied',
  'ip_blocked',
  'login_failed',
  // Monitoring: a new machine enrolled and waits for approval.
  'monitor_agent_pending',
  'mfa_disable_failed',
  'mfa_login_failed',
  'mfa_recovery_code_failed',
  'mfa_recovery_code_used',
  'mfa_setup_failed',
  'new_login_detected',
  'password_reset_email_failed',
  'password_reset_failed',
  'password_reset_mfa_failed',
  'password_reset_requested',
  'password_set_by_admin',
  'smtp_test_email_failed',
  // SPFBL module: a new review request, direct unlocks/blocks by users, and (via the failed status) anything not confirmed.
  'spfbl_block_done',
  'spfbl_review_requested',
  'spfbl_unlock_done',
  'weak_password_rejected'
];
const NOTIFICATION_STATUSES = ['failed', 'denied', 'blocked'];
const STATUS_LABELS = {
  blocked: 'Bloqueado',
  denied: 'Negado',
  failed: 'Falha',
  success: 'Sucesso'
};
const deny = (res) => res.status(403).json({ error: 'Acesso restrito ao Super Admin.' });

const requireSuperAdmin = (req, res) => isSuperAdmin(req.user) || (deny(res), false);
const maskEmail = (value) => {
  const [localPart, domain] = String(value || '').trim().split('@');
  if (!localPart || !domain) return '';
  const [domainName, ...domainSuffix] = domain.split('.');
  const maskedDomain = `${domainName.slice(0, 1)}***${domainSuffix.length ? `.${domainSuffix.join('.')}` : ''}`;
  return `${localPart.slice(0, 1)}***@${maskedDomain}`;
};
const maskIp = (value) => {
  const normalized = String(value || '').trim();
  if (!normalized) return '';
  const embeddedIpv4 = normalized.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (embeddedIpv4) return `${embeddedIpv4[1]}.xxx.xxx.${embeddedIpv4[4]}`;
  if (normalized.includes(':')) return `${normalized.split(':').filter(Boolean).slice(0, 2).join(':')}:…`;
  return '';
};
const notificationContext = (event) => {
  const context = [maskEmail(event.user_email), maskIp(event.ip_address)].filter(Boolean);
  return context.length ? ` (${context.join(' · ')})` : '';
};
// SPFBL events carry the domain in their metadata (never secrets or provider keys); show it, sanitized and bounded.
const spfblDomain = (event) => {
  const domain = typeof event.metadata?.domain === 'string' && /^[a-z0-9.-]{1,253}$/.test(event.metadata.domain) ? event.metadata.domain : '';
  return domain ? ` — ${domain}` : '';
};

const getNotificationContent = (event) => {
  const context = notificationContext(event);
  if (String(event.action).startsWith('spfbl_')) {
    const where = spfblDomain(event);
    const failed = event.status === 'failed';
    const spfbl = {
      spfbl_review_requested: ['Nova solicitação de revisão (SPFBL)', `Uma solicitação aguarda decisão${where}.`],
      spfbl_unlock_done: failed ? ['Desbloqueio SPFBL não concluído', `O SPFBL não confirmou o desbloqueio${where}.`] : ['Desbloqueio direto (SPFBL)', `Um remetente foi desbloqueado${where}${context}.`],
      spfbl_block_done: failed ? ['Bloqueio SPFBL não concluído', `O SPFBL não confirmou o bloqueio${where}.`] : ['Remetente bloqueado (SPFBL)', `Um remetente foi bloqueado${where}${context}.`],
      spfbl_request_release: ['Liberação SPFBL não concluída', `A liberação da solicitação não foi concluída${where}.`],
      spfbl_request_block: ['Bloqueio SPFBL não concluído', `O novo bloqueio da solicitação não foi concluído${where}.`],
      spfbl_request_keep: ['Decisão SPFBL não concluída', `A decisão sobre a solicitação não foi concluída${where}.`]
    };
    if (spfbl[event.action]) return spfbl[event.action];
    return failed ? ['Falha no SPFBL', `Uma operação do módulo SPFBL não foi concluída${where}.`] : ['Evento do SPFBL', 'Evento registrado no módulo SPFBL.'];
  }
  if (event.action === 'domain_manager_expiry_alert') {
    const where = spfblDomain(event);
    const days = Number.isInteger(event.metadata?.days_left) ? event.metadata.days_left : null;
    if (days === null) return ['Alerta de domínio', `Um domínio exige atenção${where}.`];
    if (days < 0) return ['Domínio vencido', `O domínio venceu há ${-days} ${days === -1 ? 'dia' : 'dias'}${where}.`];
    if (days === 0) return ['Domínio vence hoje', `O domínio vence hoje${where}.`];
    return ['Domínio próximo do vencimento', `O domínio vence em ${days} ${days === 1 ? 'dia' : 'dias'}${where}.`];
  }
  if (event.action === 'monitor_agent_pending') {
    // The hostname and the company come from the enrolling machine and from the admin: show them bounded and without control characters.
    const text = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '');
    const host = text(event.metadata?.hostname, 60); const company = text(event.metadata?.company, 40);
    return ['Novo equipamento aguardando aprovação', `${host || 'Um equipamento'}${company ? ` — ${company}` : ''} se registrou e aguarda a sua decisão.`];
  }
  const contentByAction = {
    backup_export_denied: ['Exportação de backup negada', `A tentativa de exportação foi recusada${context}.`],
    backup_export_failed: ['Falha na exportação de backup', 'O backup não pôde ser exportado.'],
    backup_restore_denied: ['Restauração de backup negada', `A tentativa de restauração foi recusada${context}.`],
    backup_restore_dry_run_failed: ['Validação de backup falhou', 'A validação prévia do backup não foi concluída.'],
    backup_restore_failed: ['Restauração de backup falhou', 'O backup não pôde ser restaurado.'],
    csrf_denied: ['Requisição de segurança negada', `Uma requisição sem validação CSRF foi recusada${context}.`],
    ip_access_blocked: ['Acesso bloqueado por IP', `A política de segurança bloqueou uma tentativa${context}.`],
    ip_block_denied: ['Bloqueio de IP negado', 'Uma tentativa de criar regra de bloqueio foi recusada.'],
    ip_blocked: ['IP bloqueado', `Um endereço foi bloqueado pela política de segurança${context}.`],
    login_failed: ['Falha de login', `Uma tentativa de acesso foi recusada${context}.`],
    mfa_disable_failed: ['Falha ao desativar MFA', `A tentativa de desativar MFA não foi concluída${context}.`],
    mfa_login_failed: ['Falha na validação MFA', `Uma tentativa de autenticação MFA foi recusada${context}.`],
    mfa_recovery_code_failed: ['Falha no código de recuperação MFA', `Uma tentativa de recuperação MFA foi recusada${context}.`],
    mfa_recovery_code_used: ['Código de recuperação MFA usado', `Um código de recuperação MFA foi utilizado com sucesso${context}.`],
    mfa_setup_failed: ['Configuração MFA falhou', `A configuração de MFA não foi concluída${context}.`],
    new_login_detected: ['Novo login detectado', `Uma nova sessão autenticada foi registrada${context}.`],
    password_reset_email_failed: ['Falha no e-mail de recuperação', 'O e-mail de recuperação de acesso não pôde ser enviado.'],
    password_reset_failed: ['Recuperação de acesso falhou', `A recuperação de acesso não foi concluída${context}.`],
    password_reset_mfa_failed: ['Recuperação MFA falhou', `A validação MFA da recuperação de acesso foi recusada${context}.`],
    password_reset_requested: ['Recuperação de acesso solicitada', 'Uma solicitação de recuperação de acesso foi registrada.'],
    password_set_by_admin: ['Senha de usuário redefinida', `Um Super Admin definiu a senha de login de outra conta${context}.`],
    smtp_test_email_failed: ['Teste SMTP falhou', 'Não foi possível enviar o e-mail de teste.'],
    weak_password_rejected: ['Senha fora da política', `Uma senha que não atende à política foi recusada${context}.`]
  };
  if (contentByAction[event.action]) return contentByAction[event.action];
  if (event.status === 'denied') return ['Acesso negado', `Uma operação protegida foi recusada${context}.`];
  if (event.status === 'failed') return ['Falha operacional', 'Uma operação do sistema não foi concluída.'];
  return ['Evento de segurança', 'Evento registrado no sistema.'];
};
const formatSecurityNotification = (event) => {
  const [title, summary] = getNotificationContent(event);
  const severity = event.status === 'failed'
    ? 'error'
    : event.status === 'denied' || event.status === 'blocked' || ['ip_blocked', 'ip_access_blocked', 'domain_manager_expiry_alert', 'monitor_agent_pending'].includes(event.action)
      ? 'warning'
      : event.status === 'success'
        ? 'success'
        : 'info';
  return {
    id: event.id,
    title: title.slice(0, 60),
    summary: summary.slice(0, 120),
    created_at: event.created_at,
    severity,
    status_label: ['domain_manager_expiry_alert', 'monitor_agent_pending'].includes(event.action) ? 'Atenção' : STATUS_LABELS[event.status] || 'Informação',
    // SPFBL events open the module (requests for new requests, audit otherwise); everything else opens the system audit.
    target_url: event.action === 'domain_manager_expiry_alert'
      ? '/domains'
      : event.action === 'monitor_agent_pending'
      ? '/monitoring'
      : String(event.action).startsWith('spfbl_')
      ? `/mailreport?tab=${event.action === 'spfbl_review_requested' ? 'requests' : 'audit'}`
      : `/settings?section=audit&audit_action=${encodeURIComponent(event.action)}`
  };
};
const parseDate = (value, endOfDay = false) => {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
};

const getPolicy = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  return res.json({ policy: await getLoginSecurityPolicy() });
};

const updatePolicy = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const next = {
    auto_block_enabled: req.body?.auto_block_enabled,
    failed_attempts_threshold: Number(req.body?.failed_attempts_threshold),
    observation_window_minutes: Number(req.body?.observation_window_minutes),
    block_duration_minutes: Number(req.body?.block_duration_minutes)
  };
  if (typeof next.auto_block_enabled !== 'boolean' || !THRESHOLDS.has(next.failed_attempts_threshold) || !WINDOWS.has(next.observation_window_minutes) || !DURATIONS.has(next.block_duration_minutes)) {
    return res.status(400).json({ error: 'Valores de política inválidos.' });
  }
  const previous = await getLoginSecurityPolicy();
  const result = await db.query(
    `UPDATE login_security_policy SET auto_block_enabled = $1, failed_attempts_threshold = $2,
       observation_window_minutes = $3, block_duration_minutes = $4, updated_by = $5,
       updated_by_email = $6, updated_at = CURRENT_TIMESTAMP WHERE id = 1 RETURNING *`,
    [next.auto_block_enabled, next.failed_attempts_threshold, next.observation_window_minutes, next.block_duration_minutes, req.user.id, req.user.email]
  );
  await recordAuditEvent({ user: req.user, action: 'login_security_policy_updated', status: 'success', req, metadata: { previous, next } });
  return res.json({ policy: result.rows[0] });
};

const getScreenProtection = async (_req, res) => {
  const policy = await getLoginSecurityPolicy();
  return res.json({ enabled: policy?.screen_protection_enabled !== false });
};

const updateScreenProtection = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  if (typeof req.body?.enabled !== 'boolean') {
    return res.status(400).json({ error: 'Estado da proteção de tela inválido.' });
  }

  const previous = await getLoginSecurityPolicy();
  const result = await db.query(
    `UPDATE login_security_policy
     SET screen_protection_enabled = $1, updated_by = $2, updated_by_email = $3,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = 1
     RETURNING screen_protection_enabled`,
    [req.body.enabled, req.user.id, req.user.email]
  );
  const enabled = result.rows[0]?.screen_protection_enabled !== false;
  await recordAuditEvent({
    user: req.user,
    action: 'login_security_policy_updated',
    status: 'success',
    req,
    metadata: {
      previous: { screen_protection_enabled: previous?.screen_protection_enabled !== false },
      next: { screen_protection_enabled: enabled }
    }
  });
  return res.json({ enabled });
};

const getLoginFailures = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const values = [];
  const conditions = ["action = 'login_failed'", 'ip_address IS NOT NULL'];
  const add = (sql, value) => { values.push(value); conditions.push(sql.replace('?', `$${values.length}`)); };
  const ip = String(req.query.ip || '').trim();
  const email = String(req.query.user_email || '').trim();
  const from = parseDate(String(req.query.date_from || '').trim());
  const to = parseDate(String(req.query.date_to || '').trim(), true);
  if ((req.query.date_from && !from) || (req.query.date_to && !to) || (from && to && from > to)) return res.status(400).json({ error: 'Filtro de data inválido.' });
  if (ip) add('ip_address ILIKE ?', `%${ip}%`);
  if (email) add("COALESCE(metadata->>'email_attempted', user_email, '') ILIKE ?", `%${email}%`);
  if (from) add('created_at >= ?', from.toISOString());
  if (to) add('created_at <= ?', to.toISOString());
  const where = `WHERE ${conditions.join(' AND ')}`;
  const count = await db.query(`SELECT COUNT(DISTINCT ip_address)::integer AS total FROM system_audit_events ${where}`, values);
  const result = await db.query(
    `SELECT events.ip_address,
            (ARRAY_AGG(COALESCE(events.metadata->>'country', '-') ORDER BY events.created_at DESC))[1] AS country,
            (ARRAY_AGG(COALESCE(events.metadata->>'email_attempted', events.user_email) ORDER BY events.created_at DESC))[1] AS latest_email_attempted,
            MIN(events.created_at) AS first_attempt_at, MAX(events.created_at) AS last_attempt_at,
            COUNT(*)::integer AS attempt_count,
            'normal'::text AS status
     FROM system_audit_events events
     ${where.replaceAll('action', 'events.action').replaceAll('ip_address', 'events.ip_address').replaceAll('metadata', 'events.metadata').replaceAll('user_email', 'events.user_email').replaceAll('created_at', 'events.created_at')}
     GROUP BY events.ip_address ORDER BY MAX(events.created_at) DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, limit, (page - 1) * limit]
  );
  const activeRules = await db.query(`SELECT * FROM ip_security_rules WHERE is_active = TRUE AND (rule_type IN ('allow', 'block') OR (rule_type = 'temporary_block' AND expires_at > CURRENT_TIMESTAMP))`);
  const items = result.rows.map((item) => {
    const matching = activeRules.rows.filter((rule) => ruleTargetMatchesIp(rule.ip_address, item.ip_address));
    const status = matching.some((rule) => rule.rule_type === 'allow') ? 'whitelisted'
      : matching.some((rule) => rule.rule_type === 'block') ? 'permanently_blocked'
        : matching.some((rule) => rule.rule_type === 'temporary_block') ? 'temporary_blocked' : 'normal';
    return { ...item, status };
  });
  const total = count.rows[0]?.total || 0;
  return res.json({ items, pagination: { page, limit, total, total_pages: Math.ceil(total / limit) } });
};

const createRuleRecord = async ({ req, ipAddress, ruleType, reason, durationMinutes }) => {
  if (ruleType !== 'allow' && ruleTargetMatchesIp(ipAddress, getClientIp(req))) throw Object.assign(new Error('O IP atual do Super Admin não pode ser bloqueado por esta regra.'), { status: 400 });
  if (ruleType !== 'allow' && await hasActiveAllowRule(ipAddress)) throw Object.assign(new Error('Whitelist ativa prevalece; remova-a antes de bloquear.'), { status: 409 });
  if (ruleType === 'temporary_block' && !DURATIONS.has(durationMinutes)) throw Object.assign(new Error('Duração inválida.'), { status: 400 });
  const expiresAt = ruleType === 'temporary_block' ? new Date(Date.now() + durationMinutes * 60000) : null;
  const result = await db.query(
    `INSERT INTO ip_security_rules (ip_address, rule_target_type, rule_type, reason, expires_at, created_by, created_by_email)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [ipAddress, isCidr(ipAddress) ? 'cidr' : 'ip', ruleType, reason || null, expiresAt, req.user.id, req.user.email]
  );
  await recordAuditEvent({ user: req.user, action: ruleType === 'allow' ? 'ip_whitelisted' : 'ip_blocked', status: 'success', req, metadata: { rule_target: ipAddress, rule_target_type: isCidr(ipAddress) ? 'cidr' : 'ip', rule_type: ruleType, reason: reason || null, rule_id: result.rows[0].id } });
  return result.rows[0];
};

const createIpRule = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const ipAddress = normalizeIpv4Cidr(req.body?.rule_target || req.body?.ip_address);
  const ruleType = String(req.body?.rule_type || '');
  const reason = String(req.body?.reason || '').slice(0, 500);
  if (!ipAddress) {
    return res.status(400).json({
      error: 'INVALID_IP_CIDR',
      message: 'Informe um IP ou CIDR válido.'
    });
  }
  if (!RULE_TYPES.has(ruleType)) return res.status(400).json({ error: 'Tipo de regra inválido.' });
  try {
    return res.status(201).json({ rule: await createRuleRecord({ req, ipAddress, ruleType, reason, durationMinutes: Number(req.body?.duration_minutes) }) });
  } catch (error) {
    await recordAuditEvent({ user: req.user, action: 'ip_block_denied', status: 'denied', req, metadata: { rule_target: ipAddress, rule_target_type: isCidr(ipAddress) ? 'cidr' : 'ip', rule_type: ruleType, reason: reason || null } });
    return res.status(error.status || 500).json({ error: error.status ? error.message : 'Não foi possível criar a regra.' });
  }
};

const listIpRules = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const values = [];
  const conditions = [];
  const add = (sql, value) => { values.push(value); conditions.push(sql.replace('?', `$${values.length}`)); };
  if (req.query.ip_address) add('ip_address ILIKE ?', `%${String(req.query.ip_address).slice(0, 100)}%`);
  if (req.query.rule_type) {
    if (!RULE_TYPES.has(req.query.rule_type)) return res.status(400).json({ error: 'Tipo de regra inválido.' });
    add('rule_type = ?', req.query.rule_type);
  }
  if (req.query.is_active !== undefined) add('is_active = ?', req.query.is_active === 'true');
  const result = await db.query(`SELECT * FROM ip_security_rules ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 500`, values);
  return res.json({ rules: result.rows });
};

const deactivateIpRule = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const result = await db.query('UPDATE ip_security_rules SET is_active = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND is_active = TRUE RETURNING *', [req.params.id]);
  if (!result.rows[0]) return res.status(404).json({ error: 'Regra ativa não encontrada.' });
  const rule = result.rows[0];
  await recordAuditEvent({ user: req.user, action: rule.rule_type === 'allow' ? 'ip_whitelist_removed' : 'ip_unblocked', status: 'success', req, metadata: { rule_target: rule.ip_address, rule_target_type: rule.rule_target_type || (rule.ip_address.includes('/') ? 'cidr' : 'ip'), rule_type: rule.rule_type, reason: rule.reason || null, rule_id: rule.id } });
  return res.json({ rule });
};

const blockFromAudit = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const event = await db.query('SELECT ip_address FROM system_audit_events WHERE id = $1', [req.body?.audit_event_id]);
  const ipAddress = normalizeIp(event.rows[0]?.ip_address);
  const ruleType = String(req.body?.rule_type || '');
  const reason = String(req.body?.reason || '').slice(0, 500);
  if (!ipAddress || !new Set(['block', 'temporary_block']).has(ruleType)) return res.status(400).json({ error: 'Evento ou tipo de regra inválido.' });
  try {
    return res.status(201).json({ rule: await createRuleRecord({ req, ipAddress, ruleType, reason, durationMinutes: Number(req.body?.duration_minutes) }) });
  } catch (error) {
    await recordAuditEvent({ user: req.user, action: 'ip_block_denied', status: 'denied', req, metadata: { rule_target: ipAddress, rule_target_type: 'ip', rule_type: ruleType, reason: reason || null } });
    return res.status(error.status || 500).json({ error: error.status ? error.message : 'Não foi possível criar a regra.' });
  }
};

const getSecurityNotifications = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const state = await db.query(
    `SELECT security_notifications_seen_at
     FROM user_notification_state
     WHERE user_id = $1`,
    [req.user.id]
  );
  const lastSeenAt = state.rows[0]?.security_notifications_seen_at || new Date(0).toISOString();
  const result = await db.query(
    `SELECT id, action, status, user_email, ip_address, metadata, created_at,
            (COUNT(*) FILTER (WHERE created_at > $3::timestamptz) OVER())::integer AS unread_count
     FROM system_audit_events
     WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'
       AND (status = ANY($1::text[]) OR action = ANY($2::text[]))
     ORDER BY created_at DESC
     LIMIT 10`,
    [NOTIFICATION_STATUSES, NOTIFICATION_ACTIONS, lastSeenAt]
  );
  const rows = result.rows.slice(0, 10);
  return res.json({
    unread_count: Number(rows[0]?.unread_count || 0),
    last_seen_at: state.rows[0]?.security_notifications_seen_at || null,
    items: rows.map(formatSecurityNotification)
  });
};

const markSecurityNotificationsSeen = async (req, res) => {
  if (!requireSuperAdmin(req, res)) return;
  const requestedSeenThrough = new Date(req.body?.seen_through);
  if (Number.isNaN(requestedSeenThrough.getTime())) {
    return res.status(400).json({ error: 'Timestamp da notificação inválido.' });
  }
  const seenThrough = new Date(Math.min(requestedSeenThrough.getTime(), Date.now()));
  const result = await db.query(
    `INSERT INTO user_notification_state (
       user_id, security_notifications_seen_at, updated_at
     ) VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE
     SET security_notifications_seen_at = GREATEST(
           user_notification_state.security_notifications_seen_at,
           EXCLUDED.security_notifications_seen_at
         ),
         updated_at = CURRENT_TIMESTAMP
     RETURNING security_notifications_seen_at`,
    [req.user.id, seenThrough.toISOString()]
  );
  return res.json({
    unread_count: 0,
    last_seen_at: result.rows[0].security_notifications_seen_at
  });
};

module.exports = {
  NOTIFICATION_ACTIONS,
  NOTIFICATION_STATUSES,
  formatSecurityNotification,
  getPolicy,
  updatePolicy,
  getScreenProtection,
  updateScreenProtection,
  getLoginFailures,
  createIpRule,
  listIpRules,
  deactivateIpRule,
  blockFromAudit,
  getSecurityNotifications,
  markSecurityNotificationsSeen
};
