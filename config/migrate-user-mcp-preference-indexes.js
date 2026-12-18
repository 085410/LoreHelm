const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');
const {
  ensureUserMCPPreferenceIndexes,
  preflightUserMCPPreferenceIndexes,
} = require('../api/db/userMcpPreferenceIndexes');

async function migrateUserMCPPreferenceIndexes({ dryRun = false } = {}) {
  await connect();
  const mongoose = require('mongoose');

  if (dryRun) {
    return {
      dryRun: true,
      ...(await preflightUserMCPPreferenceIndexes(mongoose.connection)),
    };
  }
  return ensureUserMCPPreferenceIndexes(mongoose.connection);
}

if (require.main === module) {
  migrateUserMCPPreferenceIndexes({ dryRun: process.argv.includes('--dry-run') })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { migrateUserMCPPreferenceIndexes };
