import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  agentWorkbenchConfigSchema,
  agentWorkbenchDebugSchema,
  agentWorkflowReferenceSchema,
  workflowValueSchema,
  PermissionBits,
  WORKFLOW_MAINTENANCE_CODE,
  WORKFLOW_MAINTENANCE_MESSAGE,
} from '@lorehelm/data-provider';
import type {
  Agent,
  AgentWorkbench,
  AgentWorkbenchDebugResult,
  WorkflowDefinition,
  WorkflowIdentity,
  WorkflowVersion,
  WorkflowObject,
} from '@lorehelm/data-provider';
import type { RequestHandler, Response } from 'express';
import type { ServerRequest } from '~/types';
import { createWorkbenchService } from './workbench';
import {
  applyWorkbenchPrompts,
  workbenchPromptTargets,
  unusedWorkbenchContext,
} from './workbenchPrompts';
import { createWorkflowService } from './service';
import { assertWorkflowAvailable, WorkflowError } from './validation';
import { WorkflowContractError } from './contracts';
import { workflowTestDefinition } from './testing';
import { applicationConfig, openWorkflowApplication } from './applications';
import { workflowAccess } from './access';

export function createWorkbenchRouter(input: {
  mongoose: typeof import('mongoose');
  maintenance?: boolean;
  identity: (req: ServerRequest) => WorkflowIdentity;
  editable: (req: ServerRequest, id: string) => Promise<Agent>;
  prepare: (req: ServerRequest, definition: WorkflowDefinition) => Promise<WorkflowDefinition>;
  reusable?: (
    req: ServerRequest,
    reference: { sourceAssistantId: string; workflowId: string; versionId: string },
  ) => Promise<WorkflowVersion>;
  conversation?: (
    req: ServerRequest,
    conversationId: string,
    assistantId: string,
    create: boolean,
  ) => Promise<void>;
  run: (
    req: ServerRequest,
    options: {
      agent: Agent;
      version: WorkflowVersion;
      draftRevision: number;
      conversationId: string;
      messageId: string;
      input: WorkflowObject;
      resume?: { runId: string; expectedRevision: number; input: WorkflowObject };
      signal: AbortSignal;
      nodeTest?: boolean;
      onUpdate?: (event: object) => void | Promise<void>;
    },
  ) => Promise<AgentWorkbenchDebugResult>;
}): Router {
  const router = Router({ mergeParams: true });
  const workbenches = createWorkbenchService(input.mongoose);
  const handle =
    (fn: (req: ServerRequest, res: Response) => Promise<void>): RequestHandler =>
    async (req, res) => {
      try {
        await fn(req as ServerRequest, res);
      } catch (error) {
        const status = error instanceof WorkflowError ? error.status : 400;
        let code = 'WORKBENCH_REQUEST_FAILED';
        if (error instanceof WorkflowError) code = error.code;
        else if (error instanceof z.ZodError) code = 'WORKBENCH_INVALID_REQUEST';
        if (res.headersSent) {
          res.write(JSON.stringify({ type: 'error', error: code }) + '\n');
          res.end();
          return;
        }
        res.status(status).json({
          error: code,
          ...(code === WORKFLOW_MAINTENANCE_CODE ? { message: WORKFLOW_MAINTENANCE_MESSAGE } : {}),
          ...(error instanceof WorkflowContractError ? { issues: error.issues } : {}),
        });
      }
    };
  const owned = async (req: ServerRequest) =>
    input.editable(req, z.object({ agentId: z.string() }).parse(req.params).agentId);
  const sealing = (req: ServerRequest) =>
    createWorkflowService(input.mongoose, {
      preparePublication: (_actor, definition) => input.prepare(req, definition),
    });
  async function snapshot(
    req: ServerRequest,
    workbench: AgentWorkbench,
    purpose: 'debug' | 'dependency',
  ) {
    const sharedPublished =
      workbench.config.workflow?.kind === 'published' &&
      Boolean(workbench.config.workflow.sourceAssistantId);
    const service = createWorkflowService(input.mongoose, {
      preparePublication: (_actor, definition) => {
        if (sharedPublished) {
          if (
            workbench.config.promptContextVersion !== 2 &&
            Object.values(workbench.config.promptBindings).some((ids) => ids.length)
          )
            throw new WorkflowContractError([
              {
                path: 'promptBindings',
                message: '复用流程按已发布版本执行；如需修改节点提示词，请先创建自己的工作流草稿。',
              },
            ]);
          return input.prepare(req, definition);
        }
        return input.prepare(req, applyWorkbenchPrompts(definition, workbench.config));
      },
    });
    const config = workbench.config;
    if (!config.workflow) throw new WorkflowError('WORKBENCH_WORKFLOW_REQUIRED');
    if (config.workflow.kind === 'draft') {
      if (!config.workflow.revision) throw new WorkflowError('WORKFLOW_REVISION_REQUIRED');
      return service.sealSnapshot(input.identity(req), {
        workflowId: config.workflow.workflowId,
        expectedRevision: config.workflow.revision,
        purpose,
      });
    }
    if (!config.workflow.versionId) throw new WorkflowError('WORKFLOW_VERSION_REQUIRED');
    if (config.workflow.sourceAssistantId) {
      if (!input.reusable) throw new WorkflowError('WORKFLOW_REUSE_FORBIDDEN', 403);
      const original = await input.reusable(req, {
        sourceAssistantId: config.workflow.sourceAssistantId,
        workflowId: config.workflow.workflowId,
        versionId: config.workflow.versionId,
      });
      return service.sealDefinition(input.identity(req), {
        name: original.name,
        definition: original.definition,
        purpose,
        sourceRevision: workbench.revision,
        sourceAssistantIds: [
          ...new Set([config.workflow.sourceAssistantId, ...(original.sourceAssistantIds || [])]),
        ],
      });
    }
    const version = await service.getVersion(input.identity(req), config.workflow.versionId);
    if (version.workflowId !== config.workflow.workflowId)
      throw new WorkflowError('WORKFLOW_BINDING_INVALID');
    await input.prepare(req, version.definition);
    const origin = await service
      .getDraft(input.identity(req), version.workflowId)
      .catch((error) => {
        if (
          error instanceof WorkflowError &&
          error.status === 404 &&
          version.purpose &&
          version.purpose !== 'release'
        )
          return undefined;
        throw error;
      });
    return service.sealDefinition(input.identity(req), {
      name: version.name,
      definition: version.definition,
      purpose,
      sourceRevision: workbench.revision,
      sourceAssistantIds: version.sourceAssistantIds,
      sourceWorkflowRefs: [
        ...(version.sourceWorkflowRefs || []),
        ...(origin && origin.ownerUserId !== input.identity(req).userId
          ? [{ workflowId: version.workflowId, versionId: version.versionId }]
          : []),
      ],
    });
  }
  router.post(
    '/targets',
    handle(async (req, res) => {
      await owned(req);
      const ref = agentWorkflowReferenceSchema.parse(req.body);
      const service = sealing(req);
      let version: Awaited<ReturnType<typeof service.getDraft>> | WorkflowVersion | undefined;
      if (ref.sourceAssistantId)
        version = await input.reusable?.(req, {
          sourceAssistantId: ref.sourceAssistantId,
          workflowId: ref.workflowId,
          versionId: ref.versionId || '',
        });
      else if (ref.kind === 'draft')
        version = await service.getDraft(input.identity(req), ref.workflowId);
      else version = await service.getVersion(input.identity(req), ref.versionId || '');
      if (!version || version.workflowId !== ref.workflowId)
        throw new WorkflowError('WORKFLOW_BINDING_INVALID', 403);
      if (ref.kind === 'draft' && 'revision' in version && ref.revision !== version.revision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      res.json({ targets: workbenchPromptTargets(version.definition) });
    }),
  );
  router.get(
    '/',
    handle(async (req, res) => {
      res.json({ workbench: await workbenches.get(input.identity(req), await owned(req)) });
    }),
  );
  router.post(
    '/application',
    handle(async (req, res) => {
      const agent = await owned(req);
      const options = z
        .object({
          workflowId: z.string().uuid().optional(),
          avatar: agentWorkbenchConfigSchema.shape.avatar.optional(),
        })
        .strict()
        .parse(req.body || {});
      res.json({
        workbench: await openWorkflowApplication(
          input.mongoose,
          input.identity(req),
          agent,
          options,
        ),
      });
    }),
  );
  router.post(
    '/application/sync',
    handle(async (req, res) => {
      const agent = await owned(req);
      const value = z
        .object({
          expectedRevision: z.number().int().min(1),
          workflowRevision: z.number().int().min(1),
          publish: z.boolean().optional(),
        })
        .strict()
        .parse(req.body);
      if (value.publish) assertWorkflowAvailable(input.maintenance);
      const current = await workbenches.current(
        input.identity(req),
        agent.id,
        value.expectedRevision,
      );
      const ref = current.config.workflow;
      if (current.config.applicationVersion !== 1 || ref?.kind !== 'draft')
        throw new WorkflowError('WORKFLOW_APPLICATION_REQUIRED', 409);
      const service = sealing(req);
      const workflow = await service.getDraft(input.identity(req), ref.workflowId);
      await workflowAccess(
        input.mongoose,
        input.identity(req),
        ref.workflowId,
        PermissionBits.EDIT,
      );
      if (workflow.revision !== value.workflowRevision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const config = {
        ...applicationConfig(current, workflow),
        workflow: { ...ref, revision: workflow.revision },
      };
      let workbench =
        JSON.stringify(current.config) === JSON.stringify(config)
          ? current
          : await workbenches.save(input.identity(req), agent.id, current.revision, config);
      if (value.publish) {
        const version = await service.publish(input.identity(req), {
          workflowId: workflow.workflowId,
          expectedRevision: workflow.revision,
        });
        const latestDraft = await service.getDraft(input.identity(req), workflow.workflowId);
        workbench = await workbenches.save(input.identity(req), agent.id, workbench.revision, {
          ...workbench.config,
          workflow: { ...ref, revision: latestDraft.revision },
        });
        await owned(req);
        workbench = await workbenches.commit(
          input.identity(req),
          agent.id,
          workbench.revision,
          workbench.config,
          version,
          agent.avatar,
        );
      }
      res.json({ workbench });
    }),
  );
  router.put(
    '/',
    handle(async (req, res) => {
      const agent = await owned(req);
      await workbenches.get(input.identity(req), agent);
      const value = z
        .object({ expectedRevision: z.number().int().min(1), config: agentWorkbenchConfigSchema })
        .strict()
        .parse(req.body);
      res.json({
        workbench: await workbenches.save(
          input.identity(req),
          agent.id,
          value.expectedRevision,
          value.config,
        ),
      });
    }),
  );
  router.post(
    '/publish',
    handle(async (req, res) => {
      const agent = await owned(req);
      assertWorkflowAvailable(input.maintenance);
      const { expectedRevision } = z
        .object({ expectedRevision: z.number().int().min(1) })
        .strict()
        .parse(req.body);
      const workbench = await workbenches.current(input.identity(req), agent.id, expectedRevision);
      if (workbench.config.applicationVersion === 1)
        throw new WorkflowError('WORKFLOW_APPLICATION_PUBLISH_REQUIRED', 409);
      const version = await snapshot(req, workbench, 'dependency');
      await owned(req);
      res.json({
        warnings: unusedWorkbenchContext(version.definition, workbench.config).length
          ? ['WORKBENCH_CONTEXT_UNUSED']
          : [],
        workbench: await workbenches.commit(
          input.identity(req),
          agent.id,
          expectedRevision,
          workbench.config,
          version,
          agent.avatar,
        ),
      });
    }),
  );
  router.post(
    '/node-test',
    handle(async (req, res) => {
      const agent = await owned(req);
      assertWorkflowAvailable(input.maintenance);
      const value = z
        .object({
          expectedRevision: z.number().int().min(1),
          workflowId: z.string().uuid(),
          workflowRevision: z.number().int().min(1),
          nodeId: z.string().min(1),
          inputs: z.record(workflowValueSchema),
        })
        .strict()
        .parse(req.body);
      const workbench = await workbenches.current(
        input.identity(req),
        agent.id,
        value.expectedRevision,
      );
      const reference = workbench.config.workflow;
      if (
        reference?.kind !== 'draft' ||
        reference.workflowId !== value.workflowId ||
        reference.sourceAssistantId
      )
        throw new WorkflowError('WORKBENCH_NODE_TEST_DRAFT_REQUIRED', 409);
      const draft = await sealing(req).getDraft(input.identity(req), value.workflowId);
      if (draft.revision !== value.workflowRevision)
        throw new WorkflowError('WORKFLOW_CONFLICT_OR_NOT_FOUND', 409);
      const graph = applyWorkbenchPrompts(draft.definition, {
        ...workbench.config,
        promptContextVersion: 2,
      });
      const node = graph.nodes.find((node) => node.id === value.nodeId);
      if (!node || node.type === 'domain')
        throw new WorkflowError('WORKFLOW_NODE_TEST_UNAVAILABLE');
      const definition = workflowTestDefinition(node, value.inputs, graph);
      const version = await sealing(req).sealDefinition(input.identity(req), {
        name: `单节点测试 · ${node.name}`,
        definition,
        purpose: 'debug',
        sourceRevision: draft.revision,
      });
      const conversationId = randomUUID();
      await input.conversation?.(req, conversationId, agent.id, true);
      const controller = new AbortController();
      const close = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.on('close', close);
      try {
        res.json(
          await input.run(req, {
            agent,
            version,
            draftRevision: workbench.revision,
            nodeTest: true,
            conversationId,
            messageId: randomUUID(),
            input: value.inputs,
            signal: controller.signal,
          }),
        );
      } finally {
        res.off('close', close);
      }
    }),
  );
  router.post(
    '/debug',
    handle(async (req, res) => {
      const agent = await owned(req);
      assertWorkflowAvailable(input.maintenance);
      const value = agentWorkbenchDebugSchema.parse(req.body);
      const workbench = await workbenches.current(
        input.identity(req),
        agent.id,
        value.expectedRevision,
      );
      const service = sealing(req);
      const resumed = value.resume
        ? await service.getRun(input.identity(req), value.resume.runId)
        : undefined;
      if (
        resumed &&
        (resumed.assistantId !== agent.id || resumed.conversationId !== value.conversationId)
      )
        throw new WorkflowError('WORKFLOW_RESUME_FORBIDDEN', 403);
      const version = resumed
        ? await service.getVersion(input.identity(req), resumed.versionId)
        : await snapshot(req, workbench, 'debug');
      if (resumed && version.purpose !== 'debug')
        throw new WorkflowError('WORKBENCH_DEBUG_RUN_REQUIRED', 403);
      const conversationId = resumed?.conversationId || value.conversationId || randomUUID();
      await input.conversation?.(req, conversationId, agent.id, !value.conversationId && !resumed);
      const controller = new AbortController();
      const close = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.on('close', close);
      const streaming = req.get('accept') === 'application/x-ndjson';
      if (streaming) {
        res.setHeader('Content-Type', 'application/x-ndjson');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
      }
      try {
        const result = await input.run(req, {
          agent,
          version,
          draftRevision: workbench.revision,
          conversationId,
          messageId: randomUUID(),
          input: { text: value.text, ...value.input, ...(value.files ? { files: value.files } : {}) },
          resume: value.resume,
          signal: controller.signal,
          onUpdate: streaming
            ? (event) => {
                res.write(JSON.stringify(event) + '\n');
              }
            : undefined,
        });
        if (streaming) {
          res.write(JSON.stringify({ type: 'result', result }) + '\n');
          res.end();
        } else res.json(result);
      } finally {
        res.off('close', close);
      }
    }),
  );
  return router;
}
