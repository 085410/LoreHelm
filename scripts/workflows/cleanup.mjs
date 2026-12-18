import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const mongoose = require('mongoose');
const { BSON } = require('mongodb');
const { createModels, tenantStorage } = require('@lorehelm/data-schemas');
const { createWorkflowManagement } = require('@lorehelm/api');
const ids = (process.env.LOREHELM_WORKFLOW_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
if (!ids.length) throw new Error('Set LOREHELM_WORKFLOW_IDS to the reviewed workflow IDs');
const backupPath = resolve('output/private/workflows-20261102/records.ejson');
const backup = BSON.EJSON.parse(await readFile(backupPath, 'utf8'));
const before = JSON.parse(
  await readFile('docs/evidence/RateWeave_inventory_20261102.json', 'utf8'),
);
const apply = process.argv.includes('--apply');
const restore = process.argv.includes('--restore');
if (apply && restore) throw new Error('CHOOSE_APPLY_OR_RESTORE');
if (!process.env.MONGO_URI) throw new Error('Set MONGO_URI for this deployment');
await mongoose.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 5000,
});
try {
  createModels(mongoose);
  const db = mongoose.connection.db;
  const management = createWorkflowManagement(mongoose);
  const results = [];
  for (const id of ids) {
    const recorded = before.drafts.find((d) => d.workflowId === id);
    const original = backup.drafts.find(
      (d) => d.workflowId === id && d.tenantId === recorded.tenantId,
    );
    if (
      !original ||
      recorded.versions.length ||
      recorded.runs.length ||
      recorded.agentRefs.length ||
      recorded.subworkflowRefs.length
    )
      throw new Error('BASELINE_NOT_SAFE');
    const actor = { tenantId: original.tenantId, userId: original.ownerUserId };
    const current = await db
      .collection('workflowdrafts')
      .findOne({ workflowId: id, ...{ tenantId: actor.tenantId } });
    if (restore) {
      if (current) {
        results.push({ workflowId: id, result: 'already_exists_not_overwritten' });
        continue;
      }
      await db.collection('workflowdrafts').insertOne(original);
      const grants = backup.acls.filter((a) => String(a.resourceId) === String(original._id));
      if (grants.length) await db.collection('aclentries').insertMany(grants);
      results.push({ workflowId: id, result: 'restored_exact_backup', grants: grants.length });
      continue;
    }
    if (!current) {
      results.push({ workflowId: id, result: 'already_absent' });
      continue;
    }
    const digest = createHash('sha256').update(current.definitionJson).digest('hex');
    if (
      current.ownerUserId !== original.ownerUserId ||
      current.revision !== original.revision ||
      digest !== recorded.definitionDigest
    )
      throw new Error('WORKFLOW_CHANGED_SINCE_BACKUP');
    const report = await tenantStorage.run(actor, () => management.references(actor, id));
    if (!report.allowed || report.retainedRuns || report.publishedVersions)
      throw new Error('CURRENT_DEPENDENCY_BLOCKS_CLEANUP');
    const result = apply
      ? await tenantStorage.run(actor, () =>
          management.remove(actor, id, current.revision, current.name),
        )
      : { dryRun: true };
    results.push({
      workflowId: id,
      name: current.name,
      tenantId: actor.tenantId,
      revision: current.revision,
      definitionDigest: digest,
      report,
      result,
    });
  }
  const manifest = {
    environment: 'LoreHelm:27018/LoreHelm',
    executedAt: new Date().toISOString(),
    mode: restore ? 'restore' : apply ? 'delete' : 'dry-run',
    backupPath,
    results,
  };
  if (apply || restore) {
    await mkdir('docs/evidence', { recursive: true });
    const path = `docs/evidence/RateWeave_cleanup_${restore ? 'restore_' : ''}20261102.json`;
    try {
      await writeFile(path, JSON.stringify(manifest, null, 2), { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await writeFile(
        path.replace('.json', `_${Date.now()}.json`),
        JSON.stringify(manifest, null, 2),
        { flag: 'wx' },
      );
    }
  }
  console.log(JSON.stringify(manifest, null, 2));
} finally {
  await mongoose.disconnect();
}
