import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { createAgentWorkbenchModel, createWorkflowModels } from '@lorehelm/data-schemas';
import {
  agentWorkbenchConfigSchema,
  workflowModelSchema,
  workflowToolReferenceSchema,
} from '@lorehelm/data-provider';
import type { AgentWorkbenchRecord } from '@lorehelm/data-schemas';
import type {
  Agent,
  AgentWorkbench,
  AgentWorkbenchConfig,
  AgentWorkbenchPublication,
  WorkflowIdentity,
  WorkflowVersion,
  WorkflowDefinition,
} from '@lorehelm/data-provider';
import { assertSafeValue, assertWorkflowModelParameters, WorkflowError } from './validation';
import { createWorkflowService } from './service';
import { resolveWorkbenchAvatar } from '../agents/portrait';

export type WorkbenchRelease = AgentWorkbenchPublication & {
  config: AgentWorkbenchConfig;
  ownerUserId: string;
  avatar?: Agent['avatar'];
};

const legacyConfigSchema = z
  .object({
    name: z.string(),
    description: z.string().default(''),
    greeting: z.string().default(''),
    conversation_starters: z.array(z.string()).default([]),
    mode: z.enum(['autonomous', 'workflow']),
    autonomous: z.object({
      model: workflowModelSchema,
      prompt: z.string(),
      tools: z.array(workflowToolReferenceSchema).default([]),
      knowledgeBaseIds: z.array(z.string()).default([]),
    }),
    workflow: agentWorkbenchConfigSchema.shape.workflow,
  })
  .passthrough();
type LegacyConfig = z.infer<typeof legacyConfigSchema>;
function currentConfig(value: object): AgentWorkbenchConfig {
  const parsed = agentWorkbenchConfigSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const old = legacyConfigSchema.parse(value);
  return agentWorkbenchConfigSchema.parse({
    name: old.name,
    description: old.description,
    greeting: old.greeting,
    conversation_starters: old.conversation_starters,
    workflow: old.mode === 'workflow' ? old.workflow : undefined,
  });
}
function readRelease(value: string): WorkbenchRelease {
  const release = JSON.parse(value) as WorkbenchRelease;
  const config = currentConfig(release.config);
  config.workflow = {
    kind: 'published',
    workflowId: release.workflowId,
    versionId: release.versionId,
  };
  return { ...release, mode: 'workflow', config };
}

const publicRecord = (record: AgentWorkbenchRecord): AgentWorkbench => {
  const release: WorkbenchRelease | undefined = record.publicationJson
    ? readRelease(record.publicationJson)
    : undefined;
  const published = release
    ? {
        publicationId: release.publicationId,
        revision: release.revision,
        mode: release.mode,
        publishedAt: release.publishedAt,
        workflowId: release.workflowId,
        versionId: release.versionId,
      }
    : undefined;
  return {
    assistantId: record.assistantId,
    revision: record.revision,
    config: currentConfig(JSON.parse(record.configJson)),
    published,
    updatedAt: record.updatedAt.toISOString(),
    ...(record.migratedFrom || record.migrationReason
      ? {
          migration: {
            status: record.migrationReason ? ('REQUIRED' as const) : ('READY' as const),
            reason: record.migrationReason,
            from: record.migratedFrom,
          },
        }
      : {}),
  };
};

function legacyWorkflow(config: LegacyConfig): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: '开始',
        type: 'start',
        inputs: {},
        config: { fields: [{ name: 'text', label: '用户问题', type: 'string', required: true }] },
        position: { x: 60, y: 160 },
      },
      {
        id: 'agent',
        name: '智能体',
        type: 'agent',
        inputs: { text: { kind: 'node', nodeId: 'start', path: 'text' } },
        config: {
          prompt: config.autonomous.prompt || '请根据用户的问题和授权工具完成任务。',
          promptRole: 'task',
          model: config.autonomous.model,
          tools: config.autonomous.tools,
          knowledgeBaseIds: config.autonomous.knowledgeBaseIds,
          maxIterations: 6,
          maxToolCalls: 12,
          timeoutMs: 120000,
        },
        position: { x: 390, y: 160 },
      },
      {
        id: 'output',
        name: '输出',
        type: 'output',
        inputs: { text: { kind: 'node', nodeId: 'agent', path: 'text' } },
        config: {},
        position: { x: 720, y: 160 },
      },
    ],
    edges: [
      { source: 'start', target: 'agent' },
      { source: 'agent', target: 'output' },
    ],
  };
}

