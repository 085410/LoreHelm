import { Types } from 'mongoose';
import { WORKFLOW_MAINTENANCE_CODE, WORKFLOW_MAINTENANCE_MESSAGE } from '@lorehelm/data-provider';
import type { IAgent, IAgentCatalog, ICapabilityToolMapping } from '@lorehelm/data-schemas';
import { isOfficialResourceAuthor } from '~/authorization/administrator';
import { AgentProductError } from './product';

export async function prepareOfficialAgent(
  mongoose: typeof import('mongoose'),
  input: { catalogId: string; tenantId: string; userId: string },
  deps: {
    workflowMaintenance?: boolean;
    findAgentCatalogById: (id: string) => Promise<IAgentCatalog | null>;
    findMcpCatalogByKey: (key: string) => Promise<{ _id: unknown } | null>;
    enableMcp: (id: string, tenantId: string, userId: string) => Promise<unknown>;
    enableAgent: (id: string, tenantId: string, userId: string) => Promise<{ agent: IAgent }>;
  },
): Promise<IAgent | null> {
  const { catalogId, tenantId, userId } = input;
  if (
    !Types.ObjectId.isValid(catalogId) ||
    !(await isOfficialResourceAuthor(mongoose, userId, tenantId))
  )
    return null;
  const catalog = await deps.findAgentCatalogById(catalogId);
  if (!catalog || catalog.status !== 'ACTIVE' || String(catalog.createdBy) !== userId) return null;
  if (deps.workflowMaintenance && catalog.orchestrationMode === 'workflow')
    throw new AgentProductError(WORKFLOW_MAINTENANCE_MESSAGE, 503, WORKFLOW_MAINTENANCE_CODE);

  const entitlement = await mongoose.models.TenantAgentEntitlement.findOne({
    tenantId,
    catalogId,
    status: 'ACTIVE',
  })
    .select('_id provisionedAgentId')
    .lean<{ _id: Types.ObjectId; provisionedAgentId?: Types.ObjectId }>();
  const existing = entitlement?.provisionedAgentId
    ? await mongoose.models.Agent.findOne({
        _id: entitlement.provisionedAgentId,
        tenantId,
        catalogId,
        entitlementId: entitlement._id,
        sourceType: 'PLATFORM_MANAGED',
      }).lean<IAgent>()
    : null;

  const skills = await mongoose.models.BusinessSkill.find({
    _id: { $in: (catalog.skillBindings ?? []).map(({ skillId }) => skillId) },
    ownershipScope: 'PLATFORM',
  })
    .select('publishedRevisionId')
    .lean<Array<{ publishedRevisionId?: Types.ObjectId }>>();
  const revisions = await mongoose.models.BusinessSkillRevision.find({
    _id: {
      $in: skills.flatMap(({ publishedRevisionId }) =>
        publishedRevisionId ? [publishedRevisionId] : [],
      ),
    },
  })
    .select('toolMembers requiredCapabilities resources')
    .lean<
      Array<{
        toolMembers?: Array<{ mappingId: string }>;
        requiredCapabilities?: Array<{ key: string }>;
        resources?: Array<{ status: string; requiredCapabilities?: Array<{ key: string }> }>;
      }>
    >();
  const mappings = await mongoose.models.CapabilityToolMapping.find({
    ownershipScope: 'PLATFORM',
    providerKind: 'PLATFORM_CATALOG',
    status: 'ACTIVE',
    $or: [
      {
        _id: {
          $in: revisions
            .flatMap(({ toolMembers }) => (toolMembers ?? []).map(({ mappingId }) => mappingId))
            .filter((id) => Types.ObjectId.isValid(id)),
        },
      },
      {
        capabilityKey: {
          $in: revisions.flatMap(({ requiredCapabilities, resources }) =>
            [
              ...(requiredCapabilities ?? []),
              ...(resources ?? [])
                .filter(({ status }) => status === 'ACTIVE')
                .flatMap((resource) => resource.requiredCapabilities ?? []),
            ].map(({ key }) => key),
          ),
        },
      },
    ],
  })
    .select('providerId')
    .lean<Pick<ICapabilityToolMapping, 'providerId'>[]>();
  const explicit = await Promise.all(
    (catalog.mcpDependencies ?? []).map(({ catalogKey }) => deps.findMcpCatalogByKey(catalogKey)),
  );
  const mcpIds = new Set([
    ...mappings.map(({ providerId }) => String(providerId)),
    ...explicit.flatMap((mcp) => (mcp ? [String(mcp._id)] : [])),
  ]);
  const available = await mongoose.models.TenantMCPEntitlement.distinct('catalogId', {
    tenantId,
    catalogId: { $in: [...mcpIds] },
    status: 'ACTIVE',
    provisionedServerId: { $exists: true },
  });
  const provisioned = new Set(available.map(String));
  for (const mcpId of mcpIds) {
    if (!provisioned.has(mcpId)) await deps.enableMcp(mcpId, tenantId, userId);
  }
  return existing ?? (await deps.enableAgent(catalogId, tenantId, userId)).agent;
}
