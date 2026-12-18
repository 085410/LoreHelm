import mongoose from 'mongoose';
import type {
  IAgent,
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityToolMapping,
  IMCPServiceCatalog,
  ITenantMCPEntitlement,
  MCPServerDocument,
} from '@lorehelm/data-schemas';
import type { CapabilityToolMappingRecord } from './catalog';
import type { ParsedServerConfig } from '~/mcp/types';
import type { Model } from 'mongoose';
import { fingerprintMCPToolContract } from './fingerprint';
import { hasSkillDependencyDrift, inspectSkillDependencies } from './runtime/dependencies';

type Ownership = { ownershipScope: 'PLATFORM' | 'TENANT'; tenantId?: string };
export type ReviewMapping = CapabilityToolMappingRecord & { providerAvailable: boolean };

export function reviewOwnership(
  scope: Ownership,
):
  | { ownershipScope: 'PLATFORM'; tenantId: { $exists: false } }
  | { ownershipScope: 'TENANT'; tenantId: string } {
  if (scope.ownershipScope === 'PLATFORM')
    return { ownershipScope: 'PLATFORM', tenantId: { $exists: false } };
  if (!scope.tenantId) throw new Error('TENANT_REQUIRED');
  return { ownershipScope: 'TENANT', tenantId: scope.tenantId };
}

/** Compare to the latest complete control-plane inventory; never mutate approved snapshots. */
export async function loadReviewMappings(
  scope: Ownership,
  db: typeof mongoose = mongoose,
): Promise<ReviewMapping[]> {
  const mappings = await (db.models.CapabilityToolMapping as Model<ICapabilityToolMapping>)
    .find(reviewOwnership(scope))
    .maxTimeMS(5000)
    .limit(8001)
    .lean<CapabilityToolMappingRecord[]>();
  if (mappings.length > 8000) throw new Error('REVIEW_MAPPING_BUDGET');
  if (!mappings.length) return [];
  const servers =
    scope.ownershipScope === 'TENANT'
      ? await (db.models.MCPServer as Model<MCPServerDocument>)
          .find({ tenantId: scope.tenantId, _id: { $in: mappings.map((m) => m.providerId) } })
          .maxTimeMS(5000)
          .lean<MCPServerDocument[]>()
      : [];
  const catalogs = await (db.models.MCPServiceCatalog as Model<IMCPServiceCatalog>)
    .find({
      _id: {
        $in: [
          ...mappings.filter((m) => m.providerKind === 'PLATFORM_CATALOG').map((m) => m.providerId),
          ...servers.flatMap((s) => (s.catalogId ? [s.catalogId] : [])),
        ],
      },
    })
    .maxTimeMS(5000)
    .lean<IMCPServiceCatalog[]>();
  const byServer = new Map(servers.map((s) => [String(s._id), s]));
  const byCatalog = new Map(catalogs.map((c) => [String(c._id), c]));
  const entitlementIds = servers.flatMap((server) =>
    server.sourceType === 'PLATFORM_MANAGED' && server.entitlementId ? [server.entitlementId] : [],
  );
  const entitlements = entitlementIds.length
    ? await (db.models.TenantMCPEntitlement as Model<ITenantMCPEntitlement>)
        .find({ tenantId: scope.tenantId, _id: { $in: entitlementIds }, status: 'ACTIVE' })
        .maxTimeMS(5000)
        .lean<ITenantMCPEntitlement[]>()
    : [];
  const byEntitlement = new Map(
    entitlements.map((entitlement) => [String(entitlement._id), entitlement]),
  );
  return mappings.map((mapping) => {
    if (mapping.status !== 'ACTIVE') return { ...mapping, providerAvailable: false };
    const server = byServer.get(String(mapping.providerId));
    let catalog = byCatalog.get(String(mapping.providerId));
    if (mapping.providerKind !== 'PLATFORM_CATALOG')
      catalog =
        server?.sourceType === 'PLATFORM_MANAGED'
          ? byCatalog.get(String(server.catalogId))
          : undefined;
    const provider = mapping.providerKind === 'PLATFORM_CATALOG' ? catalog : server;
    const tools =
      catalog?.toolInventory?.tools ??
      (server?.sourceType !== 'PLATFORM_MANAGED'
        ? (server?.config as ParsedServerConfig | undefined)?.toolContracts
        : undefined);
    const tool = tools?.find((t) => t.name === mapping.toolName);
    const missing = !provider || (tools !== undefined && !tool);
    const changed =
      tool &&
      fingerprintMCPToolContract(
        {
          ...mapping.contractSnapshot,
          description: tool.description ?? '',
          inputSchema: tool.inputSchema ?? { type: 'object' },
          outputSchema: tool.outputSchema,
        },
        { providerKind: mapping.providerKind, providerId: String(mapping.providerId) },
      ) !== mapping.contractFingerprint;
    const providerAvailable = Boolean(
      !missing &&
        !changed &&
        provider?.status !== 'DISABLED' &&
        (!catalog || catalog.status === 'ACTIVE') &&
        (catalog || server)?.health?.status === 'AVAILABLE',
    );
    const entitlement = byEntitlement.get(String(server?.entitlementId));
    const entitled =
      !server ||
      server.sourceType !== 'PLATFORM_MANAGED' ||
      Boolean(
        entitlement &&
          String(entitlement.catalogId) === String(server.catalogId) &&
          String(entitlement.provisionedServerId) === String(server._id),
      );
    return missing || changed
      ? { ...mapping, status: 'STALE', providerAvailable: false }
      : { ...mapping, providerAvailable: providerAvailable && entitled };
  });
}

