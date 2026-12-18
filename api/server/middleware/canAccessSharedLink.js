const mongoose = require('mongoose');
const { createSharedLinkAccessMiddleware } = require('@lorehelm/api');

const canAccessSharedLink = createSharedLinkAccessMiddleware({ mongoose });

module.exports = canAccessSharedLink;
