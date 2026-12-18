const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

async function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (key === '--dry-run') continue;
    if (!['--scope', '--tenant-id', '--output'].includes(key) || !argv[index + 1]) {
      throw new Error('Only read-only --dry-run, --scope, --tenant-id and --output are supported');
    }
    options[key.slice(2)] = argv[++index];
  }
  if (!['PLATFORM', 'TENANT'].includes(options.scope) || !options.output) {
    throw new Error('Explicit --scope PLATFORM|TENANT and --output are required');
  }
  if (options.scope === 'TENANT' && !options['tenant-id']) {
    throw new Error('TENANT requires an explicit --tenant-id');
  }
  if (options.scope === 'PLATFORM' && options['tenant-id']) {
    throw new Error('PLATFORM does not accept --tenant-id');
  }
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  const { planMCPCapabilityOrphans } = require('@lorehelm/api');
  const client = new mongoose.mongo.MongoClient(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  try {
    await client.connect();
    const plan = await planMCPCapabilityOrphans(client.db(), options.scope, options['tenant-id']);
    fs.writeFileSync(path.resolve(options.output), `${JSON.stringify(plan, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(
      JSON.stringify({
        scope: plan.scope,
        tenantId: plan.tenantId,
        checkedMappings: plan.checkedMappings,
        orphanMappings: plan.orphanMappings.length,
        fixedRevisions: plan.affectedFixedRevisions.length,
        output: options.output,
        planDigest: plan.planDigest,
      }),
    );
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { main };
