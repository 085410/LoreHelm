import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';
import { MeiliSearch } from 'meilisearch';
import { logger, SYSTEM_TENANT_ID, tenantStorage } from '@lorehelm/data-schemas';
import type { Tenant, IMongoFile } from '@lorehelm/data-schemas';
import type { Filter, Document } from 'mongodb';
import type { Model } from 'mongoose';
import { digestKnowledge } from '~/knowledgeBases/manifest';
import { KNOWLEDGE_INDEXES } from '~/knowledgeBases/lexical';
import { GenerationJobManager } from '~/stream/GenerationJobManager';

type Identity = { id: string; tenantId: string };
export type TenantDeletionDependencies = {
  getPlatformAdminUserIds: (ids: string[]) => Promise<string[]>;
  deleteFile: (identity: Identity, file: IMongoFile) => Promise<void>;
  disconnectMCP: (identity: Identity, serverName: string) => Promise<void>;
  paths: { uploads: string; imageOutput: string };
  purgeVectors?: (tenantId: string) => Promise<void>;
};

const pending = {
  _id: { $ne: SYSTEM_TENANT_ID },
  slug: { $ne: 'lorehelm' },
  status: 'DISABLED' as const,
  deletedAt: { $type: 'date' as const },
};

function tenantCollection(): mongoose.mongo.Collection<Tenant> {
  return mongoose.connection.db!.collection<Tenant>(mongoose.models.Tenant.collection.name);
}

async function purgeVectors(tenantId: string): Promise<void> {
  const endpoint = process.env.RAG_API_URL?.trim().replace(/\/+$/, '');
  if (!endpoint) return;
  const token = jwt.sign(
    { tenant_id: tenantId, purpose: 'lorehelm-rag-tenant-purge' },
    process.env.JWT_SECRET!,
    {
      audience: 'lorehelm-rag-tenant-purge',
      algorithm: 'HS256',
      expiresIn: '2m',
    },
  );
  await axios.delete(`${endpoint}/internal/tenant-data`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 90_000,
    maxRedirects: 0,
  });
}

async function purgeSearch(
  tenantId: string,
  userIds: string[],
  db: mongoose.mongo.Db,
): Promise<void> {
  const { MEILI_HOST: host, MEILI_MASTER_KEY: apiKey } = process.env;
  if (!host || !apiKey) return;
  const client = new MeiliSearch({ host, apiKey, timeout: 10_000 });
  const remove = async (indexName: string, documents: string[] | { filter: string }) => {
    if (Array.isArray(documents) && !documents.length) return;
    const index = client.index(indexName);
    try {
      const task = await index.waitForTask((await index.deleteDocuments(documents)).taskUid, {
        timeOutMs: 120_000,
      });
      if (task.status !== 'succeeded' && task.error?.code !== 'index_not_found') {
        throw new Error('TENANT_SEARCH_CLEANUP_FAILED');
      }
    } catch (error) {
      if (
        !(error && typeof error === 'object' && 'code' in error && error.code === 'index_not_found')
      )
        throw error;
    }
  };
  for (const index of Object.values(KNOWLEDGE_INDEXES)) {
    await remove(index, { filter: `tenantId = ${JSON.stringify(tenantId)}` });
  }
  const indexFields = [
    ['conversations', 'convos', 'conversationId'],
    ['messages', 'messages', 'messageId'],
  ] as const;
  for (const [collection, index, field] of indexFields) {
    const rows = db.collection(collection);
    for (let offset = 0; offset < userIds.length; offset += 200) {
      const candidates = userIds.slice(offset, offset + 200);
      const shared = new Set(
        await rows.distinct('user', { user: { $in: candidates }, tenantId: { $ne: tenantId } }),
      );
      const owned = candidates.filter((id) => !shared.has(id));
      if (owned.length) await remove(index, { filter: `user IN ${JSON.stringify(owned)}` });
    }
    const sameKeyElsewhere = async (ids: string[]) =>
      new Set(await rows.distinct(field, { [field]: { $in: ids }, tenantId: { $ne: tenantId } }));
    const keys = rows.find({ tenantId }, { projection: { [field]: 1 } });
    let ids: string[] = [];
    const flush = async () => {
      if (!ids.length) return;
      const preserved = await sameKeyElsewhere(ids);
      await remove(
        index,
        ids
          .filter((id) => !preserved.has(id))
          .map((id) => (field === 'conversationId' ? id.replace(/\|/g, '--') : id)),
      );
      ids = [];
    };
    for await (const row of keys) {
      if (typeof row[field] === 'string') ids.push(row[field]);
      if (ids.length >= 500) await flush();
    }
    await flush();
  }
}

