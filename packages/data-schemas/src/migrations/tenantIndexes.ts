import type { Connection } from 'mongoose';
import logger from '~/config/winston';

/**
 * Indexes that were superseded by compound tenant-scoped indexes.
 * Each entry maps a collection name to the old index names that must be dropped
 * before multi-tenancy can function (old unique indexes enforce global uniqueness,
 * blocking same-value-different-tenant writes).
 *
 * These are only the indexes whose uniqueness constraints conflict with multi-tenancy.
 * Non-unique indexes that were extended with tenantId are harmless (queries still work,
 * just with slightly less optimal plans) and are not included here.
 */
const SUPERSEDED_INDEXES: Record<string, string[]> = {
  users: [
    'email_1',
    'googleId_1',
    'facebookId_1',
    'openidId_1',
    'openidId_1_tenantId_1',
    'samlId_1',
    'ldapId_1',
    'githubId_1',
    'discordId_1',
    'appleId_1',
  ],
  roles: ['name_1'],
  agents: ['id_1'],
  conversations: ['conversationId_1', 'conversationId_1_user_1'],
  messages: ['messageId_1', 'messageId_1_user_1'],
  presets: ['presetId_1'],
  agentcategories: ['value_1'],
  accessroles: ['accessRoleId_1'],
  conversationtags: ['tag_1_user_1'],
  mcpservers: ['serverName_1'],
  files: ['filename_1_conversationId_1_context_1'],
  groups: ['idOnTheSource_1_source_1'],
  skillsyncstatuses: ['provider_1_sourceId_1'],
};

interface MigrationResult {
  dropped: string[];
  skipped: string[];
  errors: string[];
}

const FILE_TENANT_INDEX_KEY = { tenantId: 1, file_id: 1 } as const;
const FILE_TENANT_INDEX_NAME = 'tenantId_1_file_id_1';

export interface FileTenantIndexResult {
  action: 'blocked' | 'created' | 'converted' | 'unchanged';
  tenantlessCount: number;
  duplicateGroups: number;
  indexName?: string;
  reason?: 'unsafe-file-data' | 'conflicting-index-definitions';
}

function isFileTenantIndexKey(key: Record<string, unknown> | undefined): boolean {
  if (!key) {
    return false;
  }
  const entries = Object.entries(key);
  return (
    entries.length === 2 &&
    entries[0][0] === 'tenantId' &&
    entries[0][1] === 1 &&
    entries[1][0] === 'file_id' &&
    entries[1][1] === 1
  );
}

/**
 * Explicitly deploys the File tenant identity index when Mongoose autoIndex is disabled.
 *
 * The preflight is intentionally read-only and refuses to touch the index when any
 * tenantless File or duplicate tenant/file identity exists. Existing non-unique indexes
 * are converted in place with MongoDB `collMod`; File documents are never updated.
 */
export async function ensureFileTenantUniqueIndex(
  connection: Connection,
): Promise<FileTenantIndexResult> {
  const db = connection.db;
  if (!db) {
    throw new Error('[FileTenantIndex] Mongo connection is not ready');
  }

  const collection = db.collection('files');
  const tenantlessCount = await collection.countDocuments({
    $or: [
      { tenantId: { $exists: false } },
      { tenantId: null },
      { tenantId: '' },
      { tenantId: /^\s+$/ },
    ],
  });
  const [duplicateResult] = await collection
    .aggregate<{ duplicateGroups: number }>([
      {
        $match: {
          tenantId: { $type: 'string', $not: /^\s*$/ },
          file_id: { $type: 'string', $not: /^\s*$/ },
        },
      },
      { $group: { _id: { tenantId: '$tenantId', file_id: '$file_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'duplicateGroups' },
    ])
    .toArray();
  const duplicateGroups = duplicateResult?.duplicateGroups ?? 0;

  if (tenantlessCount > 0 || duplicateGroups > 0) {
    return {
      action: 'blocked',
      tenantlessCount,
      duplicateGroups,
      reason: 'unsafe-file-data',
    };
  }

  const matchingIndexes = (await collection.indexes()).filter((index) =>
    isFileTenantIndexKey(index.key as Record<string, unknown> | undefined),
  );
  if (matchingIndexes.length > 1) {
    return {
      action: 'blocked',
      tenantlessCount,
      duplicateGroups,
      reason: 'conflicting-index-definitions',
    };
  }

  const existingIndex = matchingIndexes[0];
  if (existingIndex?.unique === true) {
    return {
      action: 'unchanged',
      tenantlessCount,
      duplicateGroups,
      indexName: existingIndex.name,
    };
  }

  if (existingIndex) {
    if (!existingIndex.name) {
      throw new Error('[FileTenantIndex] Existing tenant/file index has no name');
    }
    await db.command({
      collMod: collection.collectionName,
      index: { name: existingIndex.name, prepareUnique: true },
    });
    await db.command({
      collMod: collection.collectionName,
      index: { name: existingIndex.name, unique: true },
    });
    return {
      action: 'converted',
      tenantlessCount,
      duplicateGroups,
      indexName: existingIndex.name,
    };
  }

  const indexName = await collection.createIndex(FILE_TENANT_INDEX_KEY, {
    name: FILE_TENANT_INDEX_NAME,
    unique: true,
  });
  return {
    action: 'created',
    tenantlessCount,
    duplicateGroups,
    indexName,
  };
}

/**
 * Drops superseded unique indexes that block multi-tenant operation.
 * Idempotent — skips indexes that don't exist. Safe to run on fresh databases.
 *
 * Call this before enabling multi-tenant middleware on an existing deployment.
 * On a fresh database (no pre-existing data), this is a no-op.
 */
export async function dropSupersededTenantIndexes(
  connection: Connection,
): Promise<MigrationResult> {
  const result: MigrationResult = { dropped: [], skipped: [], errors: [] };

  for (const [collectionName, indexNames] of Object.entries(SUPERSEDED_INDEXES)) {
    const collection = connection.db!.collection(collectionName);

    let existingIndexes: Array<{ name?: string }>;
    try {
      existingIndexes = await collection.indexes();
    } catch {
      result.skipped.push(
        ...indexNames.map((idx) => `${collectionName}.${idx} (collection does not exist)`),
      );
      continue;
    }

    const existingNames = new Set(existingIndexes.map((idx) => idx.name));

    for (const indexName of indexNames) {
      if (!existingNames.has(indexName)) {
        result.skipped.push(`${collectionName}.${indexName}`);
        continue;
      }

      try {
        await collection.dropIndex(indexName);
        result.dropped.push(`${collectionName}.${indexName}`);
        logger.info(`[TenantMigration] Dropped superseded index: ${collectionName}.${indexName}`);
      } catch (err) {
        const msg = `${collectionName}.${indexName}: ${(err as Error).message}`;
        result.errors.push(msg);
        logger.error(`[TenantMigration] Failed to drop index: ${msg}`);
      }
    }
  }

  if (result.dropped.length > 0) {
    logger.info(
      `[TenantMigration] Migration complete. Dropped ${result.dropped.length} superseded indexes.`,
    );
  } else {
    logger.info(
      '[TenantMigration] No superseded indexes found — database is already migrated or fresh.',
    );
  }

  return result;
}

/** Exported for testing — the raw index map */
export { SUPERSEDED_INDEXES };
