import { validateWorkflowReferences } from './contracts';
import { createWorkflowManagement } from './management';
import { workflowAccess } from './access';
import { createHash, randomUUID } from 'node:crypto';
import { workflowTestDefinition } from './testing';
import { planWorkflowV2Migration } from './migration';
import { summarizeWorkflowAudit } from './audit';
import mongoose from 'mongoose';
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '@cfworker/json-schema';
import { cloneDeep } from 'lodash';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  getTenantId,
  isPlatformManagedAgent,
  createAgentWorkbenchModel,
  createWorkflowModels,
} from '@lorehelm/data-schemas';
import {
  workflowValueSchema,
  workflowConversation,
  agentAvatarPresetPath,
  agentWorkbenchConfigSchema,
  PermissionBits,
  StepTypes,
  FileSources,
  isEphemeralAgentId,
  isWorkflowNodeTestable,
  agentWorkflowReferenceSchema,
  WORKFLOW_MAINTENANCE_CODE,
  WORKFLOW_MAINTENANCE_MESSAGE,
} from '@lorehelm/data-provider';
import type {
  Agent,
  WorkflowDefinition,
  WorkflowIdentity,
  WorkflowExecutionIdentity,
  WorkflowNode,
  WorkflowToolReference,
  WorkflowToolDescriptor,
  WorkflowValue,
  WorkflowObject,
  WorkflowVersion,
  AgentWorkbenchDebugResult,
} from '@lorehelm/data-provider';
import type { IUser, ModelServiceCredentialBinding } from '@lorehelm/data-schemas';
import type { RequestHandler, Response } from 'express';
import type {
  BaseInitializeParams,
  EndpointTokenConfig,
  RequestBody,
  ServerRequest,
  ServerSentEvent,
} from '~/types';
import type { AssistantModelExecutionPrincipal } from '~/modelServices/service';
import type { MCPManager } from '~/mcp/MCPManager';
import type { MCPServersRegistry } from '~/mcp/registry/MCPServersRegistry';
import type { ParsedServerConfig, MCPToolCallResponse } from '~/mcp/types';
import type { FlowStateManager } from '~/flow/manager';
import type { MCPOAuthTokens } from '~/mcp/oauth';
import { fingerprintMCPToolContract } from '~/businessSkills/fingerprint';
import { readMcpRuntimeToolMetadata } from '~/mcp/metadata';
import { SkillExecutorClient } from '~/sandbox/client';
import { personalSkillExecutionEnabled } from '~/sandbox/policy';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { WorkflowModelPrompt } from './model';
import { GenerationJobManager } from '~/stream/GenerationJobManager';
import { createWorkflowService } from './service';
import { createWorkflowDomainService } from './domain';
import type { WorkflowDomainAccess } from './domain';
import { assertWorkflowPythonHealth } from './python';
import { businessToolOutcome } from '~/agents/outcome';
import {
  parseWorkflowDefinition,
  validateWorkflowDefinition,
  assertWorkflowPublishable,
  assertWorkflowAvailable,
  workflowDigest,
  WorkflowError,
  WorkflowToolResultError,
} from './validation';
import { isPersonalAgentOwner } from '~/agents/authoring';
import { workflowModelBindingDigest } from './binding';
import type { WorkflowMCPContext } from './mcp';
import type { PrivateArtifactFile } from '../artifacts/persist';
import type { WorkflowNodeContext } from './runtime';
import { createWorkbenchService } from './workbench';
import { workflowNodeAgent } from './models';
import { createWorkbenchRouter } from './workbenchRoutes';
import { executeWorkflowEntry } from './executor';
import type { WorkflowEntryDependencies } from './executor';
import { WorkflowContractError, validateWorkflowToolBindings } from './contracts';
import { parseWorkflowTextAnswer } from './control';
import { workflowConversationContext } from './conversation';
import { tenantAdministratorScope } from '~/authorization/administrator';
import { activeOntologySourceSelection, authorizeOntologySources } from '~/remoteKnowledge/context';
import { createWorkflowAttachments, workflowAttachmentIds } from './attachments';
import type { WorkflowAttachmentStorage, WorkflowAttachmentFile } from './attachments';

type WorkflowRequest = ServerRequest<
  RequestBody & { files?: Array<{ file_id: string }>; workflowReply?: object },
  Record<string, string>
> & {
  _resumableStreamId?: string;
};
type NativePermissionContext = {
  canCallTool: (
    user: IUser,
    serverName: string,
    config: ParsedServerConfig,
    toolName: string,
  ) => Promise<boolean>;
};
type Dependencies = {
  maintenance?: boolean;
  attachmentStorage?: Pick<WorkflowAttachmentStorage, 'open'>;
  auth: RequestHandler;
  config: RequestHandler;
  canManage: (req: ServerRequest) => Promise<boolean>;
  canAuthor: (req: ServerRequest) => Promise<boolean>;
  canAuthorDomain: (req: ServerRequest, scope: 'TENANT' | 'PLATFORM') => Promise<boolean>;
  canRunCode: (req: ServerRequest) => Promise<boolean>;
  refreshUser: (req: ServerRequest) => Promise<IUser | null>;
  preflightModel: (
    req: ServerRequest,
    agent: Agent,
    prompt: WorkflowModelPrompt,
    endpointTokenConfig?: EndpointTokenConfig,
  ) => Promise<void>;
  recordUsage: (
    req: ServerRequest,
    usage: UsageMetadata,
    identity: WorkflowExecutionIdentity,
    endpointTokenConfig?: EndpointTokenConfig,
  ) => Promise<void>;
  freshModel: (req: ServerRequest, agent: Agent) => Promise<AssistantModelExecutionPrincipal>;
  loadAssistant: (id: string, tenantId: string) => Promise<Agent | null>;
  canAccessAssistant: (req: ServerRequest, agent: Agent, permission: number) => Promise<boolean>;
  permissions: (req: ServerRequest) => NativePermissionContext;
  mcpContext: (req: ServerRequest, serverName: string) => Promise<WorkflowMCPContext>;
  registry: () => MCPServersRegistry;
  manager: () => MCPManager;
  flow: () => FlowStateManager<MCPOAuthTokens | null>;
  db: BaseInitializeParams['db'];
  resolveModelBinding?: (
    req: ServerRequest,
    model: import('@lorehelm/data-provider').WorkflowModel,
  ) => Promise<
    | z.infer<typeof import('@lorehelm/data-provider').workflowModelCredentialSchema>
    | ModelServiceCredentialBinding
    | null
    | undefined
  >;
  pluginTools?: {
    list: (req: ServerRequest) => Promise<WorkflowToolDescriptor[]>;
    resolve: (req: ServerRequest, ref: WorkflowToolReference) => Promise<WorkflowToolDescriptor>;
    prepare: (req: ServerRequest, ref: WorkflowToolReference) => Promise<WorkflowToolReference>;
    execute: (
      req: ServerRequest,
      ref: WorkflowToolReference,
      context: WorkflowNodeContext,
      authorize: () => Promise<void>,
    ) => Promise<{ output: WorkflowValue; files?: PrivateArtifactFile[] }>;
  };
  knowledge?: (
    req: ServerRequest,
    ids: string[],
    query: string,
    signal: AbortSignal,
  ) => Promise<WorkflowValue>;
  checkKnowledge?: (req: ServerRequest, ids: string[]) => Promise<void>;
  persistDebug?: (
    req: ServerRequest,
    result: AgentWorkbenchDebugResult,
    messageId: string,
    assistantId: string,
  ) => Promise<void>;
};
type TextPart = { type: 'text'; text: string };
type ChatClient = {
  options?: { attachments?: WorkflowAttachmentFile[] };
  conversationId?: string;
  responseMessageId?: string;
  contentParts: TextPart[];
  workflowRun?: {
    runId: string;
    workflowId: string;
    versionId: string;
    bindingVersion: number;
    status: string;
    errorCode?: string;
    waiting?: import('@lorehelm/data-provider').WorkflowWaitingInput;
  };
  buildMessages: (...args: never[]) => Promise<{ prompt: never[]; promptTokens: number }>;
  sendCompletion: (...args: never[]) => Promise<{ completion: TextPart[]; metadata: object }>;
};
type WorkflowAttachInput<C extends ChatClient> = {
  req: WorkflowRequest;
  agent: Agent;
  principal?: AssistantModelExecutionPrincipal;
  signal: AbortSignal;
  createClient: () => C;
  artifactPromises?: Promise<unknown>[];
};
export interface WorkflowIntegration {
  router: Router;
  attach<C extends ChatClient>(input: WorkflowAttachInput<C>): Promise<C | undefined>;
  provision(req: WorkflowRequest, id: string): Promise<{ status: 'DRAFT'; errorCode: string }>;
  syncInstructions(req: WorkflowRequest, id: string): Promise<boolean>;
  resolvePublishedAgent(req: WorkflowRequest, agent: Agent): Promise<Agent>;
  decorateAgents(req: WorkflowRequest, agents: Agent[]): Promise<Agent[]>;
}
const saveSchema = z
  .object({
    workflowId: z.string().uuid().optional(),
    name: z.string().min(1).max(160),
    description: z.string().max(1000).optional(),
    definition: z.custom<WorkflowDefinition>(),
    expectedRevision: z.number().int().min(1).optional(),
  })
  .strict();
const bindingSchema = z
  .object({
    mode: z.enum(['workflow', 'legacy']).default('workflow'),
    workflowId: z.string().uuid().optional(),
    versionId: z.string().uuid().optional(),
    expectedBindingVersion: z.number().int().min(0).default(0),
  })
  .strict();
const actor = (req: ServerRequest): WorkflowIdentity => {
  const user = req.user;
  if (!user?.id || !user.tenantId || getTenantId() !== user.tenantId)
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  return { tenantId: user.tenantId, userId: user.id, role: user.role };
};
const publicBinding = (
  binding: Awaited<ReturnType<ReturnType<typeof createWorkflowService>['getBinding']>>,
) => {
  if (!binding) return null;
  const { ownerUserId: _owner, ...value } = binding;
  return value;
};