async function purgeTenant(tenantId: string, deps: TenantDeletionDependencies): Promise<void> {
  const db = mongoose.connection.db!;
  const scope = { tenantId };
  const userIds = (await db.collection('users').distinct('_id', scope)).map(String);
  if ((await deps.getPlatformAdminUserIds(userIds)).length) throw new Error('TENANT_PROTECTED');
  const users = new Set(userIds);
  const serverNames = await db.collection('mcpservers').distinct('serverName', scope);
  for (const id of users) {
    for (const streamId of await GenerationJobManager.getActiveJobIdsForUser(id, tenantId)) {
      const job = await GenerationJobManager.getJob(streamId);
      if (job?.metadata.tenantId === tenantId && job.metadata.userId === id) {
        await GenerationJobManager.abortJob(streamId);
      }
    }
    for (const serverName of serverNames) {
      await tenantStorage.run({ tenantId, userId: id }, () =>
        deps.disconnectMCP({ id, tenantId }, serverName),
      );
    }
  }

  const files = (mongoose.models.File as Model<IMongoFile>).collection;
  for await (const file of files.find<IMongoFile>(scope)) {
    const id = String(file.user);
    const storage = [
      ...(file.storageKey ? [{ storageKey: file.storageKey }] : []),
      ...(file.filepath ? [{ filepath: file.filepath }] : []),
    ];
    // Materialized official knowledge files reference the original platform object.
    if (
      storage.length &&
      (await files.findOne(
        { tenantId: { $ne: tenantId }, $or: storage },
        { projection: { _id: 1 } },
      ))
    )
      continue;
    if (file.filepath) {
      if (!Types.ObjectId.isValid(id)) throw new Error('TENANT_FILE_OWNER_INVALID');
      await tenantStorage.run({ tenantId, userId: id }, () =>
        deps.deleteFile({ id, tenantId }, file),
      );
    }
  }
  await (deps.purgeVectors ?? purgeVectors)(tenantId);
  await purgeSearch(tenantId, userIds, db);
  for (const id of users) {
    if (!/^[a-f0-9]{24}$/i.test(id)) throw new Error('TENANT_USER_ID_INVALID');
    await rm(join(deps.paths.uploads, id), { recursive: true, force: true });
    await rm(join(deps.paths.imageOutput, id), { recursive: true, force: true });
  }
  await rm(join(deps.paths.uploads, `kb-artifacts-${digestKnowledge(tenantId)}`), {
    recursive: true,
    force: true,
  });

  // The canonical tenant id is never reused. Only legacy rows with no tenant field
  // may use the tenant's immutable account ids as their ownership link.
  const legacyUsers = userIds.flatMap((id) => [id, new Types.ObjectId(id)]);
  const legacyCollections = new Set(['sessions', 'tokens', 'sharedlinks', 'files', 'pluginauths']);
  for (const { name } of await db
    .listCollections({ type: 'collection' }, { nameOnly: true })
    .toArray()) {
    if (name === 'tenants' || name === 'users' || name.startsWith('system.') || name.includes('.'))
      continue;
    const filter: Filter<Document> =
      legacyCollections.has(name) && legacyUsers.length
        ? {
            $or: [
              scope,
              {
                tenantId: null,
                $or: [{ user: { $in: legacyUsers } }, { userId: { $in: legacyUsers } }],
              },
            ],
          }
        : scope;
    await db.collection(name).deleteMany(filter);
  }
  await db.collection('users').deleteMany(scope);
}

export async function drainTenantDeletions(deps: TenantDeletionDependencies): Promise<void> {
  const tenants = tenantCollection();
  const now = new Date();
  const lease = randomUUID();
  const target = await tenants.findOneAndUpdate(
    { ...pending, deletionDueAt: { $lte: now } },
    { $set: { deletionDueAt: new Date(now.getTime() + 600_000), deletionLease: lease } },
    { sort: { deletionDueAt: 1 }, projection: { _id: 1 }, returnDocument: 'after' },
  );
  if (!target) return;
  const tenantId = String(target._id);
  const claimed = { ...pending, _id: tenantId, deletionLease: lease };
  const renew = setInterval(() => {
    void tenants
      .updateOne(claimed, { $set: { deletionDueAt: new Date(Date.now() + 600_000) } })
      .catch(() => logger.warn('[TenantDeletion] Lease renewal failed', { tenantId }));
  }, 30_000);
  renew.unref();
  try {
    await purgeTenant(tenantId, deps);
    await tenants.deleteOne(claimed);
    logger.info('[TenantDeletion] Tenant data removed', { tenantId });
  } catch (error) {
    await tenants.updateOne(claimed, {
      $set: { deletionFailed: true },
      $unset: { deletionDueAt: '', deletionLease: '' },
    });
    logger.error('[TenantDeletion] Tenant cleanup failed', {
      tenantId,
      errorName: error instanceof Error ? error.name : 'Error',
    });
  } finally {
    clearInterval(renew);
  }
}

export function startTenantDeletionWorker(deps: TenantDeletionDependencies): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await drainTenantDeletions(deps);
    } catch (error) {
      logger.error('[TenantDeletion] Worker failed', error);
    } finally {
      running = false;
    }
  }, 3_000);
  timer.unref();
  return () => clearInterval(timer);
}
