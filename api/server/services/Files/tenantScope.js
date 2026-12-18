const { logger } = require('@lorehelm/data-schemas');

const normalizeTenantId = (value) => {
  const tenantId = value?.toString?.().trim();
  return tenantId || null;
};

const createTenantRequiredError = (operation = 'file_access') => {
  const error = new Error('File resource not found');
  error.code = 'FILE_TENANT_REQUIRED';
  error.statusCode = 404;
  error.operation = operation;
  return error;
};

/**
 * Resolve the File tenant only from authenticated server-side request state.
 * Client body/query tenant identifiers are intentionally ignored.
 */
const requireFileTenantId = (req, operation = 'file_access') => {
  const tenantId = normalizeTenantId(req?.user?.tenantId);
  if (!tenantId) {
    throw createTenantRequiredError(operation);
  }
  return tenantId;
};

const requireFileTenantContext = (req, res, next) => {
  try {
    req.fileTenantId = requireFileTenantId(req, `${req.method} ${req.originalUrl}`);
    return next();
  } catch (error) {
    logger.warn('[fileTenantScope] Denied request without tenant context', {
      principalId: req?.user?.id,
      operation: `${req.method} ${req.originalUrl}`,
      reason: error.code,
    });
    return res.status(404).json({ error: 'Not Found', message: 'File resource not found' });
  }
};

const isFileInTenant = (file, tenantId) => {
  const fileTenantId = normalizeTenantId(file?.tenantId);
  return fileTenantId != null && fileTenantId === normalizeTenantId(tenantId);
};

module.exports = {
  isFileInTenant,
  normalizeTenantId,
  requireFileTenantId,
  requireFileTenantContext,
};
