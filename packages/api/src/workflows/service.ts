import { randomUUID } from 'crypto';
import { PermissionBits } from '@lorehelm/data-provider';
import { workflowAccess, workflowVersionAccess } from './access';
import { createWorkflowModels } from '@lorehelm/data-schemas';
import type {
  WorkflowDraftRecord,
  WorkflowVersionRecord,
  WorkflowRunRecord,
  WorkflowNodeRecord,
} from '@lorehelm/data-schemas';
import type {
  WorkflowDetail,
  WorkflowIdentity,
  WorkflowSaveInput,
  WorkflowPublishInput,
  WorkflowSummary,
  WorkflowVersion,
  WorkflowEventPage,
  WorkflowRun,
  WorkflowBinding,
  WorkflowDefinition,
  WorkflowNode,
} from '@lorehelm/data-provider';
import {
  assertWorkflowPublishable,
  parseWorkflowDraft,
  parseWorkflowDefinition,
  workflowDigest,
  WorkflowError,
} from './validation';
import {
  createWorkflowRunRepository,
  ensureWorkflowIndexes,
  publicWorkflowRun,
  workflowScope,
} from './repository';
import type { WorkflowRunRepository } from './repository';

type WorkflowSealedDefinition = {
  workflowId?: string;
  sourceWorkflowRefs?: WorkflowVersion['sourceWorkflowRefs'];
  sourceAssistantIds?: string[];
  name: string;
  definition: WorkflowDefinition;
  purpose: 'dependency' | 'debug';
  sourceRevision: number;
};
type WorkflowSealedSnapshot = {
  workflowId: string;
  expectedRevision: number;
  purpose: 'dependency' | 'debug';
};
type WorkflowBindingInput = {
  assistantId: string;
  mode: 'workflow' | 'legacy';
  workflowId?: string;
  versionId?: string;
  expectedRevision: number;
  assistantConfigVersion?: number;
  modelBindingDigest?: string;
};
export interface WorkflowService {
  repository: WorkflowRunRepository;
  sealDefinition(
    actor: WorkflowIdentity,
    input: WorkflowSealedDefinition,
  ): Promise<WorkflowVersion>;
  sealSnapshot(actor: WorkflowIdentity, input: WorkflowSealedSnapshot): Promise<WorkflowVersion>;
  saveDraft(actor: WorkflowIdentity, input: WorkflowSaveInput): Promise<WorkflowDetail>;
  publish(actor: WorkflowIdentity, input: WorkflowPublishInput): Promise<WorkflowVersion>;
  getDraft(actor: WorkflowIdentity, workflowId: string): Promise<WorkflowDetail>;
  getVersion(actor: WorkflowIdentity, versionId: string): Promise<WorkflowVersion>;
  listVersions(actor: WorkflowIdentity, workflowId: string): Promise<WorkflowVersion[]>;
  list(actor: WorkflowIdentity): Promise<WorkflowSummary[]>;
  getBinding(
    actor: WorkflowIdentity,
    assistantId: string,
  ): Promise<(WorkflowBinding & { ownerUserId: string }) | null>;
  setBinding(actor: WorkflowIdentity, input: WorkflowBindingInput): Promise<WorkflowBinding>;
  getRun(actor: WorkflowIdentity, runId: string): Promise<WorkflowRun>;
  listRuns(
    actor: WorkflowIdentity,
    input?: { workflowId?: string; assistantId?: string; limit?: number },
  ): Promise<WorkflowRun[]>;
  listEvents(
    actor: WorkflowIdentity,
    runId: string,
    input?: { after?: number; limit?: number },
  ): Promise<WorkflowEventPage>;
  cancelRun(actor: WorkflowIdentity, runId: string): Promise<void>;
  recoverExpired(actor: WorkflowIdentity, now?: Date): Promise<number>;
}

