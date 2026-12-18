import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import {
  PrincipalType,
  ResourceType,
  SystemRoles,
  TENANT_USER_VALIDITY_HOURS,
} from '@lorehelm/data-provider';
import {
  createAgentWorkbenchModel,
  createIntegrationModels,
  createWorkflowModels,
  logger,
  tenantStorage,
} from '@lorehelm/data-schemas';
import type {
  TTenantUserValidityHours,
  TUpdateTenantUserLifecycleRequest,
} from '@lorehelm/data-provider';
import type { IUser, createMethods } from '@lorehelm/data-schemas';
import type { FilterQuery, Model } from 'mongoose';
import { accountExpiryReceipts } from '~/auth/account';
import { cleanupBulkSharedLinkPermissions } from '~/shared-links/service';
import { GenerationJobManager } from '~/stream/GenerationJobManager';

type AccountIdentity = { id: string; tenantId: string };
type LifecycleUpdate = Omit<TUpdateTenantUserLifecycleRequest, 'userId'>;
type CleanupMethods = Pick<
  ReturnType<typeof createMethods>,
  | 'deleteConvos'
  | 'deleteMessages'
  | 'deleteAllUserSessions'
  | 'deleteUserPrompts'
  | 'deleteUserSkills'
  | 'removeUserFromAllGroups'
>;
type CleanupDeps = {
  db: CleanupMethods;
  getPlatformAdminUserIds: (ids: string[]) => Promise<string[]>;
  deleteKnowledge: (identity: AccountIdentity) => Promise<void>;
  deleteFiles: (identity: AccountIdentity) => Promise<void>;
  deleteMCP: (identity: AccountIdentity, serverName: string) => Promise<void>;
  deleteLocalPortraits: (identity: AccountIdentity) => Promise<void>;
};

const users = () => mongoose.models.User as Model<IUser>;
const leaseMs = 15 * 60_000;
const receiptMs = 24 * 60 * 60_000;

export function isAccountValidityHours(value: unknown): value is TTenantUserValidityHours {
  return TENANT_USER_VALIDITY_HOURS.some((hours) => hours === value);
}

export function accountValidityFields(hours: TTenantUserValidityHours): {
  accountExpiresAt: Date | null;
  accountDeletionDueAt: Date | null;
} {
  const expiry = hours === null ? null : new Date(Date.now() + hours * 3_600_000);
  return { accountExpiresAt: expiry, accountDeletionDueAt: expiry };
}

function editableMember({ id, tenantId }: AccountIdentity): FilterQuery<IUser> {
  return {
    _id: id,
    tenantId,
    role: { $ne: SystemRoles.ADMIN },
    tenantAdminSlot: { $ne: true },
    accountDeletionStartedAt: { $exists: false },
  };
}

export async function updateAccountLifecycle(
  identity: AccountIdentity,
  changes: LifecycleUpdate,
): Promise<IUser | null> {
  const fields = {
    ...(changes.validityHours !== undefined && accountValidityFields(changes.validityHours)),
    ...(changes.suspended !== undefined && { suspendedAt: changes.suspended ? new Date() : null }),
  };
  const updated = await users()
    .findOneAndUpdate(
      {
        ...editableMember(identity),
        $or: [{ accountExpiresAt: null }, { accountExpiresAt: { $gt: new Date() } }],
      },
      { $set: fields, ...(changes.suspended === true && { $inc: { accountSessionVersion: 1 } }) },
      { new: true },
    )
    .lean<IUser>();
  if (updated && changes.suspended === true) {
    void abortAccountJobs(identity).catch((error) =>
      logger.warn('[AccountLifecycle] Could not abort active jobs for a suspended account', {
        id: identity.id,
        error,
      }),
    );
  }
  return updated;
}

export async function queueAccountDeletion(identity: AccountIdentity): Promise<boolean> {
  const now = new Date();
  const result = await users().updateOne(
    { ...editableMember(identity), suspendedAt: { $type: 'date' } },
    { $set: { accountDeletionStartedAt: now, accountDeletionDueAt: now } },
  );
  return result.modifiedCount === 1;
}