export function revisionProvidersAvailable(
  revision: IBusinessSkillRevision,
  mappings: ReviewMapping[],
): boolean {
  const available = new Set(
    mappings.filter((mapping) => mapping.providerAvailable).map((mapping) => String(mapping._id)),
  );
  return (revision.toolMembers ?? []).every((member) => available.has(member.mappingId));
}

export function revisionNeedsReview(
  revision: IBusinessSkillRevision,
  mappings: CapabilityToolMappingRecord[],
): boolean {
  const keys = [
    ...new Set(
      [
        ...(revision.requiredCapabilities ?? []),
        ...(revision.resources ?? [])
          .filter((r) => r.status === 'ACTIVE')
          .flatMap((r) => r.requiredCapabilities ?? []),
      ].map((r) => r.key),
    ),
  ];
  return hasSkillDependencyDrift(
    inspectSkillDependencies(revision.toolMembers ?? [], mappings, keys),
  );
}

/** The caller authorizes the assistant first. This gate does not grant MCP permissions. */
export async function readAssistantReview(
  agent: IAgent,
  db: typeof mongoose = mongoose,
): Promise<{
  blocked: boolean;
  skillNames: string[];
  skillIds?: string[];
}> {
  if (!agent.skillBindings?.length) return { blocked: false, skillNames: [] as string[] };
  const scope: Ownership =
    agent.sourceType === 'PLATFORM_MANAGED'
      ? { ownershipScope: 'PLATFORM' }
      : { ownershipScope: 'TENANT', tenantId: agent.tenantId };
  const skills = await (db.models.BusinessSkill as Model<IBusinessSkill>)
    .find({
      ...reviewOwnership(scope),
      _id: { $in: agent.skillBindings.map((b) => b.skillId) },
      deletedAt: { $exists: false },
      status: 'ACTIVE',
    })
    .maxTimeMS(5000)
    .lean<IBusinessSkill[]>();
  const [revisions, mappings] = await Promise.all([
    (db.models.BusinessSkillRevision as Model<IBusinessSkillRevision>)
      .find({
        _id: { $in: skills.map((s) => s.publishedRevisionId).filter(Boolean) },
        skillId: { $in: skills.map((s) => s._id) },
        state: { $in: ['PUBLISHED', 'RETIRED'] },
      })
      .maxTimeMS(5000)
      .lean<IBusinessSkillRevision[]>(),
    loadReviewMappings(scope, db),
  ]);
  const byRevision = new Map(revisions.map((r) => [String(r._id), r]));
  const affected = skills.filter((s) => {
    const revision = byRevision.get(String(s.publishedRevisionId));
    return revision && revisionNeedsReview(revision, mappings);
  });
  return {
    blocked: affected.length > 0,
    skillNames: affected.map((s) => s.name),
    skillIds: affected.map((s) => String(s._id)),
  };
}

export const ASSISTANT_REVIEW_REPLY =
  'LoreHelm 暂时休息一下哦～当前助手绑定的工具接口或技能发布配置发生了变化。请先联系管理员，在助手首页查看差异，移除已废弃的工具、重新配置并发布相关技能。处理完成后，我就可以继续帮你啦！';
export const ASSISTANT_REVIEW_REASON = 'ASSISTANT_REVIEW_REQUIRED';