const ownerScope = (actor: WorkflowIdentity) => {
  workflowScope(actor);
  return { tenantId: actor.tenantId, ownerUserId: actor.userId };
};
const publicDraft = (draft: WorkflowDraftRecord): WorkflowDetail => ({
  workflowId: draft.workflowId,
  name: draft.name,
  description: draft.description,
  revision: draft.revision,
  publishedVersionId: draft.publishedVersionId,
  definition: parseWorkflowDraft(JSON.parse(draft.definitionJson)),
  createdAt: draft.createdAt.toISOString(),
  updatedAt: draft.updatedAt.toISOString(),
});
const publicVersion = (version: WorkflowVersionRecord): WorkflowVersion => ({
  sourceWorkflowRefs: version.sourceWorkflowRefs,
  description: version.description,
  ...(version.sourceAssistantIds?.length ? { sourceAssistantIds: version.sourceAssistantIds } : {}),
  purpose: version.purpose || 'release',
  sourceRevision: version.sourceRevision,
  workflowId: version.workflowId,
  versionId: version.versionId,
  version: version.version,
  name: version.name,
  definition: parseWorkflowDefinition(JSON.parse(version.definitionJson)),
  digest: version.digest,
  publishedAt: version.publishedAt.toISOString(),
});
export function createWorkflowService(
  mongoose: typeof import('mongoose'),
  options: {
    preparePublication?: (
      actor: WorkflowIdentity,
      definition: WorkflowDefinition,
    ) => Promise<WorkflowDefinition>;
  } = {},
): WorkflowService {
  const models = createWorkflowModels(mongoose);
  const repository = createWorkflowRunRepository(models);
  return {
    repository,
    async sealDefinition(
      actor: WorkflowIdentity,
      input: WorkflowSealedDefinition,
    ): Promise<WorkflowVersion> {
      await ensureWorkflowIndexes(models);
      if (!options.preparePublication)
        throw new WorkflowError('WORKFLOW_PUBLICATION_ADAPTER_REQUIRED');
      const definition = parseWorkflowDefinition(
        await options.preparePublication(
          actor,
          (assertWorkflowPublishable(input.definition), parseWorkflowDefinition(input.definition)),
        ),
      );
      let versionNumber = 1;
      if (input.workflowId) {
        const access = await workflowAccess(mongoose, actor, input.workflowId, PermissionBits.EDIT);
        if (input.purpose !== 'debug' || access.draft.revision !== input.sourceRevision)
          throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
        const reserved = await models.Draft.findOneAndUpdate(
          {
            _id: access.draft._id,
            revision: input.sourceRevision,
            deletionStartedAt: { $exists: false },
          },
          { $inc: { publishedCount: 1 } },
          { new: true },
        ).lean();
        if (!reserved) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
        versionNumber = reserved.publishedCount;
      }
      return publicVersion(
        await models.Version.create({
          ...ownerScope(actor),
          workflowId: input.workflowId ?? randomUUID(),
          versionId: randomUUID(),
          version: versionNumber,
          name: input.name,
          definitionJson: JSON.stringify(definition),
          digest: workflowDigest(definition),
          publishedAt: new Date(),
          purpose: input.purpose,
          sourceRevision: input.sourceRevision,
          sourceAssistantIds: input.sourceAssistantIds,
          sourceWorkflowRefs: input.sourceWorkflowRefs,
        }),
      );
    },
    async sealSnapshot(
      actor: WorkflowIdentity,
      input: WorkflowSealedSnapshot,
    ): Promise<WorkflowVersion> {
      await ensureWorkflowIndexes(models);
      const access = await workflowAccess(mongoose, actor, input.workflowId, PermissionBits.EDIT);
      const scope = { tenantId: actor.tenantId, ownerUserId: access.draft.ownerUserId };
      const draft = await models.Draft.findOne({
        ...scope,
        workflowId: input.workflowId,
        revision: input.expectedRevision,
        deletionStartedAt: { $exists: false },
      }).lean();
      if (!draft) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      let definition = parseWorkflowDefinition(JSON.parse(draft.definitionJson));
      if (!options.preparePublication)
        throw new WorkflowError('WORKFLOW_PUBLICATION_ADAPTER_REQUIRED');
      assertWorkflowPublishable(definition);
      definition = parseWorkflowDefinition(await options.preparePublication(actor, definition));
      const reserved = await models.Draft.findOneAndUpdate(
        {
          ...scope,
          workflowId: input.workflowId,
          revision: input.expectedRevision,
          deletionStartedAt: { $exists: false },
        },
        { $inc: { publishedCount: 1 } },
        { new: true },
      ).lean();
      if (!reserved) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const version = await models.Version.create({
        ...scope,
        workflowId: input.workflowId,
        versionId: randomUUID(),
        version: reserved.publishedCount,
        name: draft.name,
        description: draft.description,
        sourceRevision: input.expectedRevision,
        definitionJson: JSON.stringify(definition),
        digest: workflowDigest(definition),
        publishedAt: new Date(),
        purpose: input.purpose,
      });
      return publicVersion(version);
    },
    async saveDraft(actor: WorkflowIdentity, input: WorkflowSaveInput): Promise<WorkflowDetail> {
      await ensureWorkflowIndexes(models);
      const scope = input.workflowId
        ? {
            tenantId: actor.tenantId,
            ownerUserId: (
              await workflowAccess(mongoose, actor, input.workflowId, PermissionBits.EDIT)
            ).draft.ownerUserId,
          }
        : ownerScope(actor);
      const definition = parseWorkflowDraft(input.definition);
      const name = input.name?.trim();
      if (!name || name.length > 160) throw new WorkflowError('WORKFLOW_INVALID_NAME');
      if (!input.workflowId)
        return publicDraft(
          await models.Draft.create({
            ...scope,
            workflowId: randomUUID(),
            name,
            description: input.description?.trim(),
            definitionJson: JSON.stringify(definition),
            revision: 1,
            publishedCount: 0,
          }),
        );
      if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision! < 1)
        throw new WorkflowError('WORKFLOW_REVISION_REQUIRED');
      const previous = await models.Draft.findOne({
        ...scope,
        workflowId: input.workflowId,
      }).lean();
      if (previous) {
        const old = parseWorkflowDraft(JSON.parse(previous.definitionJson));
        if (
          (definition.schemaVersion === 1 &&
            ((old.nodes.some((n) => n.type === 'start') &&
              definition.nodes.filter((n) => n.type === 'start').length !== 1) ||
            (old.nodes.some((n) => n.type === 'output') &&
              !definition.nodes.some((n) => n.type === 'output')))) ||
          (definition.schemaVersion === 2 &&
            definition.nodes.filter((n) => n.type === 'entry').length !== 1)
        )
          throw new WorkflowError('WORKFLOW_REQUIRED_NODE', 400);
      }
      const draft = await models.Draft.findOneAndUpdate(
        {
          ...scope,
          workflowId: input.workflowId,
          revision: input.expectedRevision,
          deletionStartedAt: { $exists: false },
        },
        {
          $set: {
            name,
            ...(input.description !== undefined ? { description: input.description.trim() } : {}),
            definitionJson: JSON.stringify(definition),
          },
          $inc: { revision: 1 },
        },
        { new: true, runValidators: true },
      ).lean();
      if (!draft) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      return publicDraft(draft);
    },
    async publish(actor: WorkflowIdentity, input: WorkflowPublishInput): Promise<WorkflowVersion> {
      await ensureWorkflowIndexes(models);
      const access = await workflowAccess(mongoose, actor, input.workflowId, PermissionBits.EDIT);
      const scope = { tenantId: actor.tenantId, ownerUserId: access.draft.ownerUserId };
      const draft = await models.Draft.findOne({
        ...scope,
        workflowId: input.workflowId,
        revision: input.expectedRevision,
        deletionStartedAt: { $exists: false },
      }).lean();
      if (!draft) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      let definition = parseWorkflowDefinition(JSON.parse(draft.definitionJson));
      if (
        definition.nodes.some(
          (node) =>
            ['mcp', 'python', 'domain', 'agent', 'tool', 'subworkflow'].includes(node.type) ||
            (node.type === 'llm' && Boolean(node.config.tools?.length)),
        ) &&
        !options.preparePublication
      )
        throw new WorkflowError('WORKFLOW_PUBLICATION_ADAPTER_REQUIRED');
      assertWorkflowPublishable(definition);
      if (options.preparePublication)
        definition = parseWorkflowDefinition(await options.preparePublication(actor, definition));
      if (definition.nodes.some((node) => node.type === 'python' && !node.config.imageId))
        throw new WorkflowError('WORKFLOW_PYTHON_IMAGE_REQUIRED');
      const reserved = await models.Draft.findOneAndUpdate(
        {
          ...scope,
          workflowId: input.workflowId,
          revision: input.expectedRevision,
          deletionStartedAt: { $exists: false },
        },
        { $inc: { revision: 1, publishedCount: 1 } },
        { new: true },
      ).lean();
      if (!reserved) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const version = await models.Version.create({
        ...scope,
        workflowId: input.workflowId,
        versionId: randomUUID(),
        version: reserved.publishedCount,
        name: draft.name,
        description: draft.description,
        sourceRevision: input.expectedRevision,
        definitionJson: JSON.stringify(definition),
        digest: workflowDigest(definition),
        publishedAt: new Date(),
      });
      await models.Draft.updateOne(
        { ...scope, workflowId: input.workflowId, publishedCount: reserved.publishedCount },
        { $set: { publishedVersionId: version.versionId, publishedRevision: reserved.revision } },
      );
      return publicVersion(version);
    },
    async getDraft(actor: WorkflowIdentity, workflowId: string): Promise<WorkflowDetail> {
      const { draft, bits, manage } = await workflowAccess(mongoose, actor, workflowId);
      return {
        ...publicDraft(draft),
        ownerUserId: draft.ownerUserId,
        permissions: {
          view: true,
          use: Boolean(bits & PermissionBits.USE),
          edit: Boolean(bits & PermissionBits.EDIT),
          manage,
        },
      };
    },
    async getVersion(actor: WorkflowIdentity, versionId: string): Promise<WorkflowVersion> {
      return publicVersion(await workflowVersionAccess(mongoose, actor, versionId));
    },
    async listVersions(actor: WorkflowIdentity, workflowId: string): Promise<WorkflowVersion[]> {
      await workflowAccess(mongoose, actor, workflowId);
      const versions = await models.Version.find({
        tenantId: actor.tenantId,
        workflowId,
        purpose: { $nin: ['debug', 'dependency'] },
      })
        .sort({ version: -1 })
        .limit(100)
        .lean();
      return versions.map(publicVersion);
    },
    async list(actor: WorkflowIdentity): Promise<WorkflowSummary[]> {
      await models.Draft.updateMany(
        { ...ownerScope(actor), deletionStartedAt: { $lt: new Date(Date.now() - 120000) } },
        { $unset: { deletionStartedAt: 1 } },
      );
      const drafts = await models.Draft.find(ownerScope(actor))
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean();
      const releases = await models.Version.find({
        tenantId: actor.tenantId,
        versionId: {
          $in: drafts.flatMap((d) => (d.publishedVersionId ? [d.publishedVersionId] : [])),
        },
      }).lean();
      return drafts
        .filter((draft) => !draft.deletionStartedAt)
        .map((draft) => {
          const { definition: _definition, ...summary } = publicDraft(draft);
          const release = releases.find((v) => v.versionId === draft.publishedVersionId);
          return {
            ...summary,
            ownerUserId: draft.ownerUserId,
            permissions: { view: true, use: true, edit: true, manage: true },
            publishedVersion: release?.version,
            publishedAt: release?.publishedAt.toISOString(),
            hasUnpublishedChanges: Boolean(
              release &&
                (draft.publishedRevision
                  ? draft.revision !== draft.publishedRevision
                  : draft.definitionJson !== release.definitionJson),
            ),
          };
        });
    },
    async getBinding(
      actor: WorkflowIdentity,
      assistantId: string,
    ): Promise<(WorkflowBinding & { ownerUserId: string }) | null> {
      workflowScope(actor);
      const binding = await models.Binding.findOne({
        tenantId: actor.tenantId,
        assistantId,
      }).lean();
      if (!binding) return null;
      return {
        assistantId,
        mode: binding.mode,
        workflowId: binding.workflowId,
        versionId: binding.versionId,
        bindingVersion: binding.bindingVersion,
        assistantConfigVersion: binding.assistantConfigVersion,
        modelBindingDigest: binding.modelBindingDigest,
        ownerUserId: binding.ownerUserId,
      };
    },
    async setBinding(
      actor: WorkflowIdentity,
      input: WorkflowBindingInput,
    ): Promise<WorkflowBinding> {
      await ensureWorkflowIndexes(models);
      workflowScope(actor);
      if (
        !input.assistantId ||
        !Number.isSafeInteger(input.expectedRevision) ||
        input.expectedRevision < 0 ||
        !['workflow', 'legacy'].includes(input.mode)
      )
        throw new WorkflowError('WORKFLOW_INVALID_BINDING');
      if (
        input.assistantConfigVersion !== undefined &&
        (!Number.isSafeInteger(input.assistantConfigVersion) || input.assistantConfigVersion < 0)
      )
        throw new WorkflowError('WORKFLOW_INVALID_ASSISTANT_VERSION');
      if (
        input.modelBindingDigest !== undefined &&
        !/^[a-f0-9]{64}$/.test(input.modelBindingDigest)
      )
        throw new WorkflowError('WORKFLOW_INVALID_MODEL_DIGEST');
      if (input.mode === 'workflow') {
        const version = await models.Version.findOne({
          ...ownerScope(actor),
          workflowId: input.workflowId,
          versionId: input.versionId,
        }).lean();
        if (!version) throw new WorkflowError('WORKFLOW_VERSION_NOT_FOUND', 404);
      }
      const value = {
        mode: input.mode,
        ownerUserId: actor.userId,
        workflowId: input.mode === 'workflow' ? input.workflowId : undefined,
        versionId: input.mode === 'workflow' ? input.versionId : undefined,
        bindingVersion: input.expectedRevision + 1,
        assistantConfigVersion:
          input.mode === 'workflow' ? input.assistantConfigVersion : undefined,
        modelBindingDigest: input.mode === 'workflow' ? input.modelBindingDigest : undefined,
        updatedAt: new Date(),
      };
      if (input.expectedRevision === 0) {
        try {
          await models.Binding.create({
            tenantId: actor.tenantId,
            assistantId: input.assistantId,
            ...value,
          });
        } catch (error) {
          if (error instanceof Error && 'code' in error && error.code === 11000)
            throw new WorkflowError('WORKFLOW_BINDING_CONFLICT', 409);
          throw error;
        }
      } else {
        const binding = await models.Binding.findOneAndUpdate(
          {
            tenantId: actor.tenantId,
            assistantId: input.assistantId,
            bindingVersion: input.expectedRevision,
          },
          {
            $set: value,
            ...(input.mode === 'legacy'
              ? {
                  $unset: {
                    workflowId: 1,
                    versionId: 1,
                    assistantConfigVersion: 1,
                    modelBindingDigest: 1,
                  },
                }
              : {}),
          },
          { new: true },
        ).lean();
        if (!binding) throw new WorkflowError('WORKFLOW_BINDING_CONFLICT', 409);
      }
      return {
        assistantId: input.assistantId,
        mode: input.mode,
        workflowId: value.workflowId,
        versionId: value.versionId,
        bindingVersion: value.bindingVersion,
        assistantConfigVersion: value.assistantConfigVersion,
        modelBindingDigest: value.modelBindingDigest,
      };
    },
    async getRun(actor: WorkflowIdentity, runId: string): Promise<WorkflowRun> {
      const run = await models.Run.findOne({ ...workflowScope(actor), runId }).lean();
      if (!run) throw new WorkflowError('WORKFLOW_RUN_NOT_FOUND', 404);
      return publicWorkflowRun(run);
    },
    async listRuns(
      actor: WorkflowIdentity,
      input: { workflowId?: string; assistantId?: string; limit?: number } = {},
    ): Promise<WorkflowRun[]> {
      const filter = {
        ...workflowScope(actor),
        ...(input.workflowId ? { workflowId: input.workflowId } : {}),
        ...(input.assistantId ? { assistantId: input.assistantId } : {}),
      };
      const runs = await models.Run.find(filter)
        .sort({ createdAt: -1 })
        .limit(Math.min(100, Math.max(1, input.limit ?? 30)))
        .lean();
      return runs.map(publicWorkflowRun);
    },
    async listEvents(
      actor: WorkflowIdentity,
      runId: string,
      input: { after?: number; limit?: number } = {},
    ): Promise<WorkflowEventPage> {
      const scope = workflowScope(actor);
      if (!(await models.Run.exists({ ...scope, runId })))
        throw new WorkflowError('WORKFLOW_RUN_NOT_FOUND', 404);
      const limit = Math.min(200, Math.max(1, input.limit ?? 50));
      const events = await models.Event.find({
        ...scope,
        runId,
        sequence: { $gt: Math.max(0, input.after ?? 0) },
      })
        .sort({ sequence: 1 })
        .limit(limit + 1)
        .lean();
      const page = events.slice(0, limit).map((event) => ({
        rootRunId: event.rootRunId,
        parentRunId: event.parentRunId,
        childRunId: event.childRunId,
        runId,
        sequence: event.sequence,
        type: event.type,
        status: event.status,
        nodeId: event.nodeId,
        nodeType: event.nodeType,
        occurredAt: event.occurredAt.toISOString(),
        durationMs: event.durationMs,
        errorCode: event.errorCode,
        outputRef: event.outputRef,
        outputBytes: event.outputBytes,
        outputDigest: event.outputDigest,
        idempotencyKey: event.idempotencyKey,
        parentNodeId: event.parentNodeId,
        activityType: event.activityType,
      }));
      return {
        events: page,
        nextCursor: events.length > limit ? page[page.length - 1].sequence : undefined,
      };
    },
    async cancelRun(actor: WorkflowIdentity, runId: string): Promise<void> {
      const scope: ReturnType<typeof workflowScope> = workflowScope(actor);
      const target: WorkflowRunRecord | null = await models.Run.findOne({ ...scope, runId }).lean();
      if (!target) throw new WorkflowError('WORKFLOW_RUN_NOT_ACTIVE', 409);
      const isRoot: boolean =
        !target.parentRunId && (!target.rootRunId || target.rootRunId === runId);
      const cancelPaused = async (run: WorkflowRunRecord): Promise<boolean> => {
        const paused: WorkflowRunRecord | null = await models.Run.findOneAndUpdate(
          { ...scope, runId: run.runId, status: 'WAITING_INPUT' },
          {
            $set: { status: 'CANCELLED', cancelRequested: true, finishedAt: new Date() },
            $unset: { checkpointJson: 1, waitingJson: 1, leaseExpiresAt: 1, activeChat: 1 },
          },
          { new: true },
        ).lean();
        if (!paused) return false;
        const waitingNodes: WorkflowNodeRecord[] = await models.Node.find({
          ...scope,
          runId: run.runId,
          status: 'WAITING_INPUT',
        }).lean();
        for (const node of waitingNodes) {
          const receipt = await models.Node.updateOne(
            { ...scope, runId: run.runId, nodeId: node.nodeId, status: 'WAITING_INPUT' },
            { $set: { status: 'CANCELLED', finishedAt: new Date() } },
          );
          if (receipt.modifiedCount !== 1) continue;
          const previous = await models.Event.findOne({
            ...scope,
            runId: run.runId,
            nodeId: node.nodeId,
          })
            .sort({ sequence: -1 })
            .lean();
          await repository.event(actor, {
            runId: run.runId,
            rootRunId: run.rootRunId ?? run.runId,
            nodeId: node.nodeId,
            nodeType: node.nodeType as WorkflowNode['type'],
            ...(previous?.parentNodeId ? { parentNodeId: previous.parentNodeId } : {}),
            ...(previous?.activityType ? { activityType: previous.activityType } : {}),
            ...(previous?.childRunId ? { childRunId: previous.childRunId } : {}),
            type: 'node',
            status: 'CANCELLED',
            occurredAt: new Date().toISOString(),
          });
        }
        await repository.event(actor, {
          runId: run.runId,
          rootRunId: run.rootRunId ?? run.runId,
          ...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
          ...(run.parentNodeId ? { parentNodeId: run.parentNodeId } : {}),
          type: 'run',
          status: 'CANCELLED',
          occurredAt: new Date().toISOString(),
        });
        if (run.parentRunId)
          await repository.event(actor, {
            runId: run.parentRunId,
            rootRunId: run.rootRunId,
            childRunId: run.runId,
            nodeId: run.parentNodeId,
            nodeType: 'subworkflow',
            activityType: 'subworkflow',
            type: 'node',
            status: 'CANCELLED',
            occurredAt: new Date().toISOString(),
          });
        return true;
      };
      const paused: boolean = await cancelPaused(target);
      if (!paused && !(isRoot && target.status === 'CANCELLED')) {
        const result = await models.Run.updateOne(
          { ...scope, runId, status: 'RUNNING' },
          { $set: { cancelRequested: true } },
        );
        if (!result.matchedCount && !(await cancelPaused(target)))
          throw new WorkflowError('WORKFLOW_RUN_NOT_ACTIVE', 409);
      }
      if (!isRoot) return;
      const descendants: WorkflowRunRecord[] = await models.Run.find({
        ...scope,
        rootRunId: runId,
        parentRunId: { $exists: true },
        status: 'WAITING_INPUT',
      })
        .sort({ depth: -1 })
        .lean();
      for (const descendant of descendants) await cancelPaused(descendant);
    },
    async recoverExpired(actor: WorkflowIdentity, now: Date = new Date()): Promise<number> {
      const scope = workflowScope(actor);
      const runs = await models.Run.find({
        ...scope,
        status: 'RUNNING',
        leaseExpiresAt: { $lt: now },
      })
        .limit(100)
        .lean();
      let count = 0;
      for (const run of runs) {
        const claim = await models.Run.updateOne(
          { ...scope, runId: run.runId, status: 'RUNNING', leaseExpiresAt: { $lt: now } },
          {
            $set: { status: 'UNKNOWN', errorCode: 'WORKFLOW_PROCESS_INTERRUPTED', finishedAt: now },
            $unset: { leaseExpiresAt: 1, activeChat: 1 },
          },
        );
        if (!claim.modifiedCount) continue;
        await models.Node.updateMany(
          { ...scope, runId: run.runId, status: 'RUNNING' },
          {
            $set: { status: 'UNKNOWN', errorCode: 'WORKFLOW_PROCESS_INTERRUPTED', finishedAt: now },
          },
        );
        await repository.event(actor, {
          runId: run.runId,
          type: 'run',
          status: 'UNKNOWN',
          occurredAt: now.toISOString(),
          errorCode: 'WORKFLOW_PROCESS_INTERRUPTED',
        });
        count++;
      }
      return count;
    },
  };
}