async function deleteIntegrationData(tenantId: string, userId: string) {
  const models = createIntegrationModels(mongoose);
  const scope = { tenantId, ownerUserId: userId };
  const ids = await models.Channel.distinct('id', scope);
  if (ids.length === 0) return;
  const childScope = { tenantId, channelId: { $in: ids } };
  await Promise.all([
    models.Event.deleteMany(childScope),
    models.Run.deleteMany(childScope),
    models.Session.deleteMany(childScope),
  ]);
  await models.Channel.deleteMany(scope);
}

async function deleteWorkflowData(tenantId: string, userId: string) {
  const models = createWorkflowModels(mongoose);
  const owned = { tenantId, ownerUserId: userId };
  const drafts = await models.Draft.distinct('_id', owned);
  const runs = await models.Run.distinct('runId', {
    tenantId,
    $or: [{ userId }, { ownerUserId: userId }],
  });
  await Promise.all([
    models.Event.deleteMany({ tenantId, runId: { $in: runs } }),
    models.Node.deleteMany({ tenantId, runId: { $in: runs } }),
    models.Binding.deleteMany(owned),
    createAgentWorkbenchModel(mongoose).deleteMany(owned),
    mongoose.models.AclEntry.deleteMany({
      tenantId,
      resourceType: ResourceType.WORKFLOW,
      resourceId: { $in: drafts },
    }),
  ]);
  await Promise.all([
    models.Run.deleteMany({ tenantId, runId: { $in: runs } }),
    models.Version.deleteMany(owned),
    models.Draft.deleteMany(owned),
  ]);
}

async function deleteOwnedResources(identity: AccountIdentity, deps: CleanupDeps) {
  const { tenantId, id } = identity;
  const user = new Types.ObjectId(id);
  const managedByUser = { tenantId, author: user, sourceType: { $ne: 'PLATFORM_MANAGED' } };
  const agents = await mongoose.models.Agent.find(managedByUser)
    .select('_id id')
    .lean<Array<{ _id: Types.ObjectId; id: string }>>();
  const agentIds = agents.map((agent) => agent.id);
  if (agentIds.length) {
    await Promise.all([
      mongoose.models.AclEntry.deleteMany({
        tenantId,
        resourceType: { $in: [ResourceType.AGENT, ResourceType.REMOTE_AGENT] },
        resourceId: { $in: agents.map((agent) => agent._id) },
      }),
      mongoose.models.Agent.updateMany(
        { tenantId, 'edges.to': { $in: agentIds } },
        { $pull: { edges: { to: { $in: agentIds } } } },
      ),
      users().updateMany(
        { tenantId, 'favorites.agentId': { $in: agentIds } },
        { $pull: { favorites: { agentId: { $in: agentIds } } } },
      ),
    ]);
    await mongoose.models.Agent.deleteMany(managedByUser);
  }

  const servers = await mongoose.models.MCPServer.find(managedByUser)
    .select('_id serverName')
    .lean<Array<{ _id: Types.ObjectId; serverName: string }>>();
  for (const { _id, serverName } of servers) {
    await Promise.all([
      mongoose.models.AclEntry.deleteMany({
        tenantId,
        $or: [
          { resourceType: ResourceType.MCPSERVER, resourceId: _id },
          { resourceType: ResourceType.MCP_TOOL, mcpServerId: _id },
        ],
      }),
      mongoose.models.UserMCPPreference.deleteMany({ tenantId, serverId: _id }),
    ]);
    await deps.deleteMCP(identity, serverName);
  }

  const planOwner = { tenantId, ownershipScope: 'TENANT', createdBy: user };
  const plans = await mongoose.models.BusinessSkill.distinct('_id', planOwner);
  if (plans.length) {
    await Promise.all([
      mongoose.models.Agent.updateMany(
        {
          tenantId,
          sourceType: { $ne: 'PLATFORM_MANAGED' },
          'skillBindings.skillId': { $in: plans },
        },
        { $pull: { skillBindings: { skillId: { $in: plans } } } },
      ),
      mongoose.models.BusinessSkillRevision.deleteMany({ skillId: { $in: plans } }),
    ]);
    await mongoose.models.BusinessSkill.deleteMany(planOwner);
  }
  const personalCapabilities = { ...planOwner, personal: true };
  const keys = await mongoose.models.CapabilityCatalog.distinct('key', personalCapabilities);
  if (keys.length) {
    await mongoose.models.CapabilityToolMapping.deleteMany({
      tenantId,
      ownershipScope: 'TENANT',
      capabilityKey: { $in: keys },
    });
    await mongoose.models.CapabilityCatalog.deleteMany(personalCapabilities);
  }
}

