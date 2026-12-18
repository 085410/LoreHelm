import { createHash, randomUUID } from 'node:crypto';
import {
  createWorkflowModels,
  createAgentWorkbenchModel,
  tenantStorage,
} from '@lorehelm/data-schemas';
import { agentWorkbenchConfigSchema, workflowConversation, createChatflowDefinition } from '@lorehelm/data-provider';
import type {
  IAgent,
  IAgentCatalog,
  AgentCatalogWorkflow,
  createMethods,
} from '@lorehelm/data-schemas';
import type {
  WorkflowDefinition,
  WorkflowIdentity,
  WorkflowToolReference,
} from '@lorehelm/data-provider';
import { createWorkflowService } from '../workflows/service';
import { ensureWorkflowIndexes } from '../workflows/repository';
import { parseWorkflowDefinition, workflowDigest } from '../workflows/validation';
import type { WorkbenchRelease } from '../workflows/workbench';
import { AgentProductError } from './product';

function fail(code: string): never {
  throw new AgentProductError(code, 409, code);
}
const stableId = (key: string): string => {
  const hash = createHash('sha256').update(key).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

export function createOfficialMcpMapper(
  db: Pick<
    ReturnType<typeof createMethods>,
    | 'findMCPServerByServerName'
    | 'findMCPServerByObjectId'
    | 'findTenantMCPEntitlement'
    | 'findMCPServiceCatalogById'
  >,
): (sourceTenant: string, tenantId: string, serverName: string) => Promise<string> {
  return async (sourceTenant, tenantId, serverName) => {
    const source = await tenantStorage.run({ tenantId: sourceTenant, userId: 'system' }, () =>
      db.findMCPServerByServerName(serverName),
    );
    if (!source?.catalogId || source.sourceType !== 'PLATFORM_MANAGED')
      fail('OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY');
    const catalog = await db.findMCPServiceCatalogById(source.catalogId);
    if (!catalog || catalog.status !== 'ACTIVE') fail('OFFICIAL_WORKFLOW_MCP_UNAVAILABLE');
    const entitlement = await db.findTenantMCPEntitlement({
      tenantId,
      catalogId: source.catalogId,
    });
    const target =
      entitlement?.status === 'ACTIVE' && entitlement.provisionedServerId
        ? await tenantStorage.run({ tenantId, userId: 'system' }, () =>
            db.findMCPServerByObjectId(entitlement.provisionedServerId!),
          )
        : null;
    if (
      !target ||
      target.tenantId !== tenantId ||
      target.status !== 'ACTIVE' ||
      String(target.catalogId) !== String(source.catalogId)
    )
      fail('OFFICIAL_WORKFLOW_MCP_UNAVAILABLE');
    return target.serverName;
  };
}

/** Official catalogs publish tenant-local immutable snapshots; execution still uses the viewer's ACLs. */
export function createOfficialWorkflowService(
  mongoose: typeof import('mongoose'),
  mapMcp: (
    sourceTenant: string,
    tenantId: string,
    serverName: string,
  ) => Promise<string> = async () => fail('OFFICIAL_WORKFLOW_MCP_UNAVAILABLE'),
) {
  const models = createWorkflowModels(mongoose);
  const workbenches = createAgentWorkbenchModel(mongoose);
  const workflows = createWorkflowService(mongoose);
  return {
    async create(
      identity: WorkflowIdentity,
      name: string,
      description = '',
    ): Promise<AgentCatalogWorkflow> {
      const draft = await workflows.saveDraft(identity, {
        name,
        description,
        definition: createChatflowDefinition(80, 160),
      });
      return {
        tenantId: identity.tenantId,
        ownerUserId: identity.userId,
        workflowId: draft.workflowId,
      };
    },
    async selectVersion(
      catalog: IAgentCatalog,
      identity: WorkflowIdentity,
      versionId: string,
    ): Promise<AgentCatalogWorkflow> {
      const ref = catalog.workflow;
      if (!ref || ref.tenantId !== identity.tenantId || ref.ownerUserId !== identity.userId)
        throw new AgentProductError(
          'Only the official workflow author can publish its version',
          403,
          'OFFICIAL_WORKFLOW_AUTHOR_REQUIRED',
        );
      const version = await workflows.getVersion(identity, versionId);
      if (version.workflowId !== ref.workflowId || version.purpose !== 'release')
        fail('OFFICIAL_WORKFLOW_VERSION_INVALID');
      return {
        tenantId: ref.tenantId,
        ownerUserId: ref.ownerUserId,
        workflowId: ref.workflowId,
        versionId,
        version: version.version,
      };
    },
    async provision({
      catalog,
      agent,
      tenantId,
    }: {
      catalog: IAgentCatalog;
      agent: IAgent;
      tenantId: string;
      actorId: string;
    }): Promise<void> {
      const ref = catalog.workflow;
      if (!ref?.versionId) fail('OFFICIAL_WORKFLOW_NOT_PUBLISHED');
      await ensureWorkflowIndexes(models);
      await workbenches.createIndexes();
      const cache = new Map<string, { workflowId: string; versionId: string; digest: string }>();
      const pending = new Set<string>();
      const copy = async (
        workflowId: string,
        versionId: string,
        depth = 0,
      ): Promise<{ workflowId: string; versionId: string; digest: string }> => {
        if (depth > 4 || pending.has(versionId)) fail('OFFICIAL_WORKFLOW_DEPENDENCY_INVALID');
        const cached = cache.get(versionId);
        if (cached) return cached;
        const source = await models.Version.findOne({
          tenantId: ref.tenantId,
          versionId,
          workflowId,
        }).lean();
        if (!source || source.purpose === 'debug') fail('OFFICIAL_WORKFLOW_VERSION_INVALID');
        if (source.sourceAssistantIds?.length) fail('OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY');
        pending.add(versionId);
        const definition = parseWorkflowDefinition(JSON.parse(source.definitionJson));
        const mapTool = async (tool: WorkflowToolReference): Promise<WorkflowToolReference> => {
          if (tool.source === 'skill') fail('OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY');
          if (tool.source !== 'mcp') return tool;
          return { ...tool, resourceId: await mapMcp(ref.tenantId, tenantId, tool.resourceId) };
        };
        const nodes = await Promise.all(
          definition.nodes.map(async (node) => {
            if (
              JSON.stringify(node.inputs).match(
                /"(?:file_id|fileId|templateFileId|knowledgeBaseId)"\s*:/,
              )
            )
              fail('OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY');
            if (node.type === 'llm' || node.type === 'agent') {
              if (
                node.config.ontologySourceIds?.length ||
                (node.type === 'agent' && node.config.knowledgeBaseIds.length)
              )
                fail('OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY');
              return {
                ...node,
                config: {
                  ...node.config,
                  tools: await Promise.all((node.config.tools ?? []).map(mapTool)),
                },
              };
            }
            if (node.type === 'mcp')
              return {
                ...node,
                config: {
                  ...node.config,
                  serverName: await mapMcp(ref.tenantId, tenantId, node.config.serverName),
                },
              };
            if (node.type === 'tool')
              return { ...node, config: { tool: await mapTool(node.config.tool) } };
            if (node.type !== 'subworkflow') return node;
            if (node.config.sourceAssistantId) fail('OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY');
            const child = await copy(node.config.workflowId, node.config.versionId, depth + 1);
            return { ...node, config: child };
          }),
        );
        const mapped: WorkflowDefinition = parseWorkflowDefinition({ ...definition, nodes });
        const result = {
          workflowId: stableId(`official:${catalog._id}:${tenantId}:${workflowId}`),
          versionId: stableId(`official:${catalog._id}:${tenantId}:${versionId}`),
          digest: workflowDigest(mapped),
        };
        const existing = await models.Version.findOne({
          tenantId,
          versionId: result.versionId,
        }).lean();
        if (existing && existing.digest !== result.digest)
          fail('OFFICIAL_WORKFLOW_DEPENDENCY_CHANGED');
        if (!existing) {
          try {
            await models.Version.create({
              ...result,
              tenantId,
              ownerUserId: ref.ownerUserId,
              version: source.version,
              name: catalog.name,
              description: catalog.description,
              definitionJson: JSON.stringify(mapped),
              publishedAt: source.publishedAt,
              purpose: 'dependency',
              sourceRevision: source.sourceRevision,
            });
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 11000)) throw error;
            const winner = await models.Version.findOne({
              tenantId,
              versionId: result.versionId,
            }).lean();
            if (winner?.digest !== result.digest) fail('OFFICIAL_WORKFLOW_DEPENDENCY_CHANGED');
          }
        }
        pending.delete(versionId);
        cache.set(versionId, result);
        return result;
      };
      const version = await copy(ref.workflowId, ref.versionId);
      const record = await models.Version.findOne({
        tenantId,
        versionId: version.versionId,
      }).lean();
      if (!record) fail('OFFICIAL_WORKFLOW_VERSION_INVALID');
      const conversation = workflowConversation(
        parseWorkflowDefinition(JSON.parse(record.definitionJson)),
      );
      const config = agentWorkbenchConfigSchema.parse({
        applicationVersion: 1,
        name: catalog.name,
        description: catalog.description ?? '',
        greeting: conversation.greeting ?? '',
        conversation_starters: conversation.conversationStarters ?? [],
        workflow: {
          kind: 'published',
          workflowId: version.workflowId,
          versionId: version.versionId,
        },
      });
      const publication: WorkbenchRelease = {
        publicationId: randomUUID(),
        revision: record.version,
        mode: 'workflow',
        publishedAt: new Date().toISOString(),
        ...version,
        config,
        ownerUserId: ref.ownerUserId,
        avatar: catalog.icon ? { filepath: catalog.icon, source: 'local' } : undefined,
      };
      await workbenches.updateOne(
        { tenantId, assistantId: agent.id },
        {
          $setOnInsert: { ownerUserId: ref.ownerUserId },
          $set: {
            configJson: JSON.stringify(config),
            publicationJson: JSON.stringify(publication),
          },
          $inc: { revision: 1 },
          $addToSet: {
            publicationRefs: {
              workflowId: version.workflowId,
              versionId: version.versionId,
              ownerUserId: ref.ownerUserId,
            },
          },
        },
        { upsert: true, runValidators: true },
      );
    },
  };
}
