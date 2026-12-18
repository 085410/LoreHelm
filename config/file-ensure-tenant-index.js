/**
 * Explicit File tenant index deployment for installations with autoIndex=false.
 *
 * This command only inspects File documents and creates/converts one index. It
 * never backfills, updates, or deletes File data.
 */
const path = require('path');
const mongoose = require('mongoose');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');
const { ensureFileTenantUniqueIndex } = require('@lorehelm/data-schemas');

async function ensureFileTenantIndex() {
  await connect();
  return ensureFileTenantUniqueIndex(mongoose.connection);
}

if (require.main === module) {
  ensureFileTenantIndex()
    .then(async (result) => {
      const summary = {
        action: result.action,
        tenantlessCount: result.tenantlessCount,
        duplicateGroups: result.duplicateGroups,
        indexName: result.indexName ?? null,
        reason: result.reason ?? null,
        fileDataModified: false,
      };
      console.log(JSON.stringify(summary, null, 2));
      await mongoose.disconnect();
      if (result.action === 'blocked') {
        process.exitCode = 1;
      }
    })
    .catch(async (error) => {
      console.error('[FileTenantIndex] Failed:', error.message);
      await mongoose.disconnect().catch(() => undefined);
      process.exitCode = 1;
    });
}

module.exports = { ensureFileTenantIndex };
