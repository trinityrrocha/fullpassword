const { getService, NotificationError } = require('../services/mailreportNotificationService');
const { SmtpSettingsError } = require('../services/smtpSettingsService');
const { EmailDeliveryError } = require('../services/emailService');
const { recordAuditEvent } = require('../services/auditService');
const { safeLogError } = require('../utils/safeLogger');

// Super Admin only (the router enforces it). Nothing here returns an e-mail body or a secret.
const SEND_COOLDOWN_MS = 30 * 1000;
const lastSend = new Map();

const fail = (res, error, what) => {
  if (error instanceof NotificationError) return res.status(error.statusCode).json({ code: error.code, error: error.message });
  if (error instanceof SmtpSettingsError) return res.status(409).json({ code: 'SMTP_NOT_READY', error: 'Configure e ative o envio de e-mail (SMTP) em Configurações antes de enviar.' });
  if (error instanceof EmailDeliveryError) return res.status(502).json({ code: 'EMAIL_DELIVERY_FAILED', error: 'O servidor de e-mail recusou ou não concluiu o envio.' });
  safeLogError(`Falha em ${what} das notificações do Mailreport.`, { name: error?.name, code: error?.code }, { includeStack: false });
  return res.status(500).json({ error: 'Não foi possível concluir a operação.' });
};
const audit = (req, action, status, metadata) => recordAuditEvent({ user: req.user, action, status, req, metadata }).catch(() => {});

const getSettings = async (_req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); return res.status(200).json({ settings: await getService().readSettings() }); } catch (error) { return fail(res, error, 'a leitura'); }
};
const saveSettings = async (req, res) => {
  try {
    const settings = await getService().saveSettings(req.body);
    await audit(req, 'mailreport_notification_settings_updated', 'success', { times: settings.digest_times.length, weekly_day: settings.weekly_day });
    return res.status(200).json({ settings });
  } catch (error) { await audit(req, 'mailreport_notification_settings_updated', 'failed', { reason: error?.code || 'internal_error' }); return fail(res, error, 'o salvamento'); }
};
const getUser = async (req, res) => {
  try { res.setHeader('Cache-Control', 'no-store'); return res.status(200).json({ notifications: await getService().getUserPrefs(req.params.id) }); } catch (error) { return fail(res, error, 'a leitura'); }
};
const saveUser = async (req, res) => {
  try {
    const notifications = await getService().saveUserPrefs(req.params.id, req.body);
    await audit(req, 'mailreport_notification_prefs_updated', 'success', { target_user: req.params.id, mailreport: notifications.mailreport_enabled, reputation: notifications.reputation_enabled });
    return res.status(200).json({ notifications });
  } catch (error) { await audit(req, 'mailreport_notification_prefs_updated', 'failed', { target_user: req.params.id, reason: error?.code || 'internal_error' }); return fail(res, error, 'o salvamento'); }
};
const sendUser = async (req, res) => {
  const key = `${req.params.id}:${req.body?.kind}:${req.body?.days ?? ''}`;
  const last = lastSend.get(key) || 0;
  // 409 and not 429: the front end replaces every 429 message with a generic one.
  if (Date.now() - last < SEND_COOLDOWN_MS) return res.status(409).json({ code: 'MAILREPORT_SEND_TOO_SOON', error: 'Aguarde alguns segundos antes de enviar de novo.' });
  lastSend.set(key, Date.now());
  try {
    const result = await getService().sendNow(req.params.id, req.body?.kind, { days: req.body?.days });
    await audit(req, 'mailreport_notification_sent', 'success', { target_user: req.params.id, kind: result.kind, days: result.days });
    return res.status(200).json({ sent: true, ...result });
  } catch (error) {
    lastSend.delete(key);
    await audit(req, 'mailreport_notification_sent', 'failed', { target_user: req.params.id, kind: req.body?.kind, reason: error?.code || 'internal_error' });
    return fail(res, error, 'o envio');
  }
};

module.exports = { getSettings, saveSettings, getUser, saveUser, sendUser };
