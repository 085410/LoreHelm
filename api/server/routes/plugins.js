const mongoose = require('mongoose');
const { PersonalPluginService, createPluginRouter } = require('@lorehelm/api');
const { requireJwtAuth } = require('~/server/middleware');
const { canExecutePersonalSkill } = require('~/server/services/Endpoints/agents/pluginDeps');
const router = require('express').Router();
router.use(requireJwtAuth);
router.use(createPluginRouter(new PersonalPluginService(mongoose), canExecutePersonalSkill));
module.exports = router;
