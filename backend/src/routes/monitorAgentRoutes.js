const express = require('express');
const { getService, MonitorError } = require('../services/monitorService');
const { requireModuleEnabled } = require('../services/modulesService');
const { monitorEnrollLimiter, monitorInstallInfoLimiter, monitorAgentLimiter, monitorTelemetryLimiter } = require('../middleware/writeRateLimiters');
const { getClientIp } = require('../services/clientIpService');
const { safeLogError } = require('../utils/safeLogger');
const { recordAuditEvent } = require('../services/auditService');

// Endpoints used by the Monitor Agent itself: no session, no cookie. Authentication is the Ed25519 signature of each request.
// The body is read RAW (it is part of what the agent signed) and parsed here, so this router must be mounted before the global JSON parser.
const MAX_BODY_BYTES = 64 * 1024;

const fail = (res, error) => {
  if (error instanceof MonitorError) {
    const body = { code: error.code, error: error.message };
    if (error.agentState) body.state = error.agentState;
    return res.status(error.statusCode).json(body);
  }
  safeLogError('Falha em endpoint do Monitor Agent.', { name: error?.name, code: error?.code }, { includeStack: false });
  return res.status(500).json({ code: 'MONITOR_INTERNAL', error: 'Não foi possível concluir a operação.' });
};

const parseBody = (req) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (raw.length === 0) return { raw, json: {} };
  try {
    const json = JSON.parse(raw.toString('utf8'));
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('shape');
    return { raw, json };
  } catch { throw new MonitorError('Corpo da requisição inválido.', 'MONITOR_BODY_INVALID', 400); }
};

const createAgentRouter = ({ service = null } = {}) => {
  const svc = () => service || getService();
  const router = express.Router();
  router.use(express.raw({ type: () => true, limit: MAX_BODY_BYTES }));
  router.use(requireModuleEnabled('monitor'));
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  // What an agent (or the installer's "Testar conexão") checks before enrolling: which installation this is and which key to pin.
  router.get('/instance', async (_req, res) => { try { return res.status(200).json(await svc().instance()); } catch (error) { return fail(res, error); } });

  // Public (no session): the install page of a shared link asks what the link is for. The token travels in the body, never in a URL or log.
  router.post('/install-info', monitorInstallInfoLimiter, async (req, res) => {
    try {
      const { json } = parseBody(req);
      return res.status(200).json(await svc().installInfo(json.token));
    } catch (error) { return fail(res, error); }
  });

  router.post('/enroll', monitorEnrollLimiter, async (req, res) => {
    try {
      const { json } = parseBody(req);
      const { notify, ...result } = await svc().enroll(json, { observedIp: getClientIp(req) });
      // A NEW machine waiting for approval rings the bell of the Super Admins (never for a re-sent enrolment or an auto-approved link).
      if (notify) await recordAuditEvent({ action: 'monitor_agent_pending', status: 'success', req, metadata: { agent: result.agent_id, hostname: notify.hostname, company: notify.company_name } });
      return res.status(201).json({ ...result, instance: await svc().instance() });
    } catch (error) { return fail(res, error); }
  });

  router.post('/heartbeat', monitorAgentLimiter, async (req, res) => {
    try {
      const { raw, json } = parseBody(req);
      const agent = await svc().authenticate({
        agentId: req.get('x-fp-agent'), timestamp: req.get('x-fp-timestamp'), nonce: req.get('x-fp-nonce'), signature: req.get('x-fp-signature'),
        method: req.method, path: req.originalUrl, rawBody: raw
      });
      return res.status(200).json(await svc().heartbeat(agent, json, { observedIp: getClientIp(req) }));
    } catch (error) { return fail(res, error); }
  });

  // Signed like every agent request, but it NEVER reads or changes the heartbeat sequence: a re-sent batch must not look like a cloned machine.
  router.post('/telemetry', monitorTelemetryLimiter, async (req, res) => {
    try {
      const { raw, json } = parseBody(req);
      const agent = await svc().authenticate({
        agentId: req.get('x-fp-agent'), timestamp: req.get('x-fp-timestamp'), nonce: req.get('x-fp-nonce'), signature: req.get('x-fp-signature'),
        method: req.method, path: req.originalUrl, rawBody: raw
      });
      return res.status(200).json(await svc().ingestTelemetry(agent, json));
    } catch (error) { return fail(res, error); }
  });

  return router;
};

module.exports = createAgentRouter();
module.exports.createAgentRouter = createAgentRouter;
