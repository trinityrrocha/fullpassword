const express = require('express');
const { verifyToken } = require('../middleware/authMiddleware');
const requireSuperAdmin = require('../middleware/requireSuperAdmin');
const { requireModuleEnabled } = require('../services/modulesService');
const { generalWriteLimiter } = require('../middleware/writeRateLimiters');
const controller = require('../controllers/monitorController');
const multer = require('multer');
const { enforceContentLength } = require('../middleware/requestLimits');
const { MAX_BYTES } = require('../services/monitorInstallerStore');

// The installer is kept in memory only while it is validated and stored (40 MiB at most, Super Admin only, rate limited).
const installerUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1, fields: 4, fieldSize: 64 } });
const receiveInstaller = (req, res, next) => installerUpload.single('file')(req, res, (error) => {
  if (!error) return next();
  if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ code: 'INSTALLER_TOO_LARGE', error: 'O instalador excede 40 MB.' });
  return res.status(400).json({ code: 'INSTALLER_UPLOAD_INVALID', error: 'O envio do instalador é inválido.' });
});

const uuidParam = (req, res, next) => require('../middleware/uuidParam').requireUuidParam(req, res, next, req.params.id);

// Administration of the Monitor Agent: Super Admin only. Order matters: authenticate, then refuse everything while the module is off.
// `guards` can be replaced by tests; production always uses the real session, Super Admin and module checks.
const createAdminRouter = ({ guards = [verifyToken, requireModuleEnabled('monitor'), requireSuperAdmin] } = {}) => {
  const router = express.Router();
  router.use(...guards);
  router.use(generalWriteLimiter);

  router.get('/overview', controller.overview);
  router.get('/agents', controller.listAgents);
  router.post('/agents/bulk-profile', controller.bulkProfile);
  router.get('/agents/:id', uuidParam, controller.getAgent);
  router.get('/agents/:id/telemetry', uuidParam, controller.agentTelemetry);
  router.put('/agents/:id/remote', uuidParam, controller.setRemote);
  router.get('/remote-settings', controller.getRemoteSettings);
  router.put('/remote-settings', controller.setRemoteSettings);
  router.post('/agents/:id/approve', uuidParam, controller.approve);
  router.post('/agents/:id/reject', uuidParam, controller.reject);
  router.post('/agents/:id/suspend', uuidParam, controller.suspend);
  router.post('/agents/:id/resume', uuidParam, controller.resume);
  router.post('/agents/:id/revoke', uuidParam, controller.revoke);
  router.put('/agents/:id/name', uuidParam, controller.rename);
  router.put('/agents/:id/link', uuidParam, controller.link);
  router.put('/agents/:id/profile', uuidParam, controller.setProfile);
  router.put('/agents/:id/overrides', uuidParam, controller.setOverrides);
  router.delete('/agents/:id', uuidParam, controller.removeAgent);

  router.get('/companies', controller.listCompanies);
  router.get('/companies/:id/overview', uuidParam, controller.companyOverview);
  router.post('/companies', controller.createCompany);
  router.put('/companies/:id', uuidParam, controller.updateCompany);
  router.delete('/companies/:id', uuidParam, controller.removeCompany);

  router.get('/invites', controller.listInvites);
  router.post('/invites', controller.createInvite);
  router.post('/agent-codes', controller.createInstallCode);
  router.get('/installer', controller.installer);
  router.get('/installer/files/:id', uuidParam, controller.downloadInstaller);
  router.post('/installer', require('../services/reauthService').guardFixed('monitor_installer_upload'), enforceContentLength(MAX_BYTES + 1024 * 1024), receiveInstaller, controller.uploadInstaller);
  router.delete('/installer/files/:id', uuidParam, require('../services/reauthService').guardFixed('monitor_installer_upload'), controller.removeInstaller);
  router.delete('/invites/:id', uuidParam, controller.revokeInvite);
  router.get('/window', controller.getWindow);
  router.post('/window', controller.openWindow);
  router.delete('/window', controller.closeWindow);

  router.get('/profiles', controller.listProfiles);
  router.post('/profiles', controller.createProfile);
  router.put('/profiles/:id', uuidParam, controller.updateProfile);
  router.post('/profiles/:id/duplicate', uuidParam, controller.duplicateProfile);
  router.put('/profiles/:id/active', uuidParam, controller.setProfileActive);
  router.get('/profiles/:id/agents', uuidParam, controller.profileAgents);
  return router;
};

module.exports = createAdminRouter();
module.exports.createAdminRouter = createAdminRouter;
