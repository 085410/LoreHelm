import { createMethods, createModels, SystemCapabilities } from '@lorehelm/data-schemas';
import type mongoose from 'mongoose';
import type { TMCPPermissionDiscoveredTool } from '@lorehelm/data-provider';
import type { SkillMigrationPlan } from './migration';
import type { BusinessSkillDetail, BusinessSkillExpectedSnapshot } from './service';
import { generateCapabilityCheck } from '~/middleware/capabilities';
import { fingerprintMCPToolSchema } from './runtime/capabilities';
import { createBusinessSkillService } from './service';
import { fingerprintMCPToolContract } from './catalog';

export type SkillTargetCheckpoint = {
  planDigest: string;
  stage: 'DRAFT_CREATED' | 'PUBLISHED';
  expected: BusinessSkillExpectedSnapshot;
};
const expected = (detail: BusinessSkillDetail): BusinessSkillExpectedSnapshot => ({
  updatedAt: detail.skill.updatedAt.toISOString(),
  publishedRevisionId: detail.skill.publishedRevisionId?.toString(),
  draftRevisionId: detail.skill.draftRevisionId?.toString(),
});
const revisionDigest = (detail: BusinessSkillDetail) => {
  const revision = detail.published;
  if (!revision) return undefined;
  return fingerprintMCPToolSchema({
    id: String(revision._id),
    skillId: String(revision.skillId),
    updatedAt: revision.updatedAt.toISOString(),
    state: revision.state,
    instructions: revision.instructions,
    routingDescriptor: revision.routingDescriptor,
    requiredCapabilities: revision.requiredCapabilities,
    resources: revision.resources,
    toolMembers: revision.toolMembers,
  });
};