export function createWorkflowIntegration(deps: Dependencies): WorkflowIntegration {
  const loadUploads: WorkflowAttachmentStorage['load'] = (req, ids) => {
    const identity = actor(req);
    return mongoose.connection
      .collection<WorkflowAttachmentFile>('files')
      .find({
        file_id: { $in: ids },
        tenantId: identity.tenantId,
        user: {
          $in: mongoose.isValidObjectId(identity.userId)
            ? [identity.userId, new mongoose.Types.ObjectId(identity.userId)]
            : [identity.userId],
        },
      })
      .toArray();
  };
  const attachments = createWorkflowAttachments({
    load: loadUploads,
    open: async (req, file) => {
      if (!deps.attachmentStorage) throw new WorkflowError('WORKFLOW_ATTACHMENT_ADAPTER_REQUIRED');
      return deps.attachmentStorage.open(req, file);
    },
  });
  const domains = createWorkflowDomainService(mongoose);
  const workbenches = createWorkbenchService(mongoose);
  async function domainScope(
    req: ServerRequest,
    skillId: string,
  ): Promise<WorkflowDomainAccess['scope']> {
    const identity = actor(req);
    if (!mongoose.isObjectIdOrHexString(skillId))
      throw new WorkflowError('WORKFLOW_DOMAIN_CONFIG_INVALID');
    const record = await mongoose.models.BusinessSkill.findOne({
      _id: skillId,
      $or: [
        { ownershipScope: 'TENANT', tenantId: identity.tenantId },
        { ownershipScope: 'PLATFORM', tenantId: { $exists: false } },
      ],
    })
      .select('ownershipScope tenantId')
      .lean<{ ownershipScope: 'TENANT' | 'PLATFORM'; tenantId?: string }>();
    if (!record) throw new WorkflowError('WORKFLOW_DOMAIN_NOT_FOUND', 404);
    return record.ownershipScope === 'PLATFORM'
      ? { ownershipScope: 'PLATFORM' }
      : { ownershipScope: 'TENANT', tenantId: identity.tenantId };
  }
  function domainAuthor(
    req: ServerRequest,
    scope: WorkflowDomainAccess['scope'],
  ): WorkflowDomainAccess {
    return {
      identity: actor(req),
      scope,
      ownPlansOnly: true,
      authorize: async () => {
        await refresh(req);
        if (!(await deps.canAuthorDomain(req, scope.ownershipScope)))
          throw new WorkflowError('WORKFLOW_DOMAIN_FORBIDDEN', 403);
      },
    };
  }
  async function refresh(req: ServerRequest) {
    const identity = actor(req);
    const current = await deps.refreshUser(req);
    if (
      !current ||
      String(current._id ?? current.id) !== identity.userId ||
      current.tenantId !== identity.tenantId ||
      !current.role
    )
      throw new WorkflowError('WORKFLOW_IDENTITY_REVOKED', 403);
    current.id = identity.userId;
    req.user = current;
    return { ...identity, role: current.role };
  }
  async function assistant(req: ServerRequest, id: string, permission = PermissionBits.VIEW) {
    const identity = await refresh(req);
    const value = await deps.loadAssistant(id, identity.tenantId);
    if (!value || !(await deps.canAccessAssistant(req, value, permission)))
      throw new WorkflowError('WORKFLOW_ASSISTANT_FORBIDDEN', 403);
    return value;
  }
  async function contract(req: ServerRequest, node: Extract<WorkflowNode, { type: 'mcp' }>) {
    actor(req);
    const config = await deps.registry().getServerConfig(node.config.serverName, req.user!.id);
    if (
      !config?.dbId ||
      !(await deps
        .permissions(req)
        .canCallTool(req.user!, node.config.serverName, config, node.config.toolName))
    )
      throw new WorkflowError('WORKFLOW_MCP_FORBIDDEN', 403);
    const tool = (await readMcpRuntimeToolMetadata(config)).find(
      (value) => value.name === node.config.toolName,
    );
    if (!tool) throw new WorkflowError('WORKFLOW_MCP_CONTRACT_MISSING', 409);
    const fingerprint = fingerprintMCPToolContract(
      {
        providerName: node.config.serverName,
        toolName: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
      },
      {
        providerKind: config.sourceType === 'PLATFORM_MANAGED' ? 'PLATFORM_CATALOG' : 'MCP_SERVER',
        providerId: config.sourceType === 'PLATFORM_MANAGED' ? config.catalogId! : config.dbId,
      },
    );
    return { config, tool, fingerprint };
  }
  const mcpNode = (ref: WorkflowToolReference): Extract<WorkflowNode, { type: 'mcp' }> => ({
    id: 'tool',
    name: ref.operation,
    type: 'mcp',
    inputs: {},
    config: {
      serverName: ref.resourceId,
      toolName: ref.operation,
      contractFingerprint: ref.contractFingerprint || '',
      effect: 'read',
    },
  });
  async function resolveTool(
    req: ServerRequest,
    ref: WorkflowToolReference,
  ): Promise<WorkflowToolDescriptor> {
    if (ref.source !== 'mcp') {
      if (!deps.pluginTools) throw new WorkflowError('WORKFLOW_TOOL_UNAVAILABLE', 409);
      return deps.pluginTools.resolve(req, ref);
    }
    const current = await contract(req, mcpNode(ref));
    if (ref.contractFingerprint && ref.contractFingerprint !== current.fingerprint)
      throw new WorkflowError('WORKFLOW_MCP_CONTRACT_CHANGED', 409);
    return {
      ref: {
        source: 'mcp',
        resourceId: ref.resourceId,
        operation: ref.operation,
        contractFingerprint: current.fingerprint,
      },
      resourceName: current.config.title || ref.resourceId,
      name: current.tool.name,
      description: current.tool.description || '',
      inputSchema: z.record(workflowValueSchema).parse(current.tool.inputSchema),
      output: current.tool.outputSchema
        ? { kind: 'schema', schema: z.record(workflowValueSchema).parse(current.tool.outputSchema) }
        : { kind: 'mcp' },
      adapter: 'mcp',
      dependency: { status: 'READY' },
      network: 'remote',
      effect: 'write',
    };
  }
  async function toolCatalog(req: ServerRequest): Promise<WorkflowToolDescriptor[]> {
    const servers = await mongoose.models.MCPServer.find({
      tenantId: actor(req).tenantId,
      status: 'ACTIVE',
    })
      .select('serverName')
      .lean<Array<{ serverName: string }>>();
    const result: WorkflowToolDescriptor[] = [];
    for (const server of servers) {
      const config = await deps.registry().getServerConfig(server.serverName, req.user!.id);
      if (!config?.dbId) continue;
      for (const tool of await readMcpRuntimeToolMetadata(config)) {
        try {
          result.push(
            await resolveTool(req, {
              source: 'mcp',
              resourceId: server.serverName,
              operation: tool.name,
            }),
          );
        } catch {
          continue;
        }
      }
    }
    if (deps.pluginTools) result.push(...(await deps.pluginTools.list(req)));
    return result;
  }
  async function reusableVersion(
    req: ServerRequest,
    ref: { sourceAssistantId: string; workflowId: string; versionId: string },
  ): Promise<WorkflowVersion> {
    await assistant(req, ref.sourceAssistantId);
    const source = await createAgentWorkbenchModel(mongoose)
      .findOne({
        tenantId: actor(req).tenantId,
        assistantId: ref.sourceAssistantId,
      })
      .lean();
    const release = await workbenches.release(actor(req), ref.sourceAssistantId);
    const grant =
      source?.publicationRefs?.find(
        (item) => item.workflowId === ref.workflowId && item.versionId === ref.versionId,
      ) ||
      (release?.workflowId === ref.workflowId && release.versionId === ref.versionId
        ? release
        : undefined);
    if (!grant) throw new WorkflowError('WORKFLOW_REUSE_FORBIDDEN', 403);
    const version = await read().getVersion(
      {
        tenantId: actor(req).tenantId,
        userId: grant.ownerUserId,
      },
      ref.versionId,
    );
    for (const id of version.sourceAssistantIds || []) await assistant(req, id);
    return version;
  }
  async function subworkflowVersion(
    req: ServerRequest,
    ref: Extract<WorkflowNode, { type: 'subworkflow' }>['config'],
  ): Promise<WorkflowVersion> {
    const version = ref.sourceAssistantId
      ? await reusableVersion(req, { ...ref, sourceAssistantId: ref.sourceAssistantId })
      : await createWorkflowService(mongoose).getVersion(actor(req), ref.versionId);
    if (
      version.workflowId !== ref.workflowId ||
      version.digest !== ref.digest ||
      version.purpose === 'debug'
    )
      throw new WorkflowError('WORKFLOW_SUBWORKFLOW_VERSION_CHANGED', 409);
    if (
      !ref.sourceAssistantId &&
      version.purpose === 'dependency' &&
      !(await createAgentWorkbenchModel(mongoose).exists({
        tenantId: actor(req).tenantId,
        publicationRefs: {
          $elemMatch: { versionId: ref.versionId, ownerUserId: actor(req).userId },
        },
      }))
    )
      throw new WorkflowError('WORKFLOW_SUBWORKFLOW_NOT_PUBLISHED', 403);
    for (const id of [
      ...(version.sourceAssistantIds || []),
      ...(ref.sourceAssistantId ? [ref.sourceAssistantId] : []),
    ])
      await assistant(req, id);
    return {
      ...version,
      sourceAssistantIds: [
        ...new Set([
          ...(version.sourceAssistantIds || []),
          ...(ref.sourceAssistantId ? [ref.sourceAssistantId] : []),
        ]),
      ],
    };
  }
  async function prepareTool(req: ServerRequest, ref: WorkflowToolReference) {
    if (ref.source !== 'mcp') {
      if (!deps.pluginTools) throw new WorkflowError('WORKFLOW_TOOL_UNAVAILABLE', 409);
      return deps.pluginTools.prepare(req, ref);
    }
    return (await resolveTool(req, ref)).ref;
  }
  async function prepare(
    req: ServerRequest,
    definition: WorkflowDefinition,
    ancestors: string[] = [],
  ): Promise<WorkflowDefinition> {
    const fixed = cloneDeep(parseWorkflowDefinition(definition));
    for (const node of fixed.nodes) {
      if (node.type === 'subworkflow') {
        if (ancestors.length >= 4 || ancestors.includes(node.config.versionId))
          throw new WorkflowError('WORKFLOW_SUBWORKFLOW_CYCLE_OR_DEPTH_LIMIT', 409);
        const child = await subworkflowVersion(req, node.config);
        const prepared = await prepare(req, child.definition, [...ancestors, child.versionId]);
        if (workflowDigest(prepared) !== child.digest)
          throw new WorkflowError('WORKFLOW_SUBWORKFLOW_REPUBLICATION_REQUIRED', 409);
      }
      if (node.type === 'tool') node.config.tool = await prepareTool(req, node.config.tool);
      if (node.type === 'agent' || (node.type === 'llm' && node.config.tools?.length)) {
        node.config.tools = await Promise.all(
          (node.config.tools ?? []).map((ref) => prepareTool(req, ref)),
        );
        if (node.type === 'agent' && node.config.knowledgeBaseIds.length) {
          if (!deps.checkKnowledge) throw new WorkflowError('WORKFLOW_KNOWLEDGE_UNAVAILABLE', 409);
          await deps.checkKnowledge(req, node.config.knowledgeBaseIds);
        }
      }
      if ((node.type === 'llm' || node.type === 'agent') && !node.config.model)
        throw new WorkflowContractError([
          {
            path: `nodes.${fixed.nodes.indexOf(node)}.config.model`,
            message: '请选择此节点使用的大模型',
          },
        ]);
      if (node.type === 'llm' || node.type === 'agent')
        await authorizeOntologySources(req, node.config.ontologySourceIds);
      if ((node.type === 'llm' || node.type === 'agent') && node.config.model) {
        if (!deps.resolveModelBinding)
          throw new WorkflowError('WORKFLOW_MODEL_ADAPTER_REQUIRED', 409);
        const credential = await deps.resolveModelBinding(req, node.config.model);
        if (credential)
          node.config.modelCredential = {
            modelServiceId: credential.modelServiceId.toString(),
            modelCredentialOwnerUserId: credential.modelCredentialOwnerUserId.toString(),
            modelCredentialOwnerTenantId: credential.modelCredentialOwnerTenantId,
          };
        else delete node.config.modelCredential;
      }
      if (node.type === 'domain')
        throw new WorkflowError('WORKFLOW_DOMAIN_MIGRATION_REQUIRED', 409);
      if (node.type === 'mcp') {
        const current = await contract(req, node);
        if (node.config.effect !== 'read')
          throw new WorkflowError('WORKFLOW_WRITE_TOOL_NOT_ENABLED', 409);
        if (current.fingerprint !== node.config.contractFingerprint)
          throw new WorkflowError('WORKFLOW_MCP_CONTRACT_CHANGED', 409);
      }
      if (node.type === 'python') {
        if (!personalSkillExecutionEnabled() || !(await deps.canRunCode(req)))
          throw new WorkflowError('WORKFLOW_PYTHON_FORBIDDEN', 403);
        const health = await new SkillExecutorClient().health();
        assertWorkflowPythonHealth(health);
        node.config.imageId = health.imageId;
      }
    }
    const descriptors = fixed.nodes.some((node) => node.type === 'tool' || node.type === 'mcp')
      ? await toolCatalog(req)
      : [];
    if (fixed.nodes.some((node) => node.type === 'tool')) {
      const result = validateWorkflowToolBindings(fixed, descriptors);
      if (!result.valid) throw new WorkflowContractError(result.issues);
    }
    const references = validateWorkflowReferences(fixed, descriptors);
    if (!references.valid) throw new WorkflowContractError(references.issues);
    return fixed;
  }
  const router = Router();
  router.use(deps.auth, deps.config);
  const handle =
    (fn: (req: WorkflowRequest, res: Response) => Promise<void>): RequestHandler =>
    async (req, res) => {
      try {
        const request = req as WorkflowRequest;
        await refresh(request);
        await fn(request, res);
      } catch (error) {
        let status = 500;
        let code = 'WORKFLOW_INTERNAL_ERROR';
        if (error instanceof WorkflowError) {
          status = error.status;
          code = error.code;
        } else if (error instanceof z.ZodError) {
          status = 400;
          code = 'WORKFLOW_INVALID_REQUEST';
        }
        res.status(status).json({
          error: code,
          ...(code === WORKFLOW_MAINTENANCE_CODE ? { message: WORKFLOW_MAINTENANCE_MESSAGE } : {}),
          ...(error instanceof WorkflowContractError ? { issues: error.issues } : {}),
        });
      }
    };
  const read = () => createWorkflowService(mongoose);
  const resources = createWorkflowManagement(mongoose);
  const manage = async (req: ServerRequest) => {
    await refresh(req);
    if (!(await deps.canAuthor(req))) throw new WorkflowError('WORKFLOW_AUTHORING_FORBIDDEN', 403);
    return actor(req);
  };
  const canRead = manage;
  const editable = async (req: ServerRequest, id: string) => {
    await manage(req);
    const current = await assistant(req, id, PermissionBits.EDIT);
    if (isPlatformManagedAgent(current))
      throw new WorkflowError('WORKFLOW_PLATFORM_BINDING_FORBIDDEN', 403);
    if (!isPersonalAgentOwner(actor(req), current))
      throw new WorkflowError('WORKFLOW_BINDING_FORBIDDEN', 403);
    return current;
  };
  router.use(
    '/agents/:agentId/workbench',
    createWorkbenchRouter({
      mongoose,
      maintenance: deps.maintenance,
      identity: actor,
      editable: async (req, id) => {
        const agent = await editable(req, id);
        if (agent.workflowRequired !== true)
          throw new WorkflowError('WORKBENCH_WORKFLOW_MODE_REQUIRED', 409);
        return agent;
      },
      reusable: reusableVersion,
      conversation: async (req, conversationId, assistantId, create) => {
        const sessions = mongoose.connection.collection('workflowdebugsessions');
        const scope = { ...actor(req), assistantId, conversationId };
        if (create) {
          if (await mongoose.models.Conversation.exists({ conversationId }))
            throw new WorkflowError('WORKBENCH_CONVERSATION_FORBIDDEN', 403);
          await sessions.createIndex({ conversationId: 1 }, { unique: true });
          await sessions.insertOne({ ...scope, createdAt: new Date() });
        } else if (!(await sessions.findOne(scope))) {
          throw new WorkflowError('WORKBENCH_DEBUG_CONVERSATION_REQUIRED', 403);
        }
      },
      prepare,
      run: (req, options) => runEntry(req, { ...options, debug: true }),
    }),
  );
  router.get(
    '/reusable',
    handle(async (req, res) => {
      await manage(req);
      const records = await createAgentWorkbenchModel(mongoose)
        .find({ tenantId: actor(req).tenantId, publicationJson: { $exists: true } })
        .select('assistantId publicationJson')
        .lean();
      const workflows = [];
      for (const record of records) {
        try {
          const source = await assistant(req, record.assistantId);
          const release = JSON.parse(record.publicationJson!);
          const version = await read().getVersion(
            { tenantId: actor(req).tenantId, userId: release.ownerUserId },
            release.versionId,
          );
          workflows.push({
            sourceAssistantId: source.id,
            ownerUserId: release.ownerUserId,
            name: release.config.name,
            workflowId: release.workflowId,
            versionId: release.versionId,
            digest: version.digest,
            version: version.version,
          });
        } catch {
          continue;
        }
      }
      const available = [
        ...(await read().list(actor(req))),
        ...(await resources.shared(actor(req))),
      ];
      for (const shared of available) {
        if (!shared.permissions?.use || !shared.publishedVersionId) continue;
        const version = await read().getVersion(actor(req), shared.publishedVersionId);
        workflows.push({
          name: shared.name,
          ownerUserId: shared.ownerUserId,
          workflowId: shared.workflowId,
          versionId: version.versionId,
          digest: version.digest,
          version: version.version,
        });
      }
      res.json({ workflows });
    }),
  );
  router.get(
    '/tool-catalog',
    handle(async (req, res) => {
      await manage(req);
      res.json({ tools: await toolCatalog(req) });
    }),
  );
  router.get(
    '/migration',
    handle(async (req, res) => {
      const scope = actor(req);
      const filter = { tenantId: scope.tenantId, userId: scope.userId };
      const plugins = await mongoose.connection
        .collection('plugininstallations')
        .find(filter, { projection: { externalId: 1, version: 1 } })
        .toArray();
      const connections = await mongoose.connection
        .collection('personalmcpconnections')
        .find(filter, { projection: { name: 1 } })
        .toArray();
      res.json({
        plugins: plugins.map((row) => ({
          id: String(row._id),
          name: String(row.externalId),
          version: String(row.version),
          status: 'REPAIR_REQUIRED',
          reason: 'PLUGIN_DEPENDENCY_REPAIR_REQUIRED',
        })),
        connections: connections.map((row) => ({
          id: String(row._id),
          name: String(row.name),
          status: 'REPAIR_REQUIRED',
          reason: 'CLOUD_CONNECTION_MIGRATION_REQUIRED',
        })),
      });
    }),
  );
  router.post(
    '/v2-migration',
    handle(async (req, res) => {
      const identity = await manage(req);
      const value = z
        .object({
          workflowId: z.string().uuid(),
          revision: z.number().int().min(1),
          apply: z.boolean().default(false),
          sourceDigest: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
        })
        .strict()
        .parse(req.body);
      const original = await read().getDraft(identity, value.workflowId);
      if (original.revision !== value.revision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const plan = planWorkflowV2Migration(original.definition);
      const models = createWorkflowModels(mongoose);
      const scope = { tenantId: identity.tenantId, ownerUserId: identity.userId };
      const references = {
        versions: await models.Version.countDocuments({ ...scope, workflowId: value.workflowId }),
        bindings: await models.Binding.countDocuments({
          tenantId: identity.tenantId,
          ownerUserId: identity.userId,
          workflowId: value.workflowId,
        }),
        runs: await models.Run.countDocuments({ ...identity, workflowId: value.workflowId }),
      };
      if (!value.apply) {
        res.json({ plan, references });
        return;
      }
      if (value.sourceDigest !== plan.sourceDigest)
        throw new WorkflowError('WORKFLOW_MIGRATION_DIGEST_CHANGED', 409);
      if (plan.status !== 'SAFE' || !plan.definition)
        throw new WorkflowError('WORKFLOW_MIGRATION_REVIEW_REQUIRED', 409);
      const hex = createHash('sha256')
        .update(
          JSON.stringify({
            ...identity,
            workflowId: value.workflowId,
            revision: value.revision,
            digest: plan.sourceDigest,
          }),
        )
        .digest('hex');
      const targetId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      const audit = mongoose.connection.collection('workflowv2migrations');
      await audit.createIndex(
        { tenantId: 1, userId: 1, sourceWorkflowId: 1, sourceRevision: 1, sourceDigest: 1 },
        { unique: true },
      );
      // Persist the original JSON before creating a new draft. Never modify a release or source draft.
      await audit.updateOne(
        {
          ...identity,
          sourceWorkflowId: value.workflowId,
          sourceRevision: value.revision,
          sourceDigest: plan.sourceDigest,
        },
        {
          $setOnInsert: {
            originalJson: JSON.stringify(original.definition),
            targetWorkflowId: targetId,
            plan: plan.nodes,
            createdAt: new Date(),
          },
        },
        { upsert: true },
      );
      try {
        await models.Draft.create({
          ...scope,
          workflowId: targetId,
          name: `${original.name} · V2`,
          definitionJson: JSON.stringify(plan.definition),
          revision: 1,
          publishedCount: 0,
        });
      } catch (error) {
        if (!(error instanceof mongoose.mongo.MongoServerError) || error.code !== 11000)
          throw error;
      }
      res.json({ plan, references, workflow: await read().getDraft(identity, targetId) });
    }),
  );
  router.get(
    '/domains',
    handle(async (req, res) => {
      await manage(req);
      const scope = z.enum(['TENANT', 'PLATFORM']).parse(req.query.scope ?? 'TENANT');
      const access = domainAuthor(
        req,
        scope === 'PLATFORM'
          ? { ownershipScope: scope }
          : { ownershipScope: scope, tenantId: actor(req).tenantId },
      );
      res.json({ domains: await domains.list(access) });
    }),
  );
  router.get(
    '/domains/:skillId',
    handle(async (req, res) => {
      await manage(req);
      const skillId = String(req.params.skillId);
      const scope = await domainScope(req, skillId);
      if (req.query.scope !== undefined && req.query.scope !== scope.ownershipScope)
        throw new WorkflowError('WORKFLOW_DOMAIN_NOT_FOUND', 404);
      res.json({ domain: await domains.inspect(skillId, domainAuthor(req, scope)) });
    }),
  );
  router.get(
    '/',
    handle(async (req, res) => {
      const identity = await canRead(req);
      const rows = await read().list(identity);
      res.json({
        workflows: await resources.summaries(identity, rows),
      });
    }),
  );
  router.get(
    '/shared',
    handle(async (req, res) => {
      res.json({ workflows: await resources.shared(await canRead(req)) });
    }),
  );
  router.get(
    '/:id/shares',
    handle(async (req, res) => {
      res.json({
        shares: await resources.shares(await manage(req), z.string().uuid().parse(req.params.id)),
      });
    }),
  );
  router.get(
    '/:id/recipients',
    handle(async (req, res) => {
      const q = z
        .string()
        .max(80)
        .parse(req.query.q ?? '');
      res.json({
        users: await resources.recipients(
          await manage(req),
          z.string().uuid().parse(req.params.id),
          q,
        ),
      });
    }),
  );
  router.put(
    '/:id/shares/:userId',
    handle(async (req, res) => {
      const value = z
        .object({ permission: z.enum(['view', 'use', 'edit']).nullable() })
        .strict()
        .parse(req.body);
      await resources.share(
        await manage(req),
        z.string().uuid().parse(req.params.id),
        String(req.params.userId),
        value.permission,
      );
      res.json({ saved: true });
    }),
  );
  router.get(
    '/:id/deletion',
    handle(async (req, res) => {
      const identity = await manage(req);
      const id = z.string().uuid().parse(req.params.id);
      const access = await workflowAccess(mongoose, identity, id);
      if (!access.manage) throw new WorkflowError('WORKFLOW_OWNER_REQUIRED', 403);
      res.json(await resources.references(identity, id));
    }),
  );
  router.delete(
    '/:id',
    handle(async (req, res) => {
      const value = z
        .object({
          expectedRevision: z.number().int().min(1),
          confirmName: z.string().min(1).max(160),
        })
        .strict()
        .parse(req.body);
      res.json(
        await resources.remove(
          await manage(req),
          z.string().uuid().parse(req.params.id),
          value.expectedRevision,
          value.confirmName,
        ),
      );
    }),
  );
  router.post(
    '/:id/copy',
    handle(async (req, res) => {
      const identity = await manage(req);
      const value = z
        .object({
          source: z.enum(['draft', 'published']),
          versionId: z.string().uuid().optional(),
          expectedRevision: z.number().int().min(1),
          name: z.string().min(1).max(160),
          description: z.string().max(1000).optional(),
        })
        .strict()
        .parse(req.body);
      const workflow = await resources.copy(
        identity,
        z.string().uuid().parse(req.params.id),
        value,
        async (graph) => {
          for (const node of graph.nodes) {
            if (node.type === 'tool' && node.config.tool.resourceId && node.config.tool.operation)
              await resolveTool(req, node.config.tool);
            if (node.type === 'mcp' && node.config.serverName && node.config.toolName)
              await contract(req, node);
            if (node.type === 'agent' || node.type === 'llm') {
              await authorizeOntologySources(req, node.config.ontologySourceIds);
              for (const ref of node.config.tools ?? []) await resolveTool(req, ref);
              if (node.type === 'agent' && node.config.knowledgeBaseIds.length)
                await deps.checkKnowledge?.(req, node.config.knowledgeBaseIds);
            }
            if (node.type === 'subworkflow' && node.config.versionId)
              await subworkflowVersion(req, node.config);
            if (node.type === 'python' && !(await deps.canRunCode(req)))
              throw new WorkflowError('WORKFLOW_PYTHON_FORBIDDEN', 403);
            for (const binding of Object.values(node.inputs)) {
              if (binding.kind !== 'literal') continue;
              const stack = [binding.value];
              while (stack.length) {
                const current = stack.pop();
                if (!current || typeof current !== 'object') continue;
                if (!Array.isArray(current))
                  for (const key of ['file_id', 'fileId']) {
                    const fileId = current[key];
                    if (typeof fileId !== 'string') continue;
                    if (
                      !(await mongoose.connection.collection('files').findOne(
                        {
                          tenantId: identity.tenantId,
                          file_id: fileId,
                          user: {
                            $in: [identity.userId, new mongoose.Types.ObjectId(identity.userId)],
                          },
                        },
                        { projection: { _id: 1 } },
                      ))
                    )
                      throw new WorkflowError('WORKFLOW_FILE_FORBIDDEN', 403);
                  }
                stack.push(...Object.values(current));
              }
            }
          }
        },
      );
      res.status(201).json({ workflow });
    }),
  );
  router.get(
    '/tools',
    handle(async (req, res) => {
      await manage(req);
      const servers = await mongoose.models.MCPServer.find({
        tenantId: req.user!.tenantId,
        status: 'ACTIVE',
      })
        .select('serverName')
        .lean<Array<{ serverName: string }>>();
      const tools: Array<{
        serverName: string;
        toolName: string;
        contractFingerprint: string;
        description?: string;
        inputSchema: object;
        outputSchema?: object;
      }> = [];
      for (const server of servers) {
        const config = await deps.registry().getServerConfig(server.serverName, req.user!.id);
        if (!config?.dbId) continue;
        for (const tool of await readMcpRuntimeToolMetadata(config)) {
          try {
            const node: Extract<WorkflowNode, { type: 'mcp' }> = {
              id: 'catalog',
              name: 'catalog',
              type: 'mcp',
              inputs: {},
              config: {
                serverName: server.serverName,
                toolName: tool.name,
                contractFingerprint: 'catalog',
                effect: 'read',
              },
            };
            tools.push({
              serverName: server.serverName,
              toolName: tool.name,
              contractFingerprint: (await contract(req, node)).fingerprint,
              description: tool.description,
              inputSchema: tool.inputSchema,
              ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
            });
          } catch {
            continue;
          }
        }
      }
      res.json({ tools });
    }),
  );
  router.get(
    '/agents/:agentId/chat/:conversationId/waiting',
    handle(async (req, res) => {
      const identity = actor(req);
      const conversationId = z.string().uuid().parse(req.params.conversationId);
      const agent = await assistant(req, String(req.params.agentId));
      const waiting = await createWorkflowModels(mongoose)
        .Run.findOne({
          ...identity,
          assistantId: agent.id,
          conversationId,
          parentRunId: { $exists: false },
          status: 'WAITING_INPUT',
        })
        .sort({ createdAt: -1 })
        .select('runId')
        .lean();
      const run = waiting ? await read().getRun(identity, waiting.runId) : null;
      res.json({ run: run?.status === 'WAITING_INPUT' ? run : null });
    }),
  );
  router.get(
    '/runs',
    handle(async (req, res) => {
      await read().recoverExpired(actor(req));
      res.json({
        runs: await read().listRuns(actor(req), {
          workflowId: typeof req.query.workflowId === 'string' ? req.query.workflowId : undefined,
        }),
      });
    }),
  );
  router.get(
    '/runs/:runId',
    handle(async (req, res) => {
      await read().recoverExpired(actor(req));
      res.json({ run: await read().getRun(actor(req), String(req.params.runId)) });
    }),
  );
  router.get(
    '/runs/:runId/nodes',
    handle(async (req, res) => {
      const identity = actor(req);
      const runId = z.string().uuid().parse(req.params.runId);
      await read().getRun(identity, runId);
      const after = typeof req.query.after === 'string' ? req.query.after : '';
      const rows = await createWorkflowModels(mongoose)
        .Node.find({ ...identity, runId, ...(after ? { nodeId: { $gt: after } } : {}) })
        .sort({ nodeId: 1 })
        .limit(31)
        .lean();
      res.json({
        nodes: rows.slice(0, 30).map((row) => ({
          nodeId: row.nodeId,
          nodeType: row.nodeType,
          status: row.status,
          errorCode: row.errorCode,
          durationMs: row.finishedAt
            ? row.finishedAt.getTime() - row.startedAt.getTime()
            : undefined,
          input: summarizeWorkflowAudit(row.inputJson),
          output: summarizeWorkflowAudit(row.outputJson),
        })),
        ...(rows.length > 30 ? { nextCursor: rows[29].nodeId } : {}),
      });
    }),
  );
  router.get(
    '/runs/:runId/events',
    handle(async (req, res) => {
      const after =
        req.query.after === undefined ? 0 : z.coerce.number().int().min(0).parse(req.query.after);
      const limit =
        req.query.limit === undefined
          ? 50
          : z.coerce.number().int().min(1).max(200).parse(req.query.limit);
      res.json(await read().listEvents(actor(req), String(req.params.runId), { after, limit }));
    }),
  );
  router.post(
    '/runs/:runId/cancel',
    handle(async (req, res) => {
      await read().cancelRun(actor(req), String(req.params.runId));
      res.json({ requested: true });
    }),
  );
  router.get(
    '/agents/:agentId/binding',
    handle(async (req, res) => {
      await assistant(req, String(req.params.agentId));
      res.json({
        binding: publicBinding(await read().getBinding(actor(req), String(req.params.agentId))),
      });
    }),
  );
  router.post(
    '/agents/:agentId/binding',
    handle(async (req, res) => {
      const identity = await manage(req);
      const currentAssistant = await assistant(
        req,
        String(req.params.agentId),
        PermissionBits.EDIT,
      );
      if (isPlatformManagedAgent(currentAssistant))
        throw new WorkflowError('WORKFLOW_PLATFORM_BINDING_FORBIDDEN', 403);
      if (!isPersonalAgentOwner(identity, currentAssistant))
        throw new WorkflowError('WORKFLOW_BINDING_FORBIDDEN', 403);
      const value = bindingSchema.parse(req.body);
      if (currentAssistant.workflowRequired && value.mode === 'legacy')
        throw new WorkflowError('WORKFLOW_REQUIRED', 409);
      const binding = await read().setBinding(identity, {
        assistantId: String(req.params.agentId),
        ...value,
        expectedRevision: value.expectedBindingVersion,
        assistantConfigVersion: currentAssistant.configVersion ?? 0,
        modelBindingDigest: workflowModelBindingDigest(currentAssistant),
      });
      res.json({ binding });
    }),
  );
  router.post(
    '/',
    handle(async (req, res) => {
      const identity = await manage(req);
      res
        .status(201)
        .json({ workflow: await read().saveDraft(identity, saveSchema.parse(req.body)) });
    }),
  );
  router.patch(
    '/:id',
    handle(async (req, res) => {
      const identity = await manage(req);
      const value = saveSchema.parse(req.body);
      if (value.workflowId && value.workflowId !== req.params.id)
        throw new WorkflowError('WORKFLOW_ID_MISMATCH');
      res.json({
        workflow: await read().saveDraft(identity, { ...value, workflowId: String(req.params.id) }),
      });
    }),
  );
  router.get(
    '/:id/versions',
    handle(async (req, res) => {
      res.json({ versions: await read().listVersions(await canRead(req), String(req.params.id)) });
    }),
  );
  router.post(
    '/:id/validate',
    handle(async (req, res) => {
      assertWorkflowAvailable(deps.maintenance);
      const draft = await read().getDraft(await manage(req), String(req.params.id));
      const result = validateWorkflowDefinition(draft.definition);
      if (result.valid) {
        try {
          assertWorkflowPublishable(draft.definition);
          await prepare(req, draft.definition);
        } catch (error) {
          result.valid = false;
          result.issues.push(
            ...(error instanceof WorkflowContractError
              ? error.issues
              : [
                  {
                    path: error instanceof WorkflowError ? (error.path ?? '') : '',
                    message:
                      error instanceof WorkflowError
                        ? error.code
                        : 'WORKFLOW_DEPENDENCY_UNAVAILABLE',
                  },
                ]),
          );
        }
      }
      res.json(result);
    }),
  );
  router.post(
    '/:id/node-test',
    handle(async (req, res) => {
      assertWorkflowAvailable(deps.maintenance);
      const identity = await manage(req);
      const workflowId = z.string().uuid().parse(req.params.id);
      await workflowAccess(mongoose, identity, workflowId, PermissionBits.EDIT);
      const value = z
        .object({
          expectedRevision: z.number().int().min(1),
          nodeId: z.string().min(1),
          inputs: z.record(workflowValueSchema),
        })
        .strict()
        .parse(req.body);
      const draft = await read().getDraft(identity, workflowId);
      if (draft.revision !== value.expectedRevision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const node = draft.definition.nodes.find((node) => node.id === value.nodeId);
      if (!node || !isWorkflowNodeTestable(node.type))
        throw new WorkflowError('WORKFLOW_NODE_TEST_UNAVAILABLE');
      const version = await createWorkflowService(mongoose, {
        preparePublication: (_actor, graph) => prepare(req, graph),
      }).sealDefinition(identity, {
        workflowId,
        name: `单节点测试 · ${node.name}`,
        definition: workflowTestDefinition(node, value.inputs, draft.definition),
        purpose: 'debug',
        sourceRevision: draft.revision,
      });
      await workflowAccess(mongoose, await manage(req), workflowId, PermissionBits.EDIT);
      const controller = new AbortController();
      const close = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.on('close', close);
      try {
        res.json(
          await runEntry(req, {
            workflowId,
            version,
            draftRevision: draft.revision,
            conversationId: randomUUID(),
            messageId: randomUUID(),
            input: value.inputs,
            signal: controller.signal,
            debug: true,
            nodeTest: true,
          }),
        );
      } finally {
        res.off('close', close);
      }
    }),
  );
  router.post(
    '/:id/publish',
    handle(async (req, res) => {
      assertWorkflowAvailable(deps.maintenance);
      const identity = await manage(req);
      const value = z
        .object({ expectedRevision: z.number().int().min(1) })
        .strict()
        .parse(req.body);
      const service = createWorkflowService(mongoose, {
        preparePublication: (_actor, definition) => prepare(req, definition),
      });
      res.json({
        version: await service.publish(identity, { workflowId: String(req.params.id), ...value }),
      });
    }),
  );
  router.get(
    '/:id',
    handle(async (req, res) => {
      res.json({ workflow: await read().getDraft(await manage(req), String(req.params.id)) });
    }),
  );

  async function invokeMCP(
    req: WorkflowRequest,
    node: Extract<WorkflowNode, { type: 'mcp' }>,
    ctx: import('./runtime').WorkflowNodeContext,
    authorize: (node: WorkflowNode) => Promise<void>,
    rejectEmpty = false,
  ) {
    await authorize(node);
    const current = await contract(req, node);
    if (current.fingerprint !== node.config.contractFingerprint)
      throw new WorkflowError('WORKFLOW_MCP_CONTRACT_CHANGED', 409);
    if (!validate(ctx.inputs, current.tool.inputSchema).valid)
      throw new WorkflowError('WORKFLOW_MCP_INPUT_INVALID');
    let mcpContext: Awaited<ReturnType<Dependencies['mcpContext']>>;
    try {
      mcpContext = await deps.mcpContext(req, node.config.serverName);
    } catch (error) {
      if (error instanceof WorkflowError) throw error;
      throw new WorkflowError('WORKFLOW_MCP_CONTEXT_UNAVAILABLE', 409);
    }
    await authorize(node);
    let raw: MCPToolCallResponse | undefined;
    let upstream: MCPToolCallResponse | undefined;
    let connectionRequired = false;
    let dispatched = false;
    try {
      await deps.manager().callTool({
        user: req.user,
        serverName: node.config.serverName,
        serverConfig: current.config,
        toolName: node.config.toolName,
        toolCallId: ctx.idempotencyKey,
        toolArguments: ctx.inputs,
        provider: 'openai',
        options: { signal: ctx.signal },
        flowManager: deps.flow(),
        requestBody: req.body,
        tokenMethods: mcpContext.tokenMethods,
        customUserVars: mcpContext.customUserVars,
        graphTokenResolver: mcpContext.graphTokenResolver,
        oboTokenResolver: mcpContext.oboTokenResolver,
        oboTrustChecker: mcpContext.oboTrustChecker,
        oauthStart: async () => {
          connectionRequired = true;
          throw new WorkflowError('WORKFLOW_MCP_CONNECTION_REQUIRED', 409);
        },
        onResult: (value) => {
          raw = value;
        },
        onUpstreamResult: (value) => {
          upstream = value;
          ctx.markReceipt();
        },
        onDispatch: () => {
          dispatched = true;
          ctx.markDispatched('write');
        },
      });
    } catch {
      if (connectionRequired && !upstream)
        throw new WorkflowError('WORKFLOW_MCP_CONNECTION_REQUIRED', 409);
      if (!dispatched && !upstream)
        throw new WorkflowError('WORKFLOW_MCP_PRECALL_UNAVAILABLE', 409);
      if (!upstream) throw new WorkflowError('WORKFLOW_MCP_EXECUTION_UNKNOWN');
      throw new WorkflowError('WORKFLOW_MCP_RESULT_PROCESSING_FAILED');
    }
    if (!upstream) throw new WorkflowError('WORKFLOW_MCP_EXECUTION_UNKNOWN');
    const source = CallToolResultSchema.parse(upstream);
    const outcome = businessToolOutcome(source);
    if (!raw || raw.isError || source.isError || outcome.status === 'FAILED')
      throw new WorkflowToolResultError(
        'WORKFLOW_MCP_TOOL_FAILED',
        workflowValueSchema.parse(source),
      );
    if (rejectEmpty && outcome.status === 'NO_DATA')
      throw new WorkflowToolResultError('WORKFLOW_MCP_NO_DATA', workflowValueSchema.parse(source));
    if (outcome.status === 'NEEDS_CLARIFICATION')
      throw new WorkflowError('WORKFLOW_MCP_CLARIFICATION_REQUIRED');
    if (
      current.tool.outputSchema &&
      (!source.structuredContent ||
        !validate(source.structuredContent, current.tool.outputSchema).valid)
    )
      throw new WorkflowError('WORKFLOW_MCP_OUTPUT_INVALID');
    await authorize(node);
    return workflowValueSchema.parse(JSON.parse(JSON.stringify(source)));
  }
  async function runEntry(
    req: ServerRequest,
    options: {
      agent?: Agent;
      workflowId?: string;
      version: WorkflowVersion;
      draftRevision: number;
      conversationId: string;
      messageId: string;
      chatTurnId?: string;
      chatReplyTo?: string;
      chatContext?: string;
      input: WorkflowObject;
      resume?: { runId: string; expectedRevision: number; input: WorkflowObject };
      signal: AbortSignal;
      debug: boolean;
      nodeTest?: boolean;
      onUpdate?: (event: object) => void | Promise<void>;
      onFile?: (file: PrivateArtifactFile) => Promise<void>;
    },
  ): Promise<AgentWorkbenchDebugResult> {
    const identity = {
      ...actor(req),
      assistantId: options.agent?.id ?? `workflow_${options.workflowId}`,
      conversationId: options.conversationId,
      messageId: options.messageId,
      chatTurnId: options.chatTurnId,
      chatReplyTo: options.chatReplyTo,
    };
    const files: PrivateArtifactFile[] = [];
    const end = options.version.definition.nodes.find((node) => node.type === 'output');
    const chatflow = options.version.definition.schemaVersion === 2;
    const explicitDelivery =
      !options.nodeTest &&
      (chatflow || (end?.type === 'output' && end.config.format !== undefined));
    const selectedFiles = new Map<string, PrivateArtifactFile>();
    const outputTexts: string[] = [];
    const deliveryFile = async (fileId: string): Promise<PrivateArtifactFile> => {
      const file =
        files.find((file) => file.file_id === fileId) ??
        (await mongoose.connection.collection<PrivateArtifactFile>('files').findOne({
          tenantId: identity.tenantId,
          file_id: fileId,
          user: {
            $in: mongoose.isValidObjectId(identity.userId)
              ? [identity.userId, new mongoose.Types.ObjectId(identity.userId)]
              : [identity.userId],
          },
        }));
      if (
        !file ||
        file.tenantId !== identity.tenantId ||
        String(file.user) !== identity.userId ||
        (file.status && file.status !== 'ready')
      )
        throw new WorkflowError('WORKFLOW_FILE_FORBIDDEN', 403);
      return file;
    };
    const makeDeps = (
      version: WorkflowVersion,
      inheritedSources: string[] = [],
      inheritedWorkflowRefs: NonNullable<WorkflowVersion['sourceWorkflowRefs']> = [],
    ): WorkflowEntryDependencies => {
      const sources = [...new Set([...inheritedSources, ...(version.sourceAssistantIds || [])])];
      const workflowRefs = [...inheritedWorkflowRefs, ...(version.sourceWorkflowRefs || [])];
      const authorize = async (node: WorkflowNode) => {
        options.signal.throwIfAborted();
        if (options.workflowId) {
          await workflowAccess(
            mongoose,
            await manage(req),
            options.workflowId,
            PermissionBits.EDIT,
          );
        } else if (options.agent) {
          await assistant(
            req,
            options.agent.id,
            options.debug ? PermissionBits.EDIT : PermissionBits.VIEW,
          );
        } else throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
        for (const source of sources) await assistant(req, source);
        for (const ref of workflowRefs) {
          const origin = await read().getVersion(actor(req), ref.versionId);
          if (origin.workflowId !== ref.workflowId)
            throw new WorkflowError('WORKFLOW_REUSE_FORBIDDEN', 403);
        }
        if (
          node.type === 'python' &&
          (!personalSkillExecutionEnabled() || !(await deps.canRunCode(req)))
        )
          throw new WorkflowError('WORKFLOW_PYTHON_FORBIDDEN', 403);
        if (node.type === 'tool') await resolveTool(req, node.config.tool);
        if (node.type === 'agent' || node.type === 'llm') {
          await authorizeOntologySources(
            req,
            activeOntologySourceSelection(node.config.ontologySourceIds),
            options.signal,
          );
          for (const ref of node.config.tools ?? []) await resolveTool(req, ref);
          if (node.type === 'agent' && node.config.knowledgeBaseIds.length)
            await deps.checkKnowledge?.(req, node.config.knowledgeBaseIds);
        }
        if (node.type === 'mcp')
          await resolveTool(req, {
            source: 'mcp',
            resourceId: node.config.serverName,
            operation: node.config.toolName,
            contractFingerprint: node.config.contractFingerprint,
          });
      };
      return {
        req,
        db: deps.db,
        input: (node, ctx) => attachments.input(req, node, ctx.inputs),
        attachments: (refs) =>
          attachments.content(
            req,
            refs,
            version.definition.nodes.find((node) => node.type === 'start' || node.type === 'input')
              ?.config.attachments,
            options.signal,
          ),
        output: async (node, ctx) => {
          if (node.config.format !== 'combined')
            return node.config.format === 'structured'
              ? (ctx.inputs.data ?? ctx.inputs)
              : (ctx.inputs.text ?? ctx.inputs);
          const refs = ctx.inputs.files ?? [];
          if (!Array.isArray(refs) || refs.length > 32)
            throw new WorkflowError('WORKFLOW_FILE_OUTPUT_INVALID');
          const canonical: WorkflowObject[] = [];
          for (const ref of refs) {
            if (
              !ref ||
              typeof ref !== 'object' ||
              Array.isArray(ref) ||
              typeof ref.file_id !== 'string'
            )
              throw new WorkflowError('WORKFLOW_FILE_OUTPUT_INVALID');
            const file = await deliveryFile(ref.file_id);
            if (!chatflow && node.id === end?.id && version.versionId === options.version.versionId)
              selectedFiles.set(file.file_id, file);
            canonical.push({
              file_id: file.file_id,
              filename: file.filename,
              type: file.type,
              bytes: file.bytes,
            });
          }
          return { ...ctx.inputs, ...(ctx.inputs.files !== undefined ? { files: canonical } : {}) };
        },
        authorize,
        model: async (node) => {
          if (!node.config.model) throw new WorkflowError('WORKFLOW_NODE_MODEL_REQUIRED');
          const selected = workflowNodeAgent(
            options.agent ?? {
              id: identity.assistantId,
              name: options.version.name,
            },
            node,
          );
          return { agent: selected, principal: await deps.freshModel(req, selected) };
        },
        resolve: (ref) => resolveTool(req, ref),
        invoke: async (ref, ctx) => {
          await refresh(req);
          const ownerNode = version.definition.nodes.find((node) => node.id === ctx.nodeId);
          if (!ownerNode) throw new WorkflowError('WORKFLOW_NODE_NOT_FOUND');
          if (ref.source === 'mcp') {
            const node = mcpNode(ref);
            const output = await invokeMCP(
              req as WorkflowRequest,
              node,
              ctx,
              async () => {
                await authorize(ownerNode);
                await resolveTool(req, ref);
              },
              version.definition.schemaVersion === 2,
            );
            return { output };
          }
          if (!deps.pluginTools) throw new WorkflowError('WORKFLOW_TOOL_UNAVAILABLE', 409);
          return deps.pluginTools.execute(req, ref, ctx, async () => {
            await authorize(ownerNode);
            await resolveTool(req, ref);
          });
        },
        domain: async (node, ctx) =>
          domains.execute(node.config, {
            identity: ctx.identity,
            scope: await domainScope(req, node.config.skillId),
            signal: ctx.signal,
            authorize: () => authorize(node),
          }),
        knowledge: deps.knowledge
          ? (ids, query, signal) => deps.knowledge!(req, ids, query, signal)
          : undefined,
        preflight: (agent, prompt, config) => deps.preflightModel(req, agent, prompt, config),
        usage: (usage, context, config) => deps.recordUsage(req, usage, context, config),
        subworkflow: async (node) => {
          await authorize(node);
          if (options.agent?.sourceType === 'PLATFORM_MANAGED' && !options.debug) {
            const official = await createAgentWorkbenchModel(mongoose)
              .findOne({
                tenantId: identity.tenantId,
                assistantId: options.agent.id,
                'publicationRefs.versionId': options.version.versionId,
              })
              .lean();
            if (!official) throw new WorkflowError('WORKFLOW_SUBWORKFLOW_NOT_PUBLISHED', 403);
            const child = await read().getVersion(
              { tenantId: identity.tenantId, userId: official.ownerUserId },
              node.config.versionId,
            );
            if (
              child.workflowId !== node.config.workflowId ||
              child.digest !== node.config.digest ||
              child.purpose !== 'dependency'
            )
              throw new WorkflowError('WORKFLOW_SUBWORKFLOW_VERSION_CHANGED', 409);
            return { version: child, deps: makeDeps(child, sources, workflowRefs) };
          }
          const child = await subworkflowVersion(req, node.config);
          return { version: child, deps: makeDeps(child, sources, workflowRefs) };
        },
      };
    };
    const result = await executeWorkflowEntry({
      version: options.version,
      identity,
      input: options.input,
      chatContext: options.chatContext,
      onOutput: chatflow
        ? async (node, output) => {
            const body =
              output && typeof output === 'object' && !Array.isArray(output) ? output : undefined;
            const text =
              typeof output === 'string'
                ? output
                : node.config.format === 'combined' && typeof body?.text === 'string'
                  ? body.text
                  : Object.keys(node.inputs).length
                    ? JSON.stringify(output)
                    : '';
            if (text) {
              const delta = outputTexts.length ? `\n\n${text}` : text;
              outputTexts.push(text);
              await options.onUpdate?.({ type: 'text', text: delta });
            }
            if (node.config.format === 'combined' && Array.isArray(body?.files)) {
              for (const ref of body.files) {
                if (
                  !ref ||
                  typeof ref !== 'object' ||
                  Array.isArray(ref) ||
                  typeof ref.file_id !== 'string'
                )
                  continue;
                if (selectedFiles.has(ref.file_id)) continue;
                const file = await deliveryFile(ref.file_id);
                selectedFiles.set(ref.file_id, file);
                await options.onFile?.(file);
              }
            }
          }
        : undefined,
      repository: read().repository,
      signal: options.signal,
      resume: options.resume,
      onText: async (text) => {
        await options.onUpdate?.({ type: 'text', text });
      },
      onEvent: async (event) => {
        await options.onUpdate?.({ type: 'event', event });
      },
      onFile: async (file) => {
        files.push(file);
        if (!explicitDelivery) await options.onFile?.(file);
      },
      deps: makeDeps(options.version),
    });
    if (result.replayed && options.chatTurnId)
      throw new WorkflowError('WORKFLOW_DUPLICATE_TURN', 409);
    if (
      !chatflow &&
      end?.type === 'output' &&
      end.config.format === 'combined' &&
      result.status === 'SUCCEEDED' &&
      selectedFiles.size === 0 &&
      result.output &&
      typeof result.output === 'object' &&
      !Array.isArray(result.output) &&
      Array.isArray(result.output.files)
    ) {
      for (const ref of result.output.files) {
        if (
          !ref ||
          typeof ref !== 'object' ||
          Array.isArray(ref) ||
          typeof ref.file_id !== 'string'
        )
          throw new WorkflowError('WORKFLOW_FILE_OUTPUT_INVALID');
        selectedFiles.set(ref.file_id, await deliveryFile(ref.file_id));
      }
    }
    let deliveredFiles = files;
    if (chatflow) deliveredFiles = [...selectedFiles.values()];
    else if (explicitDelivery)
      deliveredFiles = result.status === 'SUCCEEDED' ? [...selectedFiles.values()] : [];
    if (!chatflow && explicitDelivery && result.status === 'SUCCEEDED')
      for (const file of deliveredFiles) await options.onFile?.(file);
    let text = `运行${result.status === 'UNKNOWN' ? '结果未知' : '未完成'}（${result.errorCode || result.status}）。`;
    if (result.status === 'SUCCEEDED') {
      const end = options.version.definition.nodes.find((node) => node.type === 'output');
      const output = result.output;
      text = typeof output === 'string' ? output : (JSON.stringify(output) ?? '');
      if (
        end?.type === 'output' &&
        end.config.format === 'combined' &&
        output &&
        typeof output === 'object' &&
        !Array.isArray(output) &&
        typeof output.text === 'string'
      )
        text = output.text;
    } else if (result.status === 'WAITING_INPUT')
      text = result.waiting?.question || '请补充所需参数。';
    else if (result.errorCode === 'WORKFLOW_MCP_USER_CONFIGURATION_REQUIRED')
      text = '请先在 MCP 中心完成当前账号的服务配置，再重试工作流。';
    else if (result.errorCode === 'WORKFLOW_MCP_CONNECTION_REQUIRED')
      text = 'MCP 服务需要重新授权，请在 MCP 中心完成连接后重试。';
    else {
      const reasons: Record<string, string> = {
        WORKFLOW_AGENT_REQUIRED_TOOLS_MISSING:
          '取数节点未完成选定工具的调用，已停止后续交付。请检查配置或查看运行记录后重试。',
        WORKFLOW_AGENT_COLLECTION_INVALID:
          '回执收集需要启用原始证据输出并选择工具，不可与模型结构化输出同时使用。',
        WORKFLOW_REPORT_MARKDOWN_INVALID: '图文报告正文缺失或超过大小限制，请检查上游正文绑定。',
        WORKFLOW_REPORT_CHART_INVALID:
          '图表结构未通过校验，未交付报告。请检查图表类型、序列和缺测值。',
        WORKFLOW_TIMED_OUT: '本次工作流已超时，已停止后续交付。已完成的步骤可在运行记录中查看。',
        WORKFLOW_NODE_FAILED: '节点处理失败，未完成本次交付。请查看运行记录后重试。',
        WORKFLOW_ATTACHMENTS_DISABLED:
          '此工作流版本尚未启用附件接收，请启用输入节点的附件设置并重新发布。',
        WORKFLOW_ATTACHMENT_FORBIDDEN:
          '附件不存在、已过期或当前账号无权访问，请重新上传自己的文件。',
        WORKFLOW_ATTACHMENT_NOT_READY: '附件尚未处理完成或解析失败，请检查文件状态后重试。',
        WORKFLOW_ATTACHMENT_TYPE_UNSUPPORTED:
          '此工作流不接收该类型附件，请检查输入节点允许的文件类型。',
        WORKFLOW_ATTACHMENT_SIZE_LIMIT: '附件超过此工作流的总大小限制，请缩小文件后重试。',
        WORKFLOW_ATTACHMENT_COUNT_LIMIT: '附件数量超过此工作流上限，请减少附件数量。',
        WORKFLOW_ATTACHMENT_TEXT_REQUIRED:
          '文档尚未解析为可读文本，请通过文档上传重新上传；扫描件需要可用的 OCR。',
        WORKFLOW_ATTACHMENT_CONTEXT_LIMIT:
          '附件解析文本超过当前聊天上下文限制，请减少文件内容或降低输入节点解析长度。',
        WORKFLOW_MODEL_VISION_UNSUPPORTED:
          '当前 LLM 模型不支持图片识别，请在节点中选择支持视觉的模型。',
        WORKFLOW_MCP_NO_DATA: '未查询到符合条件的数据。可调整查询条件后发起新任务。',
        WORKFLOW_MCP_PRECALL_UNAVAILABLE:
          'MCP 调用准备失败，尚未发出上游工具请求。请检查服务连接与配置。',
      };
      text = reasons[result.errorCode ?? ''] ?? text;
    }
    if (chatflow) {
      if (result.status === 'SUCCEEDED') text = outputTexts.join('\n\n');
      else text = [...outputTexts, text].filter(Boolean).join('\n\n');
    }
    const response: AgentWorkbenchDebugResult = {
      runId: result.runId,
      status: result.status,
      text,
      files: deliveredFiles.map((file) => ({
        file_id: file.file_id,
        user: String(file.user),
        tenantId: file.tenantId,
        filename: file.filename,
        filepath: file.filepath,
        type: file.type,
        bytes: file.bytes,
        conversationId: file.conversationId,
        message: file.messageId,
        object: 'file',
        embedded: false,
        usage: 0,
        source: FileSources.local,
        ...(typeof file.text === 'string' ? { text: file.text, textFormat: 'text' as const } : {}),
        metadata: file.metadata,
      })),
      conversationId: options.conversationId,
      versionId: options.version.versionId,
      draftRevision: options.draftRevision,
      waiting: result.waiting,
      output: result.output,
      errorCode: result.errorCode,
    };
    if (options.debug && options.agent && deps.persistDebug)
      await deps.persistDebug(req, response, options.messageId, options.agent.id);
    return response;
  }
  function publishedConversation(
    definition: WorkflowDefinition,
    fallback: { greeting: string; conversation_starters: string[] },
  ) {
    const start = workflowConversation(definition);
    return {
      greeting: start.greeting ?? (definition.schemaVersion === 1 ? fallback.greeting : ''),
      conversation_starters:
        start.conversationStarters ??
        (definition.schemaVersion === 1 ? fallback.conversation_starters : []),
    };
  }
  async function resolvePublishedAgent(req: WorkflowRequest, agent: Agent): Promise<Agent> {
    if (agent.workflowRequired !== true) return agent;
    assertWorkflowAvailable(deps.maintenance);
    const release = await workbenches.release(actor(req), agent.id);
    if (!release) throw new WorkflowError('WORKBENCH_MIGRATION_OR_PUBLICATION_REQUIRED', 409);
    const version = await read().getVersion(
      { tenantId: actor(req).tenantId, userId: release.ownerUserId },
      release.versionId,
    );
    if (
      version.definition.nodes.some(
        (node) => (node.type === 'llm' || node.type === 'agent') && !node.config.model,
      )
    )
      throw new WorkflowError('WORKBENCH_MIGRATION_REQUIRED', 409);
    return {
      ...agent,
      name: release.config.name,
      description: release.config.description,
      ...publishedConversation(version.definition, release.config),
      ...(release.avatar ? { avatar: release.avatar } : {}),
      tools: [],
    };
  }
  async function attachWorkbench<C extends ChatClient>(input: {
    req: WorkflowRequest;
    agent: Agent;
    signal: AbortSignal;
    createClient: () => C;
    artifactPromises?: Promise<unknown>[];
  }): Promise<C | undefined> {
    const identity = actor(input.req);
    const release = await workbenches.release(identity, input.agent.id);
    if (!release) return;
    const service = read();
    const version = await service.getVersion(
      { tenantId: identity.tenantId, userId: release.ownerUserId },
      release.versionId,
    );
    await assistant(input.req, input.agent.id);
    const client = input.createClient();
    if (client.options && input.req.body.files?.length)
      client.options.attachments = await loadUploads(
        input.req,
        workflowAttachmentIds(input.req.body.files),
      );
    client.buildMessages = async () => ({ prompt: [], promptTokens: 0 });
    client.sendCompletion = async () => {
      if (!client.conversationId || !client.responseMessageId)
        throw new WorkflowError('WORKFLOW_TURN_ID_REQUIRED');
      const stepId = `workflow_${client.responseMessageId}`;
      const emit = async (event: ServerSentEvent) => {
        if (input.req._resumableStreamId)
          await GenerationJobManager.emitChunk(input.req._resumableStreamId, event);
      };
      await emit({
        event: 'on_run_step',
        data: {
          id: stepId,
          runId: client.responseMessageId,
          agentId: input.agent.id,
          type: StepTypes.MESSAGE_CREATION,
          index: 0,
          stepIndex: 0,
          stepDetails: {
            type: StepTypes.MESSAGE_CREATION,
            message_creation: { message_id: client.responseMessageId },
          },
          usage: null,
        },
      });
      const text = String((input.req.body as { text?: string }).text || '');
      const turn = z
        .object({
          messageId: z.string().min(1).max(200).optional(),
          parentMessageId: z.string().max(200).optional(),
          workflowReply: z
            .object({
              runId: z.string().uuid(),
              revision: z.number().int().positive(),
              questionMessageId: z.string().min(1).max(200),
            })
            .strict()
            .optional(),
        })
        .parse(input.req.body);
      const scope = {
        ...identity,
        assistantId: input.agent.id,
        conversationId: client.conversationId,
      };
      const models = createWorkflowModels(mongoose);
      const service = read();
      await service.recoverExpired(identity);
      let currentVersion = version;
      let resume: Parameters<typeof runEntry>[1]['resume'];
      if (turn.workflowReply) {
        const waiting = await service.getRun(identity, turn.workflowReply.runId);
        if (
          waiting.assistantId !== scope.assistantId ||
          waiting.conversationId !== scope.conversationId ||
          waiting.deliveryMessageId !== turn.workflowReply.questionMessageId ||
          waiting.waiting?.revision !== turn.workflowReply.revision ||
          waiting.status !== 'WAITING_INPUT' ||
          waiting.parentRunId
        )
          throw new WorkflowError('WORKFLOW_RESUME_CONFLICT', 409);
        currentVersion = await reusableVersion(input.req, {
          sourceAssistantId: input.agent.id,
          workflowId: waiting.workflowId,
          versionId: waiting.versionId,
        });
        resume = {
          runId: waiting.runId,
          expectedRevision: turn.workflowReply.revision,
          input: parseWorkflowTextAnswer(waiting.waiting, text.trim()),
        };
      }
      const chatContext = resume
        ? undefined
        : await workflowConversationContext({
            parentMessageId: turn.parentMessageId,
            message: (messageId) =>
              mongoose.connection
                .collection<import('./conversation').WorkflowHistoryMessage>('messages')
                .findOne(
                  {
                    tenantId: identity.tenantId,
                    user: identity.userId,
                    conversationId: scope.conversationId,
                    messageId,
                  },
                  {
                    projection: {
                      messageId: 1,
                      parentMessageId: 1,
                      isCreatedByUser: 1,
                      text: 1,
                      content: 1,
                      files: 1,
                      'metadata.workflowRun.runId': 1,
                    },
                  },
                ),
            run: (runId) =>
              models.Run.findOne({ ...scope, runId, parentRunId: { $exists: false } })
                .select('runId messageId deliveryMessageId resumeMessageIds status')
                .lean(),
            attachments: async (ids) =>
              (await loadUploads(input.req, ids))
                .filter(
                  (file) =>
                    !file.expiredAt &&
                    (!file.expiresAt || new Date(file.expiresAt).getTime() > Date.now()) &&
                    (!file.status || file.status === 'ready'),
                )
                .map(({ file_id, filename, type }) => ({ file_id, filename, type })),
            evidence: async (runId) => {
              const events = await models.Event.find({
                ...identity,
                runId,
                status: 'SUCCEEDED',
                $or: [{ activityType: 'tool' }, { nodeType: 'mcp' }, { nodeType: 'tool' }],
              })
                .sort({ sequence: -1 })
                .limit(4)
                .select('nodeId')
                .lean();
              return models.Node.find({
                ...identity,
                runId,
                nodeId: { $in: events.map((event) => event.nodeId) },
              })
                .select('nodeId inputJson')
                .lean();
            },
          });
      let streamed = '';
      const result = await runEntry(input.req, {
        agent: input.agent,
        version: currentVersion,
        draftRevision: release.revision,
        conversationId: client.conversationId,
        messageId: client.responseMessageId,
        chatTurnId: turn.messageId ?? client.responseMessageId,
        chatReplyTo: turn.workflowReply?.questionMessageId,
        chatContext,
        input: {
          text,
          ...(Array.isArray(input.req.body.files) && input.req.body.files.length
            ? {
                files: input.req.body.files.map((file: { file_id: string }) => ({
                  file_id: file.file_id,
                })),
              }
            : {}),
        },
        resume,
        signal: input.signal,
        debug: false,
        onUpdate: async (update) => {
          const event = update as {
            type: string;
            text?: string;
            event?: import('@lorehelm/data-provider').WorkflowEvent;
          };
          if (event.type === 'text' && event.text) {
            streamed += event.text;
            client.contentParts.splice(0, client.contentParts.length, {
              type: 'text',
              text: streamed,
            });
            await emit({
              event: 'on_message_delta',
              data: { id: stepId, delta: { content: [{ type: 'text', text: event.text }] } },
            });
          }
          if (event.type === 'event' && event.event) {
            if (event.event.type === 'run' && !event.event.parentRunId) {
              client.workflowRun = {
                runId: event.event.runId,
                workflowId: currentVersion.workflowId,
                versionId: currentVersion.versionId,
                bindingVersion: release.revision,
                status: event.event.status,
                errorCode: event.event.errorCode,
              };
            }
            await emit({ event: 'workflow_run', data: event.event });
          }
        },
        onFile: async (file) => {
          input.artifactPromises?.push(Promise.resolve(file));
          // Persisted attachments still join BaseClient's final message if stream delivery fails.
          try {
            await emit({ event: 'attachment', data: file });
          } catch {
            /* Delivery is unconfirmed. */
          }
        },
      });
      client.contentParts.splice(0, client.contentParts.length, {
        type: 'text',
        text: result.text,
      });
      const workflowRun = {
        runId: result.runId,
        workflowId: currentVersion.workflowId,
        versionId: currentVersion.versionId,
        bindingVersion: release.revision,
        status: result.status,
        errorCode: result.errorCode,
        waiting: result.waiting,
      };
      client.workflowRun = workflowRun;
      const opening = publishedConversation(currentVersion.definition, release.config);
      const first =
        !resume &&
        opening.greeting &&
        (await models.Run.findOne({
          ...scope,
          parentRunId: { $exists: false },
        })
          .sort({ createdAt: 1, _id: 1 })
          .select('runId')
          .lean());
      return {
        completion: client.contentParts,
        metadata: {
          workflowRun,
          ...(first && first.runId === result.runId ? { workflowWelcome: opening.greeting } : {}),
        },
      };
    };
    return client;
  }
  async function attach<C extends ChatClient>(
    input: WorkflowAttachInput<C>,
  ): Promise<C | undefined> {
    if (isEphemeralAgentId(input.agent.id) || input.agent.workflowRequired !== true) return;
    assertWorkflowAvailable(deps.maintenance);
    const client = await attachWorkbench(input);
    if (client) return client;
    throw new WorkflowError('WORKBENCH_MIGRATION_OR_PUBLICATION_REQUIRED', 409);
  }
  async function decorateAgents(req: WorkflowRequest, agents: Agent[]): Promise<Agent[]> {
    const identity = actor(req);
    const tenantAdministrator =
      (await tenantAdministratorScope(mongoose, identity.userId, identity.role)) ===
      identity.tenantId;
    const records = await createAgentWorkbenchModel(mongoose)
      .find({ tenantId: identity.tenantId, assistantId: { $in: agents.map((agent) => agent.id) } })
      .lean();
    const byId = new Map(records.map((record) => [record.assistantId, record]));
    return Promise.all(
      agents.map(async (agent) => {
        if (agent.workflowRequired !== true) return agent;
        const record = byId.get(agent.id);
        if (!record) return agent;
        const release: import('./workbench').WorkbenchRelease | undefined = record.publicationJson
          ? JSON.parse(record.publicationJson)
          : undefined;
        const canSeeDraft =
          !isPlatformManagedAgent(agent) &&
          (tenantAdministrator ||
            (String(agent.author) === identity.userId &&
              (await deps.canAccessAssistant(req, agent, PermissionBits.EDIT))));
        const raw = z
          .object({
            workflow: agentWorkflowReferenceSchema.optional(),
            applicationVersion: z.literal(1).optional(),
            name: z.string(),
            description: z.string().default(''),
            greeting: z.string().default(''),
            conversation_starters: z.array(z.string()).default([]),
            mode: z.string().optional(),
            avatar: agentWorkbenchConfigSchema.shape.avatar.optional(),
          })
          .passthrough()
          .parse(JSON.parse(record.configJson));
        const config = canSeeDraft ? raw : release?.config;
        let status: 'MIGRATION_REQUIRED' | 'PUBLISHED' | 'DRAFT' = release ? 'PUBLISHED' : 'DRAFT';
        if (record.migrationReason || raw.mode === 'autonomous') status = 'MIGRATION_REQUIRED';
        const preset = config && 'avatar' in config ? config.avatar : undefined;
        const version = release
          ? await read().getVersion(
              { tenantId: identity.tenantId, userId: release.ownerUserId },
              release.versionId,
            )
          : undefined;
        const opening =
          version && release
            ? publishedConversation(version.definition, release.config)
            : undefined;
        return {
          ...agent,
          ...(preset?.kind === 'preset' && preset.key
            ? {
                avatar: {
                  filepath: agentAvatarPresetPath(preset.key),
                  source: FileSources.local,
                },
              }
            : {}),
          ...(preset?.kind === 'upload'
            ? { avatar: { filepath: preset.filepath, source: preset.source } }
            : {}),
          ...(!canSeeDraft && release?.avatar ? { avatar: release.avatar } : {}),
          ...(config
            ? {
                name: config.name,
                description: config.description,
                greeting: opening?.greeting ?? config.greeting,
                conversation_starters:
                  opening?.conversation_starters ?? config.conversation_starters,
              }
            : {}),
          workbench: {
            ...(canSeeDraft ? { workflowId: raw.workflow?.workflowId } : {}),
            applicationVersion: raw.applicationVersion,
            mode: 'workflow' as const,
            draftRevision: canSeeDraft ? record.revision : undefined,
            publishedRevision: release?.revision,
            status,
          },
        };
      }),
    );
  }
  async function provision(req: WorkflowRequest, id: string) {
    const current = await editable(req, id);
    if (current.workflowRequired !== true)
      throw new WorkflowError('WORKBENCH_WORKFLOW_MODE_REQUIRED', 409);
    await workbenches.get(actor(req), current);
    return { status: 'DRAFT' as const, errorCode: 'WORKBENCH_PUBLISH_REQUIRED' };
  }
  async function syncInstructions(_req: WorkflowRequest, _id: string) {
    return false;
  }
  return { router, attach, provision, syncInstructions, resolvePublishedAgent, decorateAgents };
}
