const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });

function parseArgs(argv = process.argv.slice(2)) {
  return { dryRun: argv.includes('--dry-run') };
}

function usage() {
  return [
    'Usage:',
    'node config/migrate-platform-capabilities.js --dry-run',
    'node config/migrate-platform-capabilities.js',
    '',
    'Idempotent Platform Admin capability reconcile.',
    'Eligible: direct USER principals with a global manage:tenants SystemGrant.',
    'Never grants Tenant ADMIN, ROLE, or runtime AGENT/MCP access.',
  ].join('\n');
}

async function migratePlatformCapabilities({ dryRun = false } = {}) {
  const connect = require('./connect');
  await connect();
  const mongoose = require('mongoose');
  const { createModels, runAsSystem } = require('@lorehelm/data-schemas');
  createModels(mongoose);
  const db = require('~/models');
  return runAsSystem(() => db.reconcilePlatformCapabilities({ dryRun }));
}

async function main(argv = process.argv.slice(2)) {
  const { closeCliRuntime } = require('./closeCli');
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  try {
    const { dryRun } = parseArgs(argv);
    const result = await migratePlatformCapabilities({ dryRun });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await closeCliRuntime();
  }
}

if (require.main === module) {
  main()
    .then(() => {
      process.exit(0);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.stack : error);
      process.exit(1);
    });
}

module.exports = { parseArgs, usage, migratePlatformCapabilities, main };