/** Bounded publication stage; binding replacement and source disable require a separate reviewed plan. */
export async function applyUnifiedSkillTarget(input: {
  mongoose: typeof mongoose;
  plan: SkillMigrationPlan;
  actorId: string;
  checkpoint?: SkillTargetCheckpoint;
  saveCheckpoint: (checkpoint: SkillTargetCheckpoint) => Promise<void>;
}): Promise<SkillTargetCheckpoint> {
  const { mongoose: database, plan } = input;
  const { planDigest, ...body } = plan;
  if (fingerprintMCPToolSchema(body) !== planDigest)
    throw new Error('Reviewed migration plan digest is invalid');
  if (plan.blockers.length) throw new Error(`Migration blocked: ${plan.blockers.join(', ')}`);
  if (
    !plan.source ||
    !plan.target ||
    plan.transfer.businessRulePlacement !== 'APPEND_SOURCE_RULES_TO_TARGET_SCENARIO'
  )
    throw new Error('Explicit scenario rule placement is required');
  if (input.checkpoint && input.checkpoint.planDigest !== planDigest)
    throw new Error('Checkpoint plan mismatch');
  const models = createModels(database);
  const user = await models.User.findById(input.actorId).select('role tenantId').lean();
  if (!user || !user.role) throw new Error('Migration actor with a valid role not found');
  if (plan.scope === 'TENANT' && user.tenantId !== plan.tenantId)
    throw new Error('Migration actor tenant mismatch');
  const methods = createMethods(database);
  const permissions = generateCapabilityCheck(methods);
  const principal = { id: input.actorId, role: user.role, tenantId: user.tenantId };
  const authorized =
    plan.scope === 'PLATFORM'
      ? await permissions.hasPlatformCapability(
          principal,
          SystemCapabilities.MANAGE_BUSINESS_SKILL_CATALOG,
        )
      : await permissions.hasCapability(principal, SystemCapabilities.MANAGE_BUSINESS_SKILLS);
  if (!authorized) throw new Error('Migration actor lacks Skill management capability');
  const mappings = await models.CapabilityToolMapping.find({
    _id: { $in: plan.allowlists.mappingIds },
  }).lean();
  if (mappings.length !== plan.mappings.length)
    throw new Error('Reviewed mapping evidence missing');
  for (const mapping of mappings) {
    const reviewed = plan.mappings.find((entry) => entry.id === String(mapping._id));
    if (
      !reviewed ||
      mapping.status !== 'ACTIVE' ||
      mapping.version !== reviewed.version ||
      mapping.contractFingerprint !== reviewed.contractFingerprint ||
      mapping.ownershipScope !== plan.scope ||
      (plan.scope === 'TENANT' && mapping.tenantId !== plan.tenantId)
    )
      throw new Error('Reviewed mapping changed or has invalid ownership');
    const identity = { providerKind: mapping.providerKind, providerId: String(mapping.providerId) };
    if (
      fingerprintMCPToolContract(mapping.contractSnapshot, identity) !== mapping.contractFingerprint
    )
      throw new Error('Mapping snapshot contract mismatch');
    const inventories: TMCPPermissionDiscoveredTool[][] = [];
    if (mapping.providerKind === 'PLATFORM_CATALOG') {
      const catalog = await models.MCPServiceCatalog.findById(mapping.providerId)
        .select('toolInventory.tools')
        .lean<{ toolInventory?: { tools: TMCPPermissionDiscoveredTool[] } }>();
      if (!catalog?.toolInventory) throw new Error('Current catalog contract evidence missing');
      inventories.push(catalog.toolInventory.tools);
    }
    const servers = await models.MCPServer.find(
      mapping.providerKind === 'PLATFORM_CATALOG'
        ? { catalogId: mapping.providerId }
        : { _id: mapping.providerId, tenantId: plan.tenantId },
    )
      .select('config.toolContracts')
      .lean<Array<{ config: { toolContracts?: TMCPPermissionDiscoveredTool[] } }>>();
    for (const server of servers) inventories.push(server.config.toolContracts ?? []);
    if (!inventories.length) throw new Error('Current provider contract evidence missing');
    for (const inventory of inventories) {
      const tool = inventory.find((entry) => entry.name === mapping.toolName);
      if (
        !tool ||
        fingerprintMCPToolContract(
          {
            providerName: mapping.contractSnapshot.providerName,
            toolName: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema ?? {},
            outputSchema: tool.outputSchema,
          },
          identity,
        ) !== mapping.contractFingerprint
      )
        throw new Error(
          'Current full provider contract differs from reviewed mapping; refresh and confirm before applying',
        );
    }
  }
  const actor = { userId: input.actorId, ownershipScope: plan.scope, tenantId: plan.tenantId };
  const service = createBusinessSkillService(database);
  const source = await service.get(plan.source.id, actor);
  if (
    revisionDigest(source) !== plan.source.revisionDigest ||
    source.skill.updatedAt.toISOString() !== plan.source.updatedAt
  )
    throw new Error('Source changed since dry-run');
  let target = await service.get(plan.target.id, actor);
  if (input.checkpoint?.stage === 'PUBLISHED') {
    if (JSON.stringify(expected(target)) !== JSON.stringify(input.checkpoint.expected))
      throw new Error('Published target changed after checkpoint');
    return input.checkpoint;
  }
  if (!input.checkpoint) {
    if (revisionDigest(target) !== plan.target.revisionDigest)
      throw new Error('Target revision changed since dry-run');
    const sourceResource = source.published?.resources.find(
      (resource) => resource.resourceKey === plan.transfer.sourceResourceKey,
    );
    const targetRevision = target.published;
    if (!sourceResource || !targetRevision || !source.published)
      throw new Error('Published source/target resources unavailable');
    const dependencies = [
      ...source.published.requiredCapabilities,
      ...(sourceResource.requiredCapabilities ?? []),
    ];
    target = await service.update(
      plan.target.id,
      {
        routingDescriptor: targetRevision.routingDescriptor,
        instructions: targetRevision.instructions,
        requiredCapabilities: targetRevision.requiredCapabilities,
        resources: targetRevision.resources.map((resource) =>
          resource.resourceKey !== plan.transfer.targetResourceKey
            ? resource
            : {
                ...resource,
                content: [resource.content, source.published?.instructions, sourceResource.content]
                  .filter(Boolean)
                  .join('\n\n'),
                requiredCapabilities: [
                  ...new Map(
                    [...(resource.requiredCapabilities ?? []), ...dependencies].map(
                      (requirement) => [JSON.stringify(requirement), requirement],
                    ),
                  ).values(),
                ],
              },
        ),
      },
      actor,
      {
        expected: {
          updatedAt: plan.target.updatedAt,
          publishedRevisionId: plan.target.publishedRevisionId,
          draftRevisionId: plan.target.draftRevisionId,
        },
      },
    );
    await input.saveCheckpoint({ planDigest, stage: 'DRAFT_CREATED', expected: expected(target) });
  } else if (JSON.stringify(expected(target)) !== JSON.stringify(input.checkpoint.expected))
    throw new Error('Draft changed after checkpoint');
  const currentSource = await service.get(plan.source.id, actor);
  if (
    revisionDigest(currentSource) !== plan.source.revisionDigest ||
    currentSource.skill.updatedAt.toISOString() !== plan.source.updatedAt
  )
    throw new Error('Source changed before target publication');
  target = await service.publish(plan.target.id, actor, { expected: expected(target) });
  const checkpoint: SkillTargetCheckpoint = {
    planDigest,
    stage: 'PUBLISHED',
    expected: expected(target),
  };
  await input.saveCheckpoint(checkpoint);
  return checkpoint;
}
