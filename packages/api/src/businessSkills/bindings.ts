import {
  createModels,
  createMethods,
  SystemCapabilities,
  tenantStorage,
} from '@lorehelm/data-schemas';
import { Types } from 'mongoose';
import { PermissionBits, ResourceType } from '@lorehelm/data-provider';
import type mongoose from 'mongoose';
import type { AgentSkillBinding, IAgent } from '@lorehelm/data-schemas';
import type { SkillTargetCheckpoint } from './apply';
import type { SkillMigrationPlan, SkillMigrationDistribution } from './migration';
import type { AgentProductDistributionService } from '~/agents/product';
import { generateCapabilityCheck } from '~/middleware/capabilities';
import { emitTenantAgentInventoryChanged } from '~/agents/events';
import { createBusinessSkillService } from './service';
import { applyUnifiedSkillTarget } from './apply';

export type SkillBindingCheckpoint = {
  planDigest: string;
  target: SkillTargetCheckpoint;
  completed: Array<{ id: string; kind: 'ASSISTANT' | 'CATALOG'; updatedAt: string }>;
};

export function replaceMigratedSkillBindings(
  bindings: AgentSkillBinding[],
  sourceSkillId: string,
  targetSkillId: string,
): AgentSkillBinding[] {
  if (bindings.some((binding) => String(binding.skillId) === sourceSkillId && binding.revisionId))
    throw new Error('Pinned source binding requires an explicit revision migration');
  if (bindings.some((binding) => String(binding.skillId) === targetSkillId && binding.revisionId))
    throw new Error('Pinned target binding requires an explicit revision migration');
  const targetAlreadyBound = bindings.some((binding) => String(binding.skillId) === targetSkillId);
  return bindings.flatMap((binding) => {
    if (String(binding.skillId) !== sourceSkillId) return [binding];
    return targetAlreadyBound ? [] : [{ skillId: new Types.ObjectId(targetSkillId) }];
  });
}

export function assertCompletedSkillBinding(input: {
  bindings: AgentSkillBinding[];
  actualUpdatedAt?: string;
  expectedUpdatedAt: string;
  sourceId: string;
  targetId: string;
}): void {
  if (
    input.actualUpdatedAt !== input.expectedUpdatedAt ||
    input.bindings.some((binding) => String(binding.skillId) === input.sourceId) ||
    !input.bindings.some((binding) => String(binding.skillId) === input.targetId)
  )
    throw new Error('Completed binding checkpoint changed; review before resuming');
}

export function reviewedSkillDistributionAssignments(
  plan: SkillMigrationPlan,
  catalogId: string,
  current: Array<Omit<SkillMigrationDistribution, 'catalogId' | 'updatedAt'>>,
): SkillMigrationDistribution[] {
  const reviewed = plan.distributions.filter((entry) => entry.catalogId === catalogId);
  if (current.length !== reviewed.length)
    throw new Error('Full catalog distribution set was not reviewed');
  for (const assignment of current) {
    const snapshot = reviewed.find(
      (entry) =>
        entry.agentObjectId === assignment.agentObjectId && entry.tenantId === assignment.tenantId,
    );
    if (
      !snapshot ||
      !plan.allowlists.assistantIds.includes(snapshot.agentId) ||
      assignment.agentId !== snapshot.agentId ||
      assignment.entitlementId !== snapshot.entitlementId
    )
      throw new Error('Catalog distribution is not explicitly allowlisted and snapshotted');
  }
  return reviewed;
}

function agentUpdatedAt(agent: IAgent): Date {
  if (!('updatedAt' in agent) || !(agent.updatedAt instanceof Date))
    throw new Error('Assistant timestamp evidence missing');
  return agent.updatedAt;
}

