const mongoose = require('mongoose');
const { createMethods, getTenantId } = require('@lorehelm/data-schemas');
const { matchModelName, findMatchingPattern, saveWithSkillDelivery } = require('@lorehelm/api');
const getLogStores = require('~/cache/getLogStores');

const methods = createMethods(mongoose, {
  matchModelName,
  findMatchingPattern,
  getCache: getLogStores,
});

const seedDatabase = async () => {
  await methods.initializeRoles();
  await methods.seedDefaultRoles();
  await methods.ensureDefaultCategories();
  await methods.seedSystemGrants();
};

module.exports = {
  ...methods,
  saveMessage: (ctx, params, metadata) =>
    saveWithSkillDelivery({
      tenantId: ctx.tenantId ?? getTenantId(),
      userId: ctx.userId,
      message: params,
      save: (message) => methods.saveMessage(ctx, message, metadata),
    }),
  seedDatabase,
};
