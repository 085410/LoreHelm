require('dotenv').config();
const { createKnowledgeLexicalClient } = require('@lorehelm/api');

async function main() {
  const operation = process.argv[2];
  if (!['--check', '--initialize'].includes(operation)) {
    throw new Error('Usage: node config/knowledge-indexes.js --check|--initialize');
  }
  const client = createKnowledgeLexicalClient();
  if (operation === '--initialize') await client.initialize();
  if (!(await client.check())) throw new Error('KNOWLEDGE_INDEX_SETTINGS_INVALID');
  console.log('Knowledge-specific indexes checked successfully.');
}

main().catch(() => {
  console.error('KNOWLEDGE_INDEX_CHECK_FAILED');
  process.exitCode = 1;
});
