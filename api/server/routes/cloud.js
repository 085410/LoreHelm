const { createCloudRouter, getCloudService } = require('@lorehelm/api');
const { requireJwtAuth } = require('~/server/middleware');
module.exports = createCloudRouter(getCloudService(), requireJwtAuth);
