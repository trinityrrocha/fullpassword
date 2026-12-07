const db = require('../config/database');
const emailService = require('./emailService');
const { classifyResult } = require('./spfblSentService');
const { BLOCKED } = require('./spfblHistoryRepository');
const { isLegitimateBlockedEmail, dedupeAddresses } = require('./mailreportValidSenders');
const { buildDigest, buildWeekly } = require('./mailreportReportBuilder');
const { describeCause } = require('./mailreportFailureCauses');

// Mailreport notifications. Who gets what: a user receives them only when a Super Admin switched them on for that account (off by default), and
// only about the domains that account may see (all of them for a Super Admin). The schedule is global: several daily times (the daily report)
// and one weekday and time (the weekly report), all in Brasília time. Slots are claimed in the database before anything is sent, so a
// restart or a second instance never sends twice.
const TZ = 'America/Sao_Paulo';
const MAX_TIMES = 8;
const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const DAY_MS = 86400 * 1000;
const MAX_CATCH_UP_MS = 48 * 3600 * 1000;
const READ_LIMIT = 5000;
const SAMPLE_LIMIT = 40;
const KINDS = Object.freeze(['digest', 'weekly', 'custom']);
const CUSTOM_DAYS = Object.freeze([7, 15, 30]);
const CATEGORY_BY_RESULT = Object.freeze({ BANNED: 'banimento', FLAG: 'banimento', BLOCK: 'segurança', REJECT: 'segurança', INEXISTENT: 'inexistência', GREYLIST: 'inexistência' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class NotificationError extends Error {
  constructor(message, code, statusCode = 422) { super(message); this.name = 'NotificationError'; this.code = code; this.statusCode = statusCode; }
}

// ---- schedule (global) ----------------------------------------------------------------------------------------------------------
const normalizeSettings = (input) => {
  const times = Array.isArray(input?.digest_times) ? [...new Set(input.digest_times.map((t) => (typeof t === 'string' ? t.trim() : '')))] : null;
  if (!times || times.length < 1 || times.length > MAX_TIMES || !times.every((t) => TIME_RE.test(t))) throw new NotificationError(`Informe de 1 a ${MAX_TIMES} horários no formato HH:MM.`, 'MAILREPORT_TIMES_INVALID');
  const day = Number(input.weekly_day);
  if (!Number.isInteger(day) || day < 0 || day > 6) throw new NotificationError('Escolha o dia da semana do relatório semanal.', 'MAILREPORT_WEEKDAY_INVALID');
  const weeklyTime = typeof input.weekly_time === 'string' ? input.weekly_time.trim() : '';
  if (!TIME_RE.test(weeklyTime)) throw new NotificationError('Informe o horário do relatório semanal no formato HH:MM.', 'MAILREPORT_TIMES_INVALID');
  return { digest_times: times.sort(), weekly_day: day, weekly_time: weeklyTime };
};

const createService = ({ queryable = db, send = emailService.sendEmail, now = Date.now } = {}) => {
  const readSettings = async () => {
    const row = (await queryable.query('SELECT digest_times, weekly_day, weekly_time FROM mailreport_notification_settings WHERE id = 1')).rows[0];
    return { digest_times: [...(row?.digest_times || ['08:00'])].sort(), weekly_day: Number(row?.weekly_day ?? 1), weekly_time: row?.weekly_time || '08:00' };
  };
  const saveSettings = async (input) => {
    const next = normalizeSettings(input);
    await queryable.query(
      `INSERT INTO mailreport_notification_settings (id, digest_times, weekly_day, weekly_time) VALUES (1, $1::text[], $2, $3)
       ON CONFLICT (id) DO UPDATE SET digest_times = EXCLUDED.digest_times, weekly_day = EXCLUDED.weekly_day, weekly_time = EXCLUDED.weekly_time, updated_at = CURRENT_TIMESTAMP`,
      [next.digest_times, next.weekly_day, next.weekly_time]);
    return next;
  };

  // ---- per-user preferences and what each account may receive ------------------------------------------------------------------
  const loadUser = async (userId) => {
    if (!UUID.test(String(userId))) throw new NotificationError('Usuário não encontrado.', 'MAILREPORT_USER_NOT_FOUND', 404);
    const user = (await queryable.query('SELECT id, name, email, is_active, is_super_admin FROM users WHERE id = $1', [userId])).rows[0];
    if (!user) throw new NotificationError('Usuário não encontrado.', 'MAILREPORT_USER_NOT_FOUND', 404);
    return user;
  };
  // The domains an account may see: the same rule as the screens (active domains only, resolved now).
  const mailreportDomains = async (user) => {
    if (user.is_super_admin === true) return (await queryable.query('SELECT name FROM spfbl_domains WHERE active ORDER BY name')).rows.map((r) => r.name);
    return (await queryable.query(
      `SELECT d.name FROM spfbl_user_domains ud JOIN spfbl_user_access a ON a.user_id = ud.user_id JOIN spfbl_domains d ON d.id = ud.domain_id
        WHERE ud.user_id = $1 AND d.active ORDER BY d.name`, [user.id])).rows.map((r) => r.name);
  };
  const reputationDomains = async (user) => {
    if (user.is_super_admin === true) return (await queryable.query('SELECT id, name FROM dm_domains WHERE active ORDER BY name')).rows;
    return (await queryable.query(
      `SELECT d.id, d.name FROM dm_user_domains ud JOIN dm_user_access a ON a.user_id = ud.user_id JOIN dm_domains d ON d.id = ud.domain_id
        WHERE ud.user_id = $1 AND d.active ORDER BY d.name`, [user.id])).rows;
  };
  const eligibility = async (user) => {
    const [mr, dm] = await Promise.all([mailreportDomains(user), reputationDomains(user)]);
    const mailreportModule = (await queryable.query("SELECT enabled FROM system_modules WHERE module_key = 'spfbl'")).rows[0]?.enabled === true;
    const dmModule = (await queryable.query("SELECT enabled FROM system_modules WHERE module_key = 'domain_manager'")).rows[0]?.enabled === true;
    const hasMr = user.is_super_admin === true || (await queryable.query('SELECT 1 FROM spfbl_user_access WHERE user_id = $1', [user.id])).rows.length > 0;
    const hasDm = user.is_super_admin === true || (await queryable.query('SELECT 1 FROM dm_user_access WHERE user_id = $1', [user.id])).rows.length > 0;
    return { mailreport: mailreportModule && hasMr, reputation: dmModule && hasDm, mailreportDomains: mr, reputationDomains: dm };
  };
  const getUserPrefs = async (userId) => {
    const user = await loadUser(userId);
    const row = (await queryable.query('SELECT mailreport_enabled, reputation_enabled, last_digest_at FROM user_mail_notifications WHERE user_id = $1', [user.id])).rows[0];
    const e = await eligibility(user);
    return {
      user_id: user.id, mailreport_enabled: row?.mailreport_enabled === true, reputation_enabled: row?.reputation_enabled === true,
      last_digest_at: row?.last_digest_at ? new Date(row.last_digest_at).toISOString() : null,
      can_mailreport: e.mailreport && user.is_active === true, can_reputation: e.reputation && user.is_active === true,
      active: user.is_active === true,
      // What the reports of this account cover (names only), so the screens can show it before sending.
      mailreport_domains: e.mailreportDomains, reputation_domains: e.reputationDomains.map((d) => d.name)
    };
  };
  const saveUserPrefs = async (userId, input) => {
    const user = await loadUser(userId);
    if (typeof input?.mailreport_enabled !== 'boolean' || typeof input?.reputation_enabled !== 'boolean') throw new NotificationError('Dados de notificação inválidos.', 'MAILREPORT_PREFS_INVALID', 400);
    const e = await eligibility(user);
    if (user.is_active !== true && (input.mailreport_enabled || input.reputation_enabled)) throw new NotificationError('Ative a conta do usuário para ligar notificações.', 'MAILREPORT_USER_INACTIVE', 409);
    if (input.mailreport_enabled && !e.mailreport) throw new NotificationError('O usuário não tem acesso ao Mailreport.', 'MAILREPORT_NO_ACCESS', 409);
    if (input.reputation_enabled && !e.reputation) throw new NotificationError('O usuário não tem acesso ao Domain Manager.', 'MAILREPORT_NO_ACCESS', 409);
    await queryable.query(
      `INSERT INTO user_mail_notifications (user_id, mailreport_enabled, reputation_enabled) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET mailreport_enabled = EXCLUDED.mailreport_enabled, reputation_enabled = EXCLUDED.reputation_enabled, updated_at = CURRENT_TIMESTAMP`,
      [user.id, input.mailreport_enabled, input.reputation_enabled]);
    return getUserPrefs(user.id);
  };

  // ---- data ------------------------------------------------------------------------------------------------------------------------
  const describeRow = (row) => describeCause(classifyResult(row.event_type, row.detail?.message, 'out'));
  const causeOf = (row) => describeRow(row).label;
  const sentCounts = async (domains, since, until) => (await queryable.query(
    `SELECT count(*) FILTER (WHERE event_type = 'success')::int AS sent, count(*) FILTER (WHERE event_type = 'failure')::int AS failed,
            count(*) FILTER (WHERE event_type = 'defer')::int AS deferred
       FROM spfbl_sent_records WHERE direction = 'out' AND sender_domain = ANY($1::text[]) AND sent_at >= $2 AND sent_at < $3`, [domains, since, until])).rows[0];
  // A deferral ("Servidor de destino não respondeu") did not reach the recipient either, so it is reported with the failures.
  const failureRows = async (domains, since, until, limit) => (await queryable.query(
    `SELECT sent_at, sender, recipient, event_type, detail FROM spfbl_sent_records
      WHERE direction = 'out' AND event_type IN ('failure', 'defer') AND sender_domain = ANY($1::text[]) AND sent_at >= $2 AND sent_at < $3 ORDER BY sent_at DESC LIMIT $4`,
    [domains, since, until, limit])).rows;
  // One line per sender and recipient with how many errors it had: thousands of identical rows become a short, readable list.
  const groupFailures = (rows) => {
    const groups = new Map();
    for (const r of rows) {
      const key = `${String(r.sender || '').trim().toLowerCase()}\u0000${String(r.recipient || '').trim().toLowerCase()}`;
      let g = groups.get(key);
      if (!g) { g = { sender: r.sender, recipient: r.recipient, count: 0, at: r.sent_at, causes: new Map(), review: false }; groups.set(key, g); }
      g.count += 1;
      if (new Date(r.sent_at) > new Date(g.at)) g.at = r.sent_at;
      const d = describeRow(r);
      if (d.side === 'review') g.review = true;
      g.causes.set(d.label, (g.causes.get(d.label) || 0) + 1);
    }
    return [...groups.values()].map((g) => {
      const causes = [...g.causes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label]) => label);
      return { sender: g.sender, recipient: g.recipient, count: g.count, at: g.at, side: g.review ? 'review' : 'recipient', cause: causes.slice(0, 2).join(' · ') + (causes.length > 2 ? ` · +${causes.length - 2}` : '') };
    }).sort((a, b) => b.count - a.count || new Date(b.at) - new Date(a.at));
  };
  // How many of the errors happened on the recipient's side and how many deserve a look, and the causes with their counts.
  const summarizeCauses = (rows) => {
    const byKey = new Map(); const sides = { recipient: 0, review: 0 };
    for (const r of rows) {
      const d = describeRow(r);
      sides[d.side] += 1;
      const entry = byKey.get(d.label) || { key: d.key, label: d.label, hint: d.hint, side: d.side, n: 0 };
      entry.n += 1; byKey.set(d.label, entry);
    }
    return { sides, causes: [...byKey.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)) };
  };
  const blockedRows = async (domains, since, until) => (await queryable.query(
    `SELECT arrival_at, sender, from_address, recipient, result FROM spfbl_history_records
      WHERE domain = ANY($1::text[]) AND arrival_at >= $2 AND arrival_at < $3 AND UPPER(result) = ANY($4::text[]) ORDER BY arrival_at DESC LIMIT ${READ_LIMIT}`,
    [domains, since, until, BLOCKED])).rows;
  const blockedCounts = async (domains, since, until) => {
    const rows = (await queryable.query(
      `SELECT UPPER(result) AS result, count(*)::int AS n FROM spfbl_history_records
        WHERE domain = ANY($1::text[]) AND arrival_at >= $2 AND arrival_at < $3 AND UPPER(result) = ANY($4::text[]) GROUP BY 1`, [domains, since, until, BLOCKED])).rows;
    const out = { banimento: 0, 'segurança': 0, 'inexistência': 0 };
    for (const r of rows) out[CATEGORY_BY_RESULT[r.result]] += r.n;
    return out;
  };
  const possiblyValid = async (domains, since, until) => {
    const rows = await blockedRows(domains, since, until);
    const kept = dedupeAddresses(rows.filter((r) => isLegitimateBlockedEmail(r.sender || r.from_address)), (r) => r.sender || r.from_address);
    return {
      total: kept.length, truncated: rows.length >= READ_LIMIT,
      items: kept.slice(0, SAMPLE_LIMIT).map((r) => ({ at: r.arrival_at, sender: r.sender || r.from_address, recipient: r.recipient, category: CATEGORY_BY_RESULT[String(r.result).toUpperCase()] || null })),
      all: kept
    };
  };
  // Reputation = what the Domain Manager already knows: block-list verdicts and the mail-authentication checks. Only problems are listed.
  const reputation = async (domains) => {
    if (domains.length === 0) return { items: [], alerts: 0 };
    const rows = (await queryable.query(
      `SELECT d.name, r.status AS rbl_status, r.listed_count, m.spf_status, m.dkim_status, m.dmarc_status
         FROM dm_domains d LEFT JOIN dm_rbl_checks r ON r.domain_id = d.id LEFT JOIN dm_mail_checks m ON m.domain_id = d.id
        WHERE d.id = ANY($1::uuid[]) ORDER BY d.name`, [domains.map((d) => d.id)])).rows;
    // Every domain of the user is listed with its result, problems first; `alerts` counts only the ones with a problem.
    const items = rows.map((r) => {
      const problems = [];
      if (r.rbl_status === 'listed') problems.push(`Em lista de bloqueio (${r.listed_count} ${Number(r.listed_count) === 1 ? 'lista' : 'listas'})`);
      if (['fail', 'absent'].includes(r.spf_status)) problems.push(r.spf_status === 'absent' ? 'SPF ausente' : 'SPF com falha');
      if (r.dkim_status === 'fail') problems.push('DKIM com falha');
      if (['fail', 'absent'].includes(r.dmarc_status)) problems.push(r.dmarc_status === 'absent' ? 'DMARC ausente' : 'DMARC com falha');
      const checked = Boolean(r.rbl_status || r.spf_status || r.dkim_status || r.dmarc_status);
      return { domain: r.name, problems, checked };
    }).sort((a, b) => (b.problems.length > 0) - (a.problems.length > 0) || a.domain.localeCompare(b.domain));
    return { items, alerts: items.filter((i) => i.problems.length > 0).length };
  };

  const buildFor = async (user, kind, window, prefs) => {
    const { since, until } = window;
    const e = await eligibility(user);
    const names = e.mailreportDomains;
    const wantMailreport = e.mailreport && prefs.mailreport_enabled && names.length > 0;
    const wantReputation = e.reputation && prefs.reputation_enabled;
    const rep = wantReputation ? await reputation(e.reputationDomains) : null;
    const period = { since, until };
    // The custom period is the same failures-and-blocked report as the daily one, over 7, 15 or 30 days.
    if (kind === 'digest' || kind === 'custom') {
      let failures = { total: 0, deferred: 0, items: [] };
      let blocked = { total: 0, truncated: false, items: [] };
      if (wantMailreport) {
        const counts = await sentCounts(names, since, until);
        const rows = await failureRows(names, since, until, READ_LIMIT);
        const groups = groupFailures(rows);
        failures = { total: counts.failed + counts.deferred, deferred: counts.deferred, groups: groups.length, sides: summarizeCauses(rows).sides, truncated: rows.length >= READ_LIMIT, items: groups.slice(0, SAMPLE_LIMIT) };
        const valid = await possiblyValid(names, since, until);
        blocked = { total: valid.total, truncated: valid.truncated, items: valid.items };
      }
      return { data: { period, failures, blocked, reputation: rep, includeMailreport: wantMailreport, days: window.days || null }, empty: failures.total === 0 && blocked.total === 0 && (!rep || rep.alerts === 0), applicable: wantMailreport || wantReputation };
    }
    const sent = wantMailreport ? await sentCounts(names, since, until) : { sent: 0, failed: 0, deferred: 0 };
    const cats = wantMailreport ? await blockedCounts(names, since, until) : { banimento: 0, 'segurança': 0, 'inexistência': 0 };
    const failed = wantMailreport ? await failureRows(names, since, until, READ_LIMIT) : [];
    const summary = summarizeCauses(failed);
    const valid = wantMailreport ? await possiblyValid(names, since, until) : { items: [] };
    const data = {
      period, generatedAt: new Date(now()), domains: names.length,
      totals: { blocked: cats.banimento + cats['segurança'] + cats['inexistência'], banimento: cats.banimento, seguranca: cats['segurança'], inexistencia: cats['inexistência'], sent: sent.sent, failed: sent.failed + sent.deferred, deferred: sent.deferred },
      causes: summary.causes, failureSides: summary.sides, failureSampled: failed.length >= READ_LIMIT, days: window.days || null,
      failureItems: groupFailures(failed).slice(0, 200),
      blockedItems: valid.all ? valid.all.slice(0, 200).map((r) => ({ at: r.arrival_at, sender: r.sender || r.from_address, recipient: r.recipient, category: CATEGORY_BY_RESULT[String(r.result).toUpperCase()] || null })) : [],
      reputation: rep
    };
    return { data, empty: false, applicable: wantMailreport || wantReputation };
  };

  const deliver = async (user, kind, window, { manual = false, prefsOverride = null } = {}) => {
    const row = (await queryable.query('SELECT mailreport_enabled, reputation_enabled FROM user_mail_notifications WHERE user_id = $1', [user.id])).rows[0];
    const prefs = prefsOverride || { mailreport_enabled: row?.mailreport_enabled === true, reputation_enabled: row?.reputation_enabled === true };
    const built = await buildFor(user, kind, window, prefs);
    if (!built.applicable) return { sent: false, reason: 'NOT_APPLICABLE' };
    if (!manual && built.empty) return { sent: false, reason: 'EMPTY' };
    const mail = (kind === 'digest' || kind === 'custom' ? buildDigest : buildWeekly)({ data: built.data, manual });
    await send({ to: user.email, subject: mail.subject, text: mail.text, html: mail.html, attachments: mail.attachments });
    return { sent: true, kind };
  };

  // Manual send from the user dialog (Super Admin). The same report the schedule would send, over the last 24 hours or 7 days (or the failures-and-blocked report over 7, 15 or 30 days), and the account's
  // own switches still decide what is in it. A report with nothing to say is still sent, so the person can see it works.
  const sendNow = async (userId, kind, options = {}) => {
    if (!KINDS.includes(kind)) throw new NotificationError('Escolha o tipo de relatório.', 'MAILREPORT_KIND_INVALID', 400);
    const days = kind === 'custom' ? Number(options.days) : null;
    if (kind === 'custom' && !CUSTOM_DAYS.includes(days)) throw new NotificationError('Escolha o período: 7, 15 ou 30 dias.', 'MAILREPORT_PERIOD_INVALID', 400);
    const user = await loadUser(userId);
    if (user.is_active !== true) throw new NotificationError('A conta do usuário está inativa.', 'MAILREPORT_USER_INACTIVE', 409);
    const until = new Date(now());
    const since = new Date(until.getTime() - (kind === 'custom' ? days : kind === 'weekly' ? 7 : 1) * DAY_MS);
    const e = await eligibility(user);
    // A manual send needs something to report on: with both switches off the account would receive an empty message.
    const row = (await queryable.query('SELECT mailreport_enabled, reputation_enabled FROM user_mail_notifications WHERE user_id = $1', [user.id])).rows[0];
    const prefs = { mailreport_enabled: row?.mailreport_enabled === true && e.mailreport, reputation_enabled: row?.reputation_enabled === true && e.reputation };
    if (!prefs.mailreport_enabled && !prefs.reputation_enabled) throw new NotificationError('Ligue ao menos uma notificação deste usuário (e salve) antes de enviar.', 'MAILREPORT_NOTHING_ENABLED', 409);
    const result = await deliver(user, kind, { since, until, days }, { manual: true, prefsOverride: prefs });
    if (!result.sent) throw new NotificationError('Não há dados aplicáveis para este usuário.', 'MAILREPORT_NOT_APPLICABLE', 409);
    return { kind, days, to_masked: user.email.replace(/^(.).*(@.*)$/, '$1***$2'), period: { since: since.toISOString(), until: until.toISOString() } };
  };

  // ---- scheduler ---------------------------------------------------------------------------------------------------------------------
  // The latest scheduled instant (Brasília clock) that is not in the future: today's times, or one of the last 7 days (weekday filter for weekly).
  const latestSlot = async (times, weekday = null) => (await queryable.query(
    `SELECT slot FROM (
       SELECT ((g::date + t::time) AT TIME ZONE '${TZ}') AS slot, EXTRACT(DOW FROM g)::int AS dow
         FROM generate_series((to_timestamp($1) AT TIME ZONE '${TZ}')::date - 7, (to_timestamp($1) AT TIME ZONE '${TZ}')::date, interval '1 day') g, unnest($2::text[]) t) s
      WHERE slot <= to_timestamp($1) AND ($3::int IS NULL OR dow = $3) ORDER BY slot DESC LIMIT 1`, [now() / 1000, times, weekday])).rows[0]?.slot || null;
  const claim = async (column, slot) => (await queryable.query(
    `UPDATE mailreport_notification_settings SET ${column} = $1 WHERE id = 1 AND (${column} IS NULL OR ${column} < $1) RETURNING ${column} AS claimed`, [slot])).rowCount > 0;

  const recipients = async () => (await queryable.query(
    `SELECT u.id, u.name, u.email, u.is_active, u.is_super_admin, n.last_digest_at FROM user_mail_notifications n JOIN users u ON u.id = n.user_id
      WHERE u.is_active = TRUE AND (n.mailreport_enabled OR n.reputation_enabled) ORDER BY u.email`)).rows;

  const runDue = async () => {
    const settings = await readSettings();
    const outcome = { digest: null, weekly: null };
    const digestSlot = await latestSlot(settings.digest_times);
    if (digestSlot && await claim('last_digest_slot', digestSlot)) {
      const until = new Date(digestSlot);
      let sent = 0; let skipped = 0; let failed = 0;
      for (const user of await recipients()) {
        const floor = new Date(until.getTime() - MAX_CATCH_UP_MS);
        const since = user.last_digest_at && new Date(user.last_digest_at) > floor ? new Date(user.last_digest_at) : new Date(until.getTime() - DAY_MS);
        try {
          const result = await deliver(user, 'digest', { since, until });
          if (result.sent) sent += 1; else skipped += 1;
          // Moves on only when the window was really covered (sent, or nothing to say): a failed send is covered again by the next report.
          await queryable.query('UPDATE user_mail_notifications SET last_digest_at = $2 WHERE user_id = $1', [user.id, until]);
        } catch { failed += 1; }
      }
      outcome.digest = { slot: until.toISOString(), sent, skipped, failed };
    }
    const weeklySlot = await latestSlot([settings.weekly_time], settings.weekly_day);
    if (weeklySlot && await claim('last_weekly_slot', weeklySlot)) {
      const until = new Date(weeklySlot);
      const since = new Date(until.getTime() - 7 * DAY_MS);
      let sent = 0; let failed = 0;
      for (const user of await recipients()) {
        try { const result = await deliver(user, 'weekly', { since, until }); if (result.sent) sent += 1; } catch { failed += 1; }
      }
      outcome.weekly = { slot: until.toISOString(), sent, failed };
    }
    return outcome;
  };

  return { readSettings, saveSettings, getUserPrefs, saveUserPrefs, sendNow, runDue, internals: { latestSlot, buildFor, reputation, possiblyValid } };
};

let shared = null;
const getService = () => { shared = shared || createService(); return shared; };

module.exports = { createService, getService, NotificationError, normalizeSettings, KINDS, CUSTOM_DAYS, MAX_TIMES };
