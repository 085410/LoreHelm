const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');
const {
  ensureMCPNetworkPolicyIndexes,
  preflightMCPNetworkPolicyIndexes,
} = require('../api/db/mcpNetworkPolicyIndexes');

async function migrateMCPNetworkPolicyIndexes({ dryRun = false } = {}) {
  await connect();
  const mongoose = require('mongoose');
  if (dryRun) {
    return { dryRun: true, ...(await preflightMCPNetworkPolicyIndexes(mongoose.connection)) };
  }
  return ensureMCPNetworkPolicyIndexes(mongoose.connection);
}

if (require.main === module) {
  migrateMCPNetworkPolicyIndexes({ dryRun: process.argv.includes('--dry-run') })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { migrateMCPNetworkPolicyIndexes };