async function abortAccountJobs(identity: AccountIdentity) {
  const { id, tenantId } = identity;
  const jobs = await GenerationJobManager.getActiveJobIdsForUser(id, tenantId);
  await Promise.all(
    jobs.map(async (streamId) => {
      const job = await GenerationJobManager.getJob(streamId);
      if (job?.metadata.userId === id && job.metadata.tenantId === tenantId) {
        await GenerationJobManager.abortJob(streamId);
      }
    }),
  );
}

async function cleanupAccount(identity: AccountIdentity, deps: CleanupDeps) {
  const { id, tenantId } = identity;
  const user = new Types.ObjectId(id);
  await abortAccountJobs(identity);
  await deps.db.deleteAllUserSessions({ userId: id });
  await deps.db.deleteConvos(id, { tenantId });
  const conversations = await mongoose.models.Conversation.collection.distinct('conversationId', {
    tenantId,
    user: id,
  });
  const orphaned = { tenantId, user: id, conversationId: { $nin: conversations } };
  await deps.db.deleteMessages(orphaned);
  const links = await mongoose.models.SharedLink.find(orphaned)
    .select('_id')
    .lean<Array<{ _id: Types.ObjectId }>>();
  await cleanupBulkSharedLinkPermissions(links.map((link) => link._id));
  await mongoose.models.SharedLink.deleteMany(orphaned);
  await deps.deleteKnowledge(identity);
  await deps.deleteFiles(identity);
  await deleteOwnedResources(identity, deps);
  await deps.deleteLocalPortraits(identity);
  await Promise.all([
    deleteIntegrationData(tenantId, id),
    mongoose.connection.collection('automationtasks').deleteMany({ tenantId, userId: id }),
    deleteWorkflowData(tenantId, id),
    deps.db.deleteUserPrompts(id),
    deps.db.deleteUserSkills(id),
    deps.db.removeUserFromAllGroups(id),
    mongoose.models.ToolCall?.deleteMany(orphaned),
    mongoose.models.Dataset.deleteMany(orphaned),
    mongoose.models.ChatProject.deleteMany({ tenantId, user: id }),
    mongoose.models.ConversationTag.deleteMany({ tenantId, user: id }),
    mongoose.models.Preset.deleteMany({ tenantId, user: id }),
    mongoose.models.Key.deleteMany({ tenantId, userId: user }),
    mongoose.models.PluginAuth.deleteMany({ tenantId, userId: id }),
    mongoose.models.MemoryEntry.deleteMany({ tenantId, userId: user }),
    mongoose.models.Balance.deleteMany({ tenantId, user }),
    mongoose.models.Transaction.deleteMany({ tenantId, user }),
    mongoose.models.Token.deleteMany({ tenantId, userId: user }),
    mongoose.models.AgentApiKey.deleteMany({ tenantId, userId: user }),
    mongoose.models.ModelService.deleteMany({ tenantId, userId: user }),
    mongoose.models.EmbeddingProfile.deleteMany({ tenantId, ownerUserId: user, scope: 'PERSONAL' }),
    mongoose.models.Assistant.deleteMany({ tenantId, user: id }),
    mongoose.models.Action.deleteMany({ tenantId, user: id }),
    mongoose.models.UserMCPPreference.deleteMany({ tenantId, userId: user }),
    mongoose.models.PluginInstallation.deleteMany({ tenantId, userId: id }),
    mongoose.models.PersonalMCPConnection?.deleteMany({ tenantId, userId: id }),
    mongoose.models.CloudOAuthAttempt?.deleteMany({ tenantId, userId: id }),
    mongoose.models.CloudMCPApproval?.deleteMany({ tenantId, userId: id }),
    mongoose.models.Config.deleteMany({
      tenantId,
      principalType: PrincipalType.USER,
      principalId: id,
    }),
    mongoose.models.AclEntry.deleteMany({
      tenantId,
      principalType: PrincipalType.USER,
      principalId: user,
    }),
    mongoose.models.SystemGrant.deleteMany({
      tenantId,
      principalType: PrincipalType.USER,
      principalId: user,
    }),
  ]);
}

