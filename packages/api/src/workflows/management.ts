import { randomUUID } from 'node:crypto';
import {
  createWorkflowModels,
  createAgentWorkbenchModel,
  getRoleLabelExcludedIds,
} from '@lorehelm/data-schemas';
import {
  PermissionBits,
  PrincipalType,
  PrincipalModel,
  ResourceType,
} from '@lorehelm/data-provider';
import type {
  WorkflowIdentity,
  WorkflowCopyInput,
  WorkflowDefinition,
  WorkflowDeletion,
  WorkflowDetail,
  WorkflowShare,
  WorkflowSummary,
} from '@lorehelm/data-provider';
import { workflowAccess, workflowShareBits } from './access';
import { tenantAdministratorScope } from '~/authorization/administrator';
import { createWorkflowService } from './service';
import { parseWorkflowDraft, WorkflowError } from './validation';

export interface WorkflowManagement {
  references(actor: WorkflowIdentity, workflowId: string): Promise<WorkflowDeletion>;
  summary(
    actor: WorkflowIdentity,
    row: WorkflowSummary,
    counts?: Map<string, number>,
  ): Promise<WorkflowSummary>;
  summaries(actor: WorkflowIdentity, rows: WorkflowSummary[]): Promise<WorkflowSummary[]>;
  shared(actor: WorkflowIdentity): Promise<WorkflowSummary[]>;
  recipients(
    actor: WorkflowIdentity,
    id: string,
    query: string,
  ): Promise<Array<Pick<WorkflowShare, 'userId' | 'name'>>>;
  shares(actor: WorkflowIdentity, id: string): Promise<WorkflowShare[]>;
  share(
    actor: WorkflowIdentity,
    id: string,
    userId: string,
    permission: WorkflowShare['permission'] | null,
  ): Promise<void>;
  copy(
    actor: WorkflowIdentity,
    id: string,
    input: WorkflowCopyInput,
    check: (graph: WorkflowDefinition) => Promise<void>,
  ): Promise<WorkflowDetail>;
  remove(
    actor: WorkflowIdentity,
    id: string,
    expectedRevision: number,
    confirmName: string,
  ): Promise<{ deleted: boolean; retainedVersions: number; retainedRuns: number }>;
}

