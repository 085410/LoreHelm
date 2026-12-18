const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');
const {
  ensureAgentProductIndexes,
  preflightAgentProductIndexes,
} = require('../api/db/agentProductIndexes');

async function migrateAgentProductIndexes({ dryRun = false } = {}) {
  await connect();
  const mongoose = require('mongoose');

  if (dryRun) {
    return { dryRun: true, ...(await preflightAgentProductIndexes(mongoose.connection)) };
  }

  return ensureAgentProductIndexes(mongoose.connection);
}

if (require.main === module) {
  migrateAgentProductIndexes({ dryRun: process.argv.includes('--dry-run') })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { migrateAgentProductIndexes };