/** Uses ordinary tenant versioned updates and the official platform distribution path. */
export async function applyUnifiedSkillBindings(input: {
  mongoose: typeof mongoose;
  plan: SkillMigrationPlan;
  actorId: string;
  checkpoint: SkillBindingCheckpoint;
  product?: AgentProductDistributionService;
  saveCheckpoint: (checkpoint: SkillBindingCheckpoint) => Promise<void>;
}): Promise<SkillBindingCheckpoint> {
  const { mongoose: database, plan } = input;
  if (plan.blockers.length) throw new Error(`Migration blocked: ${plan.blockers.join(', ')}`);
  if (
    input.checkpoint.planDigest !== plan.planDigest ||
    input.checkpoint.target.stage !== 'PUBLISHED'
  )
    throw new Error('Completed target publication checkpoint is required');
  if (!plan.source || !plan.target) throw new Error('Source and target snapshots are required');
  await applyUnifiedSkillTarget({
    ...input,
    checkpoint: input.checkpoint.target,
    saveCheckpoint: async () => undefined,
  });
  const models = createModels(database);
  const methods = createMethods(database);
  const user = await models.User.findById(input.actorId).select('role tenantId').lean();
  if (!user?.role) throw new Error('Migration actor with a valid role is required');
  const principal = { id: input.actorId, role: user.role, tenantId: user.tenantId };
  const permissions = generateCapabilityCheck(methods);
  const capable =
    plan.scope === 'PLATFORM'
      ? await permissions.hasPlatformCapability(principal, SystemCapabilities.MANAGE_AGENT_CATALOG)
      : await permissions.hasCapability(principal, SystemCapabilities.MANAGE_AGENTS);
  if (!capable) throw new Error('Migration actor lacks assistant management capability');
  if (plan.scope === 'TENANT' && user.tenantId !== plan.tenantId)
    throw new Error('Migration actor tenant mismatch');
  const service = createBusinessSkillService(database);
  const actor = { userId: input.actorId, ownershipScope: plan.scope, tenantId: plan.tenantId };
  let checkpoint = input.checkpoint;
  const references = plan.references
    .slice()
    .sort((left, right) => right.kind.localeCompare(left.kind));
  const sourceId = plan.source.id;
  const targetId = plan.target.id;
  for (const reference of references) {
    if (!plan.allowlists.assistantIds.includes(reference.id))
      throw new Error('Reference is not allowlisted');
    if (reference.revisionId)
      throw new Error('Pinned source reference requires explicit migration');
    const completed = checkpoint.completed.find(
      (entry) => entry.kind === reference.kind && entry.id === reference.id,
    );
    if (completed) {
      const current =
        reference.kind === 'CATALOG'
          ? await input.product?.getCatalog(reference.id)
          : await tenantStorage.run(
              { userId: input.actorId, tenantId: reference.tenantId },
              async () =>
                await methods.getAgent({ id: reference.id, tenantId: reference.tenantId }),
            );
      if (!current) throw new Error('Completed reference is no longer accessible');
      const timestamp =
        'updatedAt' in current && current.updatedAt instanceof Date
          ? current.updatedAt.toISOString()
          : undefined;
      assertCompletedSkillBinding({
        bindings: current.skillBindings ?? [],
        actualUpdatedAt: timestamp,
        expectedUpdatedAt: completed.updatedAt,
        sourceId,
        targetId,
      });
      continue;
    }
    if (reference.kind === 'CATALOG') {
      if (plan.scope !== 'PLATFORM' || !input.product)
        throw new Error('Platform distribution adapter is required for catalog references');
      const catalog = await input.product.getCatalog(reference.id);
      if (!reference.updatedAt || catalog.updatedAt.toISOString() !== reference.updatedAt)
        throw new Error('Catalog changed since dry-run');
      const distribution = await input.product.listDistribution(reference.id);
      const assigned = distribution.tenants.filter((entry) => entry.provisionedAgentId);
      const reviewed = reviewedSkillDistributionAssignments(
        plan,
        reference.id,
        assigned.map((assignment) => ({
          tenantId: assignment.tenant._id,
          agentObjectId: assignment.provisionedAgentId ?? '',
          agentId: assignment.agent?.id ?? '',
          entitlementId: assignment.entitlementId ?? '',
        })),
      );
      for (const snapshot of reviewed) {
        const managed = await tenantStorage.run(
          { userId: input.actorId, tenantId: snapshot.tenantId },
          async () => await methods.getAgent({ id: snapshot.agentId, tenantId: snapshot.tenantId }),
        );
        if (!managed || agentUpdatedAt(managed).toISOString() !== snapshot.updatedAt)
          throw new Error('Materialized assistant changed since dry-run');
      }
      const next = replaceMigratedSkillBindings(catalog.skillBindings ?? [], sourceId, targetId);
      await service.validateBindings(
        next.map((binding) => String(binding.skillId)),
        actor,
        {
          persistedIds: catalog.skillBindings?.map((binding) => String(binding.skillId)),
          persistedBindings: catalog.skillBindings,
        },
      );
      const result = await input.product.updateCatalogAndSyncDistributions(
        reference.id,
        { skillBindings: next },
        input.actorId,
        {
          expectedUpdatedAt: reference.updatedAt,
          expectedDistributions: reviewed.map((entry) => ({
            tenantId: entry.tenantId,
            agentObjectId: entry.agentObjectId,
            updatedAt: entry.updatedAt,
          })),
        },
      );
      if (result.synchronization.failed)
        throw new Error(
          'Platform distribution partially failed; review materialized references before resuming',
        );
      checkpoint = {
        ...checkpoint,
        completed: [
          ...checkpoint.completed,
          {
            id: reference.id,
            kind: reference.kind,
            updatedAt: result.catalog.updatedAt.toISOString(),
          },
        ],
      };
      await input.saveCheckpoint(checkpoint);
      continue;
    }
    const agent = await tenantStorage.run(
      { userId: input.actorId, tenantId: reference.tenantId },
      async () => await methods.getAgent({ id: reference.id, tenantId: reference.tenantId }),
    );
    if (!agent) throw new Error('Referenced assistant is unavailable');
    if (agent.sourceType === 'PLATFORM_MANAGED') {
      if (agent.skillBindings?.some((binding) => String(binding.skillId) === sourceId))
        throw new Error('Managed snapshot still references source: republish its approved catalog');
      checkpoint = {
        ...checkpoint,
        completed: [
          ...checkpoint.completed,
          {
            id: reference.id,
            kind: reference.kind,
            updatedAt: agentUpdatedAt(agent).toISOString(),
          },
        ],
      };
      await input.saveCheckpoint(checkpoint);
      continue;
    }
    const assistantTenantId = agent.tenantId;
    if (plan.scope !== 'TENANT' || !assistantTenantId || assistantTenantId !== plan.tenantId)
      throw new Error('Tenant assistant ownership mismatch');
    const reviewedAssistantUpdatedAt = reference.updatedAt;
    if (
      !reviewedAssistantUpdatedAt ||
      agentUpdatedAt(agent).toISOString() !== reviewedAssistantUpdatedAt
    )
      throw new Error('Assistant changed since dry-run');
    const next = replaceMigratedSkillBindings(agent.skillBindings ?? [], sourceId, targetId);
    await tenantStorage.run({ userId: input.actorId, tenantId: plan.tenantId }, async () => {
      const principals = await methods.getUserPrincipals({
        userId: input.actorId,
        role: user.role,
      });
      if (
        !(await methods.hasPermission(
          principals,
          ResourceType.AGENT,
          agent._id,
          PermissionBits.EDIT,
        ))
      )
        throw new Error('Migration actor lacks assistant EDIT permission');
      await service.validateBindings(
        next.map((binding) => String(binding.skillId)),
        actor,
        {
          persistedIds: agent.skillBindings?.map((binding) => String(binding.skillId)),
          persistedBindings: agent.skillBindings,
        },
      );
      const updated = await methods.updateAgent(
        {
          id: agent.id,
          tenantId: plan.tenantId,
          sourceType: { $ne: 'PLATFORM_MANAGED' },
          updatedAt: new Date(reviewedAssistantUpdatedAt),
        },
        { skillBindings: next },
        { updatingUserId: input.actorId },
      );
      if (!updated) throw new Error('Assistant changed during binding replacement');
      checkpoint = {
        ...checkpoint,
        completed: [
          ...checkpoint.completed,
          {
            id: reference.id,
            kind: reference.kind,
            updatedAt: agentUpdatedAt(updated).toISOString(),
          },
        ],
      };
      await input.saveCheckpoint(checkpoint);
      await emitTenantAgentInventoryChanged(assistantTenantId);
    });
  }
  return checkpoint;
}

export function assertSkillRetirementWriterProtocol(): never {
  throw new Error(
    'Migration retirement blocked: normal binding validation and Agent/Catalog writes do not participate in one transaction or a shared Skill reference fence. An already-validated new binding can commit after source disable. Reference reads plus source CAS cannot close this race.',
  );
}
