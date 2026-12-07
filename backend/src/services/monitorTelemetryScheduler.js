const { getService } = require('./monitorService');
const { safeLogError } = require('../utils/safeLogger');

// Retention of telemetry samples (30 days). Hourly and bounded: one DELETE by an indexed column.
const ONE_HOUR_MS = 60 * 60 * 1000;
let timer = null;

const runMonitorTelemetryRetention = async () => {
  try { return await getService().purgeTelemetry(); }
  catch (error) { safeLogError('Falha segura na retenção da telemetria do Monitor Agent.', { name: error?.name, code: error?.code }, { includeStack: false }); return null; }
};

const startMonitorTelemetryScheduler = () => {
  if (timer) return timer;
  timer = setInterval(runMonitorTelemetryRetention, ONE_HOUR_MS);
  timer.unref?.();
  return timer;
};

module.exports = { runMonitorTelemetryRetention, startMonitorTelemetryScheduler };
