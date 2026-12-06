const { isModuleEnabled } = require('./modulesService');
const { getService } = require('./mailreportNotificationService');
const { safeLogError } = require('../utils/safeLogger');

// Checks every minute whether a daily or weekly slot has come due. The slots themselves are claimed in the database (see the service), so a
// restart or a second instance cannot send a report twice.
const TICK_MS = 60 * 1000;
let timer = null;
let running = false;

const tick = async () => {
  if (running) return;
  running = true;
  try {
    if (!(await isModuleEnabled('spfbl'))) return;
    await getService().runDue();
  } catch (error) {
    safeLogError('Falha ao executar as notificações do Mailreport.', { name: error?.name, code: error?.code }, { includeStack: false });
  } finally { running = false; }
};

const startMailreportNotificationScheduler = () => {
  if (timer) return;
  timer = setInterval(() => { tick(); }, TICK_MS);
  timer.unref?.();
  setTimeout(() => { tick(); }, 20 * 1000).unref?.();
};

module.exports = { startMailreportNotificationScheduler, tick };
