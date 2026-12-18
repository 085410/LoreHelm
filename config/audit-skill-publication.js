const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

async function main(argv = process.argv.slice(2)) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--dry-run') continue;
    if (!['--skill-id', '--output'].includes(argv[index]) || !argv[index + 1]) {
      throw new Error('Only read-only --dry-run --skill-id <id> --output <path> are supported');
    }
    options[argv[index].slice(2)] = argv[++index];
  }
  if (!options['skill-id'] || !options.output)
    throw new Error('Explicit --skill-id and --output are required');
  const { planSkillPublicationRepair } = require('@lorehelm/api');
  const client = new mongoose.mongo.MongoClient(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  try {
    await client.connect();
    const plan = await planSkillPublicationRepair(client.db(), options['skill-id']);
    fs.writeFileSync(path.resolve(options.output), `${JSON.stringify(plan, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(
      JSON.stringify({
        skill: plan.skillName,
        writes: plan.writes,
        missing: plan.drift.missingMappingIds.length,
        unpublished: plan.drift.unpublishedTools.length,
        proposed: plan.proposedToolMembers.length,
        planDigest: plan.planDigest,
        output: options.output,
      }),
    );
  } finally {
    await client.close();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = { main };
