const db = require('../config/database');
const repository = require('./spfblHistoryRepository');
const sentStore = require('./spfblSentStore');

// How long the collected history is kept and when the daily collection runs (hour of day, America/Sao_Paulo).
// Shortening the retention deletes data, so it needs an explicit confirmation that says how much will go.
const RETENTION_OPTIONS = Object.freeze([30, 60, 90]);
// In minutes. The older column in hours is kept in step (anything under 2 hours counts as 1 hour there, 3 hours as 4) so the one-time conversion in the schema never runs again.
const INTERVAL_OPTIONS = Object.freeze([5, 10, 15, 30, 60, 120, 180]);
const TIMEZONE = 'America/Sao_Paulo';

class HistorySettingsError extends Error {
  constructor(message, code, statusCode = 422, extra = {}) { super(message); this.name = 'HistorySettingsError'; this.code = code; this.statusCode = statusCode; Object.assign(this, extra); }
}

// The window of the day (America/Sao_Paulo) in which a collection may start, as minutes since midnight. 0 to 1439 is the whole day; an end before
// the start means the window goes past midnight (22:00 to 06:00).
const minutesOf = (text) => { const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof text === 'string' ? text : ''); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };
const timeOf = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const DEFAULTS = Object.freeze({ history_retention_days: 30, history_interval_minutes: 60, sent_interval_minutes: 60, history_window_start: 0, history_window_end: 1439, sent_window_start: 0, sent_window_end: 1439 });
const COLUMNS = 'history_retention_days, history_interval_minutes, sent_interval_minutes, history_window_start, history_window_end, sent_window_start, sent_window_end';
const read = async (queryable = db) => (await queryable.query(`SELECT ${COLUMNS} FROM spfbl_settings WHERE id = 1`)).rows[0] || { ...DEFAULTS };

// Is "now" inside the window? Same clock as the screens (America/Sao_Paulo).
const spMinuteOfDay = (ms) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TIMEZONE, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  return parts.hour * 60 + parts.minute;
};
const inWindow = (ms, start, end) => {
  const now = spMinuteOfDay(ms);
  return start <= end ? now >= start && now <= end : now >= start || now <= end;
};

const get = async (queryable = db) => {
  const row = await read(queryable);
  const stats = await repository.stats(null, queryable);
  return { retention_days: Number(row.history_retention_days), interval_minutes: Number(row.history_interval_minutes), window_start: timeOf(Number(row.history_window_start)), window_end: timeOf(Number(row.history_window_end)),
    sent_interval_minutes: Number(row.sent_interval_minutes), sent_window_start: timeOf(Number(row.sent_window_start)), sent_window_end: timeOf(Number(row.sent_window_end)), retention_options: RETENTION_OPTIONS, interval_options: INTERVAL_OPTIONS,
    timezone: TIMEZONE, servers: (await queryable.query("SELECT id, name, matrix_user <> '' AS matrix, history_last_run_at, sent_last_run_at FROM spfbl_whm_servers ORDER BY lower(name)")).rows
      .map((r) => ({ id: r.id, name: r.name, matrix: r.matrix, last_run_at: r.history_last_run_at ? new Date(r.history_last_run_at).toISOString() : null, sent_last_run_at: r.sent_last_run_at ? new Date(r.sent_last_run_at).toISOString() : null })), stored: stats };
};

const update = async (input, queryable = db) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HistorySettingsError('Dados inválidos.', 'SPFBL_HISTORY_SETTINGS_INVALID');
  const current = await read(queryable);
  const retention = input.retention_days === undefined ? Number(current.history_retention_days) : input.retention_days;
  const interval = input.interval_minutes === undefined ? Number(current.history_interval_minutes) : input.interval_minutes;
  if (!RETENTION_OPTIONS.includes(retention)) throw new HistorySettingsError('Escolha 30, 60 ou 90 dias de retenção.', 'SPFBL_HISTORY_RETENTION_INVALID');
  if (!INTERVAL_OPTIONS.includes(interval)) throw new HistorySettingsError('Escolha coletar a cada 5, 10, 15 ou 30 minutos, ou a cada 1, 2 ou 3 horas.', 'SPFBL_HISTORY_INTERVAL_INVALID');
  const sentInterval = input.sent_interval_minutes === undefined ? Number(current.sent_interval_minutes) : input.sent_interval_minutes;
  if (!INTERVAL_OPTIONS.includes(sentInterval)) throw new HistorySettingsError('Escolha coletar os enviados a cada 5, 10, 15 ou 30 minutos, ou a cada 1, 2 ou 3 horas.', 'SPFBL_HISTORY_INTERVAL_INVALID');
  const windowOf = (key, column, label) => {
    if (input[key] === undefined) return Number(current[column]);
    const minutes = minutesOf(input[key]);
    if (minutes === null) throw new HistorySettingsError(`${label}: informe a hora no formato HH:MM (00:00 a 23:59).`, 'SPFBL_HISTORY_WINDOW_INVALID');
    return minutes;
  };
  const windows = [windowOf('window_start', 'history_window_start', 'Recebidos, hora inicial'), windowOf('window_end', 'history_window_end', 'Recebidos, hora final'),
    windowOf('sent_window_start', 'sent_window_start', 'Enviados, hora inicial'), windowOf('sent_window_end', 'sent_window_end', 'Enviados, hora final')];
  if (windows[0] === windows[1]) throw new HistorySettingsError('Recebidos: a hora inicial e a final não podem ser iguais.', 'SPFBL_HISTORY_WINDOW_INVALID');
  if (windows[2] === windows[3]) throw new HistorySettingsError('Enviados: a hora inicial e a final não podem ser iguais.', 'SPFBL_HISTORY_WINDOW_INVALID');
  if (input.confirm_shrink !== undefined && typeof input.confirm_shrink !== 'boolean') throw new HistorySettingsError('Dados inválidos.', 'SPFBL_HISTORY_SETTINGS_INVALID');
  let toDelete = 0;
  if (retention < Number(current.history_retention_days)) {
    toDelete = Number((await queryable.query("SELECT COUNT(*)::integer AS n FROM spfbl_history_records WHERE arrival_at < CURRENT_TIMESTAMP - ($1::integer * INTERVAL '1 day')", [retention])).rows[0].n);
    if (toDelete > 0 && input.confirm_shrink !== true) {
      throw new HistorySettingsError(`Reduzir a retenção apagará ${toDelete} registros do histórico armazenado. Confirme para continuar.`, 'SPFBL_HISTORY_SHRINK_CONFIRM', 409, { rows_to_delete: toDelete });
    }
  }
  await queryable.query(`UPDATE spfbl_settings SET history_retention_days = $1, history_interval_minutes = $2, history_interval_hours = $3, sent_interval_minutes = $4,
      history_window_start = $5, history_window_end = $6, sent_window_start = $7, sent_window_end = $8, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
  [retention, interval, interval <= 60 ? 1 : interval <= 120 ? 2 : 4, sentInterval, ...windows]);
  const deleted = toDelete > 0 ? await repository.prune(retention, queryable) : 0;
  if (retention < Number(current.history_retention_days)) await sentStore.prune(retention, queryable);
  return { ...(await get(queryable)), deleted };
};

module.exports = { HistorySettingsError, RETENTION_OPTIONS, INTERVAL_OPTIONS, TIMEZONE, get, update, read, inWindow, minutesOf, timeOf };