export function copyWorkflowDefinition(original: WorkflowDefinition): WorkflowDefinition {
  const graph = structuredClone(original);
  const ids = new Map(
    graph.nodes.map((node) => [node.id, `node_${randomUUID().replaceAll('-', '')}`]),
  );
  for (const node of graph.nodes) {
    node.id = ids.get(node.id)!;
    for (const binding of Object.values(node.inputs)) {
      if (binding.kind === 'node') binding.nodeId = ids.get(binding.nodeId) ?? binding.nodeId;
      if (binding.kind === 'branch')
        for (const source of binding.sources)
          source.nodeId = ids.get(source.nodeId) ?? source.nodeId;
    }
    if (node.type === 'agent' || node.type === 'llm') delete node.config.modelCredential;
  }
  graph.edges = graph.edges.map((edge) => ({
    ...edge,
    source: ids.get(edge.source)!,
    target: ids.get(edge.target)!,
  }));
  delete graph.viewport;
  return parseWorkflowDraft(graph);
}
const reference = (
  value?: string,
): {
  workflow?: { workflowId?: string };
  workflowId?: string;
  config?: { workflow?: { workflowId?: string } };
} => {
  try {
    return JSON.parse(value || '{}');
  } catch {
    throw new WorkflowError('WORKFLOW_REFERENCE_SCAN_FAILED', 409);
  }
};
export function createWorkflowManagement(mongoose: typeof import('mongoose')): WorkflowManagement {
  const models = createWorkflowModels(mongoose);
  const service = createWorkflowService(mongoose);
  const members = () =>
    mongoose.connection.collection<{ tenantId: string; name?: string; username?: string }>('users');
  async function references(
    actor: WorkflowIdentity,
    workflowId: string,
  ): Promise<WorkflowDeletion> {
    const draft = await models.Draft.findOne({ tenantId: actor.tenantId, workflowId }).lean();
    if (!draft) throw new WorkflowError('WORKFLOW_NOT_FOUND', 404);
    const [versions, bindings, workbenches, agents, drafts, releases] = await Promise.all([
      models.Version.find({ tenantId: actor.tenantId, workflowId }).lean(),
      models.Binding.find({ tenantId: actor.tenantId, workflowId }).lean(),
      createAgentWorkbenchModel(mongoose)
        .find({ tenantId: actor.tenantId })
        .select(
          'assistantId configJson publicationJson publicationRefs legacyConfigJson legacyPublicationJson',
        )
        .lean(),
      mongoose.connection
        .collection<{ id: string; name?: string; defaultWorkflowId?: string; tenantId: string }>(
          'agents',
        )
        .find(
          { tenantId: actor.tenantId },
          { projection: { id: 1, name: 1, defaultWorkflowId: 1 } },
        )
        .toArray(),
      models.Draft.find({ tenantId: actor.tenantId, workflowId: { $ne: workflowId } }).lean(),
      models.Version.find({ tenantId: actor.tenantId, workflowId: { $ne: workflowId } }).lean(),
    ]);
    const names = new Map(agents.map((a) => [a.id, a.name || a.id]));
    const agentIds = new Set(
      bindings.filter((b) => names.has(b.assistantId)).map((b) => b.assistantId),
    );
    for (const agent of agents) if (agent.defaultWorkflowId === workflowId) agentIds.add(agent.id);
    for (const wb of workbenches) {
      if (!names.has(wb.assistantId)) continue;
      const values = [
        wb.configJson,
        wb.publicationJson,
        wb.legacyConfigJson,
        wb.legacyPublicationJson,
      ].map(reference);
      if (
        wb.publicationRefs?.some((r) => r.workflowId === workflowId) ||
        values.some(
          (v) =>
            v.workflow?.workflowId === workflowId ||
            v.workflowId === workflowId ||
            v.config?.workflow?.workflowId === workflowId,
        )
      )
        agentIds.add(wb.assistantId);
    }
    const childRefs = new Set<string>();
    for (const row of [...drafts, ...releases]) {
      const graph = parseWorkflowDraft(JSON.parse(row.definitionJson));
      if (
        graph.nodes.some((n) => n.type === 'subworkflow' && n.config.workflowId === workflowId) ||
        ('sourceWorkflowRefs' in row &&
          row.sourceWorkflowRefs?.some((r) => r.workflowId === workflowId))
      )
        childRefs.add(row.name);
    }
    const versionIds = versions.map((v) => v.versionId);
    const runs = await models.Run.find({
      tenantId: actor.tenantId,
      $or: [{ workflowId }, { versionId: { $in: versionIds } }],
    })
      .select('status runId')
      .lean();
    const reasons: WorkflowDeletion['reasons'] = [];
    const official = await mongoose.connection
      .collection<{ name: string }>('agentcatalogs')
      .find(
        { 'workflow.tenantId': actor.tenantId, 'workflow.workflowId': workflowId },
        { projection: { name: 1 } },
      )
      .toArray();
    if (official.length)
      reasons.push({
        code: 'WORKFLOW_REFERENCED_BY_ASSISTANT',
        names: official.map((item) => item.name),
      });
    if (agentIds.size)
      reasons.push({
        code: 'WORKFLOW_REFERENCED_BY_ASSISTANT',
        names: [...agentIds].map((id) => names.get(id)!),
      });
    if (childRefs.size)
      reasons.push({ code: 'WORKFLOW_REFERENCED_BY_WORKFLOW', names: [...childRefs] });
    const active = runs.filter((r) =>
      ['PENDING', 'RUNNING', 'WAITING_INPUT', 'UNKNOWN'].includes(r.status),
    );
    if (active.length)
      reasons.push({ code: 'WORKFLOW_ACTIVE_RUNS', names: [String(active.length)] });
    return {
      allowed: reasons.length === 0,
      reasons,
      publishedVersions: versions.length,
      retainedRuns: runs.length,
      revision: draft.revision,
    };
  }
  async function assistantCounts(actor: WorkflowIdentity): Promise<Map<string, number>> {
    const [agents, bindings, workbenches] = await Promise.all([
      mongoose.connection
        .collection<{ id: string; defaultWorkflowId?: string }>('agents')
        .find({ tenantId: actor.tenantId }, { projection: { id: 1, defaultWorkflowId: 1 } })
        .toArray(),
      models.Binding.find({ tenantId: actor.tenantId }).select('assistantId workflowId').lean(),
      createAgentWorkbenchModel(mongoose)
        .find({ tenantId: actor.tenantId })
        .select(
          'assistantId configJson publicationJson publicationRefs legacyConfigJson legacyPublicationJson',
        )
        .lean(),
    ]);
    const active = new Set(agents.map((a) => a.id));
    const references = new Map<string, Set<string>>();
    const add = (workflowId: string | undefined, assistantId: string) => {
      if (!workflowId || !active.has(assistantId)) return;
      if (!references.has(workflowId)) references.set(workflowId, new Set());
      references.get(workflowId)!.add(assistantId);
    };
    for (const a of agents) add(a.defaultWorkflowId, a.id);
    for (const b of bindings) add(b.workflowId, b.assistantId);
    for (const w of workbenches) {
      if (!active.has(w.assistantId)) continue;
      for (const raw of [
        w.configJson,
        w.publicationJson,
        w.legacyConfigJson,
        w.legacyPublicationJson,
      ]) {
        const value = reference(raw);
        add(
          value.workflow?.workflowId || value.workflowId || value.config?.workflow?.workflowId,
          w.assistantId,
        );
      }
      for (const ref of w.publicationRefs || []) add(ref.workflowId, w.assistantId);
    }
    return new Map([...references].map(([id, ids]) => [id, ids.size]));
  }
  async function requireManagement(actor: WorkflowIdentity, id: string) {
    const access = await workflowAccess(mongoose, actor, id);
    if (!access.manage) throw new WorkflowError('WORKFLOW_OWNER_REQUIRED', 403);
    return access;
  }
  return {
    references,
    async summary(
      actor: WorkflowIdentity,
      row: WorkflowSummary,
      counts?: Map<string, number>,
    ): Promise<WorkflowSummary> {
      const access = await workflowAccess(mongoose, actor, row.workflowId);
      const references = counts ?? (await assistantCounts(actor));
      const user = mongoose.isValidObjectId(access.draft.ownerUserId)
        ? await members().findOne(
            {
              _id: new mongoose.Types.ObjectId(access.draft.ownerUserId),
              tenantId: actor.tenantId,
            },
            { projection: { name: 1, username: 1 } },
          )
        : null;
      const latest = access.draft.publishedVersionId
        ? await models.Version.findOne({
            tenantId: actor.tenantId,
            versionId: access.draft.publishedVersionId,
          }).lean()
        : null;
      return {
        ...row,
        ownerUserId: access.draft.ownerUserId,
        ownerName: user?.name || user?.username,
        permissions: {
          view: true,
          use: Boolean(access.bits & PermissionBits.USE),
          edit: Boolean(access.bits & PermissionBits.EDIT),
          manage: access.manage,
        },
        publishedVersion: latest?.version,
        publishedAt: latest?.publishedAt.toISOString(),
        hasUnpublishedChanges: Boolean(
          latest &&
            (access.draft.publishedRevision
              ? access.draft.revision !== access.draft.publishedRevision
              : access.draft.definitionJson !== latest.definitionJson),
        ),
        assistantCount: references.get(row.workflowId) || 0,
      };
    },
    async summaries(actor: WorkflowIdentity, rows: WorkflowSummary[]) {
      const counts = await assistantCounts(actor);
      return Promise.all(rows.map((row) => this.summary(actor, row, counts)));
    },
    async shared(actor: WorkflowIdentity) {
      if (!mongoose.isValidObjectId(actor.userId) || !mongoose.models.AclEntry) return [];
      const isAdministrator =
        (await tenantAdministratorScope(mongoose, actor.userId, actor.role)) === actor.tenantId;
      const grants = await mongoose.models.AclEntry.find({
        tenantId: actor.tenantId,
        resourceType: ResourceType.WORKFLOW,
        principalType: PrincipalType.USER,
        principalId: new mongoose.Types.ObjectId(actor.userId),
        $or: [
          { expiredAt: { $exists: false } },
          { expiredAt: null },
          { expiredAt: { $gt: new Date() } },
        ],
      })
        .select('resourceId')
        .lean<Array<{ resourceId: import('mongoose').Types.ObjectId }>>();
      const grantedIds = grants.map((grant) => grant.resourceId);
      const platformIds = isAdministrator
        ? (await getRoleLabelExcludedIds(mongoose)).map(String)
        : [];
      const drafts = await models.Draft.find({
        tenantId: actor.tenantId,
        ownerUserId: { $ne: actor.userId },
        ...(isAdministrator
          ? { $or: [{ ownerUserId: { $nin: platformIds } }, { _id: { $in: grantedIds } }] }
          : { _id: { $in: grantedIds } }),
        deletionStartedAt: { $exists: false },
      })
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean();
      const counts = drafts.length ? await assistantCounts(actor) : new Map<string, number>();
      const result: WorkflowSummary[] = [];
      for (const d of drafts) {
        try {
          const { definition: _definition, ...row } = await service.getDraft(actor, d.workflowId);
          result.push(await this.summary(actor, row, counts));
        } catch (error) {
          if (!(error instanceof WorkflowError && error.status === 403)) throw error;
        }
      }
      return result;
    },
    async recipients(actor: WorkflowIdentity, id: string, q: string) {
      await requireManagement(actor, id);
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rows = await members()
        .find(
          {
            tenantId: actor.tenantId,
            _id: { $ne: new mongoose.Types.ObjectId(actor.userId) },
            ...(q
              ? {
                  $or: [
                    { name: { $regex: escaped, $options: 'i' } },
                    { username: { $regex: escaped, $options: 'i' } },
                  ],
                }
              : {}),
          },
          { projection: { name: 1, username: 1 } },
        )
        .limit(30)
        .toArray();
      return rows.map((row) => ({
        userId: String(row._id),
        name: row.name || row.username || 'User',
      }));
    },
    async shares(actor: WorkflowIdentity, id: string): Promise<WorkflowShare[]> {
      const { draft } = await requireManagement(actor, id);
      const rows = await mongoose.models.AclEntry.find({
        tenantId: actor.tenantId,
        resourceType: ResourceType.WORKFLOW,
        resourceId: draft._id,
        principalType: PrincipalType.USER,
      })
        .select('principalId permBits')
        .lean<Array<{ principalId: import('mongoose').Types.ObjectId; permBits: number }>>();
      const users = await members()
        .find(
          { tenantId: actor.tenantId, _id: { $in: rows.map((r) => r.principalId) } },
          { projection: { name: 1, username: 1 } },
        )
        .toArray();
      return users.map((user) => {
        const bits = rows
          .filter((r) => String(r.principalId) === String(user._id))
          .reduce((n, r) => n | r.permBits, 0);
        let permission: WorkflowShare['permission'] = 'view';
        if (bits & PermissionBits.USE) permission = 'use';
        if (bits & PermissionBits.EDIT) permission = 'edit';
        return {
          userId: String(user._id),
          name: user.name || user.username || 'User',
          permission,
        };
      });
    },
    async share(
      actor: WorkflowIdentity,
      id: string,
      userId: string,
      permission: keyof typeof workflowShareBits | null,
    ) {
      const { draft } = await requireManagement(actor, id);
      if (
        !mongoose.isValidObjectId(userId) ||
        userId === draft.ownerUserId ||
        !(await members().findOne(
          { _id: new mongoose.Types.ObjectId(userId), tenantId: actor.tenantId },
          { projection: { _id: 1 } },
        ))
      )
        throw new WorkflowError('WORKFLOW_SHARE_USER_INVALID', 400);
      const filter = {
        tenantId: actor.tenantId,
        resourceType: ResourceType.WORKFLOW,
        resourceId: draft._id,
        principalType: PrincipalType.USER,
        principalId: new mongoose.Types.ObjectId(userId),
      };
      if (permission === null) {
        await mongoose.models.AclEntry.deleteMany(filter);
        return;
      }
      await mongoose.models.AclEntry.collection.createIndex(
        { tenantId: 1, resourceType: 1, resourceId: 1, principalType: 1, principalId: 1 },
        {
          unique: true,
          partialFilterExpression: {
            resourceType: ResourceType.WORKFLOW,
            principalType: PrincipalType.USER,
          },
          name: 'workflow_direct_user_unique',
        },
      );
      await mongoose.models.AclEntry.findOneAndUpdate(
        filter,
        {
          $set: {
            permBits: workflowShareBits[permission],
            principalModel: PrincipalModel.USER,
            grantedBy: new mongoose.Types.ObjectId(actor.userId),
            grantedAt: new Date(),
          },
          $unset: { expiredAt: 1 },
        },
        { upsert: true, new: true, runValidators: true },
      );
    },
    async copy(
      actor: WorkflowIdentity,
      id: string,
      input: WorkflowCopyInput,
      check: (graph: WorkflowDefinition) => Promise<void>,
    ) {
      const { draft } = await workflowAccess(mongoose, actor, id);
      if (draft.revision !== input.expectedRevision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const name = input.name.trim();
      if (await models.Draft.exists({ tenantId: actor.tenantId, ownerUserId: actor.userId, name }))
        throw new WorkflowError('WORKFLOW_NAME_EXISTS', 409);
      let original: WorkflowDefinition;
      if (input.source === 'draft') {
        if (draft.ownerUserId !== actor.userId)
          await workflowAccess(mongoose, actor, id, PermissionBits.EDIT);
        original = parseWorkflowDraft(JSON.parse(draft.definitionJson));
      } else {
        const version = await models.Version.findOne({
          tenantId: actor.tenantId,
          workflowId: id,
          versionId: input.versionId,
          purpose: { $nin: ['debug', 'dependency'] },
        }).lean();
        if (!version) throw new WorkflowError('WORKFLOW_VERSION_NOT_FOUND', 404);
        original = parseWorkflowDraft(JSON.parse(version.definitionJson));
      }
      const definition = copyWorkflowDefinition(original);
      await check(definition);
      await workflowAccess(mongoose, actor, id);
      return service.saveDraft(actor, { name, description: input.description, definition });
    },
    async remove(
      actor: WorkflowIdentity,
      id: string,
      expectedRevision: number,
      confirmName: string,
    ) {
      const { draft } = await requireManagement(actor, id);
      if (draft.name !== confirmName || draft.revision !== expectedRevision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const report = await references(actor, id);
      if (!report.allowed) throw new WorkflowError(report.reasons[0].code, 409);
      const claim = await models.Draft.findOneAndUpdate(
        { _id: draft._id, revision: expectedRevision, deletionStartedAt: { $exists: false } },
        { $set: { deletionStartedAt: new Date() } },
        { new: true },
      ).lean();
      if (!claim) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      try {
        const current = await references(actor, id);
        if (!current.allowed) throw new WorkflowError(current.reasons[0].code, 409);
        const deleted = await models.Draft.deleteOne({
          _id: draft._id,
          revision: expectedRevision,
          deletionStartedAt: claim.deletionStartedAt,
        });
        if (!deleted.deletedCount) throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
        await mongoose.models.AclEntry.deleteMany({
          tenantId: actor.tenantId,
          resourceType: ResourceType.WORKFLOW,
          resourceId: draft._id,
        });
        return {
          deleted: true,
          retainedVersions: report.publishedVersions,
          retainedRuns: report.retainedRuns,
        };
      } catch (error) {
        await models.Draft.updateOne(
          { _id: draft._id, deletionStartedAt: claim.deletionStartedAt },
          { $unset: { deletionStartedAt: 1 } },
        );
        throw error;
      }
    },
  };
}
