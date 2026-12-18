const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');
const {
  ensureMCPProductIndexes,
  preflightMCPProductIndexes,
} = require('../api/db/mcpProductIndexes');

async function migrateMCPProductIndexes({ dryRun = false } = {}) {
  await connect();
  const mongoose = require('mongoose');

  if (dryRun) {
    return { dryRun: true, ...(await preflightMCPProductIndexes(mongoose.connection)) };
  }

  return ensureMCPProductIndexes(mongoose.connection);
}

if (require.main === module) {
  migrateMCPProductIndexes({ dryRun: process.argv.includes('--dry-run') })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { migrateMCPProductIndexes };