export async function drainAccountDeletions(deps: CleanupDeps): Promise<void> {
  const now = new Date();
  const collection = users().collection;
  const pending = {
    role: { $ne: SystemRoles.ADMIN },
    tenantAdminSlot: { $ne: true },
    tenantId: { $type: 'string' },
    accountDeletionDueAt: { $lte: now, $type: 'date' },
  };
  const jobs = await collection
    .find(pending, { projection: { tenantId: 1, accountExpiresAt: 1, accountDeletionAttempts: 1 } })
    .sort({ accountDeletionDueAt: 1 })
    .limit(5)
    .toArray();
  const protectedIds = new Set(
    await deps.getPlatformAdminUserIds(jobs.map((job) => String(job._id))),
  );
  for (const job of jobs) {
    const id = String(job._id);
    const tenantId = job.tenantId;
    if (!tenantId) continue;
    if (protectedIds.has(id)) {
      await collection.updateOne(
        { ...pending, _id: job._id, tenantId },
        { $unset: { accountDeletionDueAt: '', accountExpiresAt: '', suspendedAt: '' } },
      );
      logger.warn('[AccountDeletion] Cleared invalid lifecycle settings for a protected account', {
        id,
        tenantId,
      });
      continue;
    }
    const lease = randomUUID();
    const locked = await collection.updateOne(
      { ...pending, _id: job._id, tenantId },
      {
        $set: {
          accountDeletionDueAt: new Date(Date.now() + leaseMs),
          accountDeletionStartedAt: now,
          accountDeletionLease: lease,
        },
      },
    );
    if (!locked.modifiedCount) continue;
    const claimed = { _id: job._id, tenantId, accountDeletionLease: lease };
    try {
      if (job.accountExpiresAt && job.accountExpiresAt <= now) {
        await accountExpiryReceipts().updateOne(
          { tenantId, userId: id },
          { $set: { expiresAt: new Date(Date.now() + receiptMs) } },
          { upsert: true },
        );
      }
      await tenantStorage.run({ tenantId, userId: id }, async () =>
        cleanupAccount({ id, tenantId }, deps),
      );
      await collection.deleteOne(claimed);
    } catch (error) {
      const attempts = (job.accountDeletionAttempts ?? 0) + 1;
      await collection.updateOne(claimed, {
        $set: {
          accountDeletionAttempts: attempts,
          accountDeletionDueAt: new Date(Date.now() + Math.min(3_600_000, 5_000 * 2 ** attempts)),
        },
        $unset: { accountDeletionLease: '' },
      });
      logger.error('[AccountDeletion] Cleanup failed; will retry', {
        id,
        tenantId,
        attempts,
        error,
      });
    }
  }
}

export function startAccountDeletionWorker(deps: CleanupDeps): () => void {
  let running = false;
  const execute = async () => {
    if (running) return;
    running = true;
    try {
      await drainAccountDeletions(deps);
    } catch (error) {
      logger.error('[AccountDeletion] Worker failed', error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void execute(), 15_000);
  timer.unref();
  accountExpiryReceipts()
    .createIndexes([
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
      { key: { tenantId: 1, userId: 1 }, unique: true },
    ])
    .catch((error) => logger.error('[AccountDeletion] Receipt indexes failed', error));
  return () => clearInterval(timer);
}