export function createWorkbenchService(mongoose: typeof import('mongoose')) {
  const model = createAgentWorkbenchModel(mongoose);
  const workflowModels = createWorkflowModels(mongoose);
  const workflows = createWorkflowService(mongoose);
  const scope = (identity: WorkflowIdentity, assistantId: string) => {
    if (!identity.userId || !identity.tenantId || !assistantId)
      throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
    return { tenantId: identity.tenantId, assistantId };
  };
  const migrate = async (
    identity: WorkflowIdentity,
    agent: Agent,
    record: AgentWorkbenchRecord,
  ): Promise<AgentWorkbench> => {
    const raw = JSON.parse(record.configJson);
    if (agentWorkbenchConfigSchema.safeParse(raw).success) return publicRecord(record);
    const legacy = legacyConfigSchema.safeParse(raw);
    const config = currentConfig(raw);
    let reason: string | undefined;
    if (legacy.success && legacy.data.mode === 'autonomous') {
      if (record.ownerUserId !== identity.userId) reason = 'WORKBENCH_MIGRATION_OWNER_REQUIRED';
      else if (legacy.data.autonomous.tools.some((ref) => ref.source === 'skill'))
        reason = 'WORKBENCH_LEGACY_RESOURCES_REQUIRE_MAPPING';
      else {
        try {
          assertWorkflowModelParameters(legacy.data.autonomous.model.model_parameters);
        } catch {
          reason = 'WORKBENCH_LEGACY_MODEL_REQUIRES_MAPPING';
        }
      }
      if (!reason) {
        const hash = createHash('sha256')
          .update(`${identity.tenantId}:${agent.id}:${record.revision}`)
          .digest('hex');
        const workflowId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
        const filter = { tenantId: identity.tenantId, ownerUserId: identity.userId, workflowId };
        await workflowModels.Draft.updateOne(
          filter,
          {
            $setOnInsert: {
              ...filter,
              name: `${config.name} · 兼容工作流`,
              revision: 1,
              publishedCount: 0,
              definitionJson: JSON.stringify(legacyWorkflow(legacy.data)),
            },
          },
          { upsert: true },
        );
        config.workflow = { kind: 'draft', workflowId, revision: 1 };
        config.promptBindings.goalNodeIds = ['agent'];
        config.promptBindings.constraintNodeIds = ['agent'];
      }
    }
    const changed = await model
      .findOneAndUpdate(
        { ...scope(identity, agent.id), revision: record.revision, configJson: record.configJson },
        {
          $set: {
            configJson: JSON.stringify(config),
            legacyConfigJson: record.legacyConfigJson || record.configJson,
            ...(record.publicationJson
              ? { legacyPublicationJson: record.legacyPublicationJson || record.publicationJson }
              : {}),
            migratedFrom:
              legacy.success && legacy.data.mode === 'autonomous' ? 'autonomous' : 'legacy',
            ...(reason ? { migrationReason: reason } : {}),
          },
          $inc: { revision: 1 },
        },
        { new: true, runValidators: true },
      )
      .lean();
    if (changed) return publicRecord(changed);
    const latest = await model.findOne(scope(identity, agent.id)).lean();
    if (!latest) throw new WorkflowError('WORKBENCH_CONFLICT', 409);
    return publicRecord(latest);
  };
  return {
    async get(identity: WorkflowIdentity, agent: Agent): Promise<AgentWorkbench> {
      const filter = scope(identity, agent.id);
      const existing = await model.findOne(filter).lean();
      if (existing) return migrate(identity, agent, existing);
      await model.collection.createIndex({ tenantId: 1, assistantId: 1 }, { unique: true });
      const binding = await workflows.getBinding(identity, agent.id);
      const ownerUserId = String(agent.author);
      let entry: AgentWorkbenchConfig['workflow'];
      if (binding?.mode === 'workflow' && binding.workflowId && binding.versionId) {
        entry = { kind: 'published', workflowId: binding.workflowId, versionId: binding.versionId };
        if (binding.ownerUserId === identity.userId) {
          const draft = await workflows
            .getDraft(identity, binding.workflowId)
            .catch(() => undefined);
          if (draft)
            entry = { kind: 'draft', workflowId: draft.workflowId, revision: draft.revision };
        }
      }
      const config = agentWorkbenchConfigSchema.parse({
        name: agent.name || '新的智能体',
        description: agent.description || '',
        greeting: agent.greeting ?? undefined,
        conversation_starters: agent.conversation_starters || [],
        workflow: entry,
      });
      try {
        const created = await model.create({
          ...filter,
          ownerUserId,
          revision: 1,
          configJson: JSON.stringify(config),
        });
        const hasLegacyAssets = Boolean(
          agent.tools?.length ||
            agent.skillBindings?.length ||
            agent.edges?.length ||
            agent.subagents?.enabled ||
            (agent.tool_resources && Object.keys(agent.tool_resources).length),
        );
        if (!entry && agent.provider && agent.model && !hasLegacyAssets) {
          const old = {
            ...config,
            mode: 'autonomous',
            autonomous: {
              model: {
                provider: agent.provider,
                model: agent.model,
                model_parameters: agent.model_parameters || {},
              },
              prompt: agent.instructions || '',
              tools: [],
              knowledgeBaseIds: [],
              ontologySourceIds: agent.ontologySourceIds ?? [],
            },
          };
          await model.updateOne(
            { _id: created._id },
            { $set: { configJson: JSON.stringify(old) } },
          );
          return migrate(identity, agent, {
            ...created.toObject(),
            configJson: JSON.stringify(old),
          });
        }
        if (!entry && hasLegacyAssets) {
          await model.updateOne(
            { _id: created._id },
            {
              $set: {
                migrationReason: 'WORKBENCH_LEGACY_RESOURCES_REQUIRE_MAPPING',
                migratedFrom: 'legacy',
                legacyConfigJson: JSON.stringify({
                  instructions: agent.instructions,
                  tools: agent.tools,
                  skillBindings: agent.skillBindings,
                  tool_resources: agent.tool_resources,
                  edges: agent.edges,
                  subagents: agent.subagents,
                }),
              },
            },
          );
          return publicRecord({
            ...created.toObject(),
            migrationReason: 'WORKBENCH_LEGACY_RESOURCES_REQUIRE_MAPPING',
            migratedFrom: 'legacy',
          });
        }
        return publicRecord(created);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 11000)) throw error;
        const current = await model.findOne(filter).lean();
        if (!current) throw error;
        return publicRecord(current);
      }
    },
    async save(
      identity: WorkflowIdentity,
      assistantId: string,
      expectedRevision: number,
      value: AgentWorkbenchConfig,
    ): Promise<AgentWorkbench> {
      const config = agentWorkbenchConfigSchema.parse(value);
      assertSafeValue(config);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)
        throw new WorkflowError('WORKBENCH_REVISION_REQUIRED');
      const previous = await model
        .findOne({ ...scope(identity, assistantId), revision: expectedRevision })
        .select('configJson')
        .lean();
      const boundAvatar = previous && currentConfig(JSON.parse(previous.configJson)).avatar;
      const retained = JSON.stringify(boundAvatar) === JSON.stringify(config.avatar);
      await resolveWorkbenchAvatar(mongoose, identity, config.avatar, undefined, retained);
      if (config.applicationVersion !== 1) {
        if (previous && currentConfig(JSON.parse(previous.configJson)).applicationVersion === 1)
          throw new WorkflowError('WORKFLOW_APPLICATION_CONFIG_REQUIRED', 409);
      }
      const record = await model
        .findOneAndUpdate(
          { ...scope(identity, assistantId), revision: expectedRevision },
          {
            $set: { configJson: JSON.stringify(config) },
            ...(config.workflow ? { $unset: { migrationReason: 1 } } : {}),
            $inc: { revision: 1 },
          },
          { new: true, runValidators: true },
        )
        .lean();
      if (!record) throw new WorkflowError('WORKBENCH_CONFLICT', 409);
      return publicRecord(record);
    },
    async current(
      identity: WorkflowIdentity,
      assistantId: string,
      expectedRevision: number,
    ): Promise<AgentWorkbench> {
      const record = await model
        .findOne({ ...scope(identity, assistantId), revision: expectedRevision })
        .lean();
      if (!record) throw new WorkflowError('WORKBENCH_CONFLICT', 409);
      return publicRecord(record);
    },
    async release(
      identity: WorkflowIdentity,
      assistantId: string,
    ): Promise<WorkbenchRelease | undefined> {
      const record = await model.findOne(scope(identity, assistantId)).lean();
      return record?.publicationJson ? readRelease(record.publicationJson) : undefined;
    },
    async commit(
      identity: WorkflowIdentity,
      assistantId: string,
      expectedRevision: number,
      config: AgentWorkbenchConfig,
      version: WorkflowVersion,
      avatar?: Agent['avatar'],
    ): Promise<AgentWorkbench> {
      const publishedAvatar = await resolveWorkbenchAvatar(
        mongoose,
        identity,
        config.avatar,
        avatar,
        true,
      );
      const publication: WorkbenchRelease = {
        publicationId: randomUUID(),
        revision: expectedRevision,
        mode: config.mode,
        publishedAt: new Date().toISOString(),
        workflowId: version.workflowId,
        versionId: version.versionId,
        config,
        ownerUserId: identity.userId,
        avatar: publishedAvatar,
      };
      const record = await model
        .findOneAndUpdate(
          {
            ...scope(identity, assistantId),
            revision: expectedRevision,
            configJson: JSON.stringify(config),
          },
          {
            $set: { publicationJson: JSON.stringify(publication) },
            $addToSet: {
              publicationRefs: {
                workflowId: version.workflowId,
                versionId: version.versionId,
                ownerUserId: identity.userId,
              },
            },
          },
          { new: true, runValidators: true },
        )
        .lean();
      if (!record) throw new WorkflowError('WORKBENCH_CONFLICT', 409);
      return publicRecord(record);
    },
  };
}
