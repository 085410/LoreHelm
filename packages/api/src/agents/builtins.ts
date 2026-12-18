import { assertIntegrationExecution } from '../integrations/context';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import {
  BUILTIN_REPORT_TOOLS,
  isBuiltinReportTool,
  isBuiltinComputationTool,
  isEphemeralAgentId,
  workflowToolReferenceSchema,
  workflowValueSchema,
} from '@lorehelm/data-provider';
import type { LCTool } from '@librechat/agents';
import type { Agent, WorkflowToolDescriptor, WorkflowToolReference } from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types';
import type { createWorkflowBuiltinAdapter } from '~/workflows/toolsBridge';
import { WorkflowError, workflowDigest } from '~/workflows/validation';
import { registerPrivateArtifactAttachments } from '~/artifacts/attachments';
import { convertJsonSchemaToZod } from '~/mcp/zod';
import { auditEvent } from './audit';

type LoadedTool = DynamicStructuredTool<NonNullable<ReturnType<typeof convertJsonSchemaToZod>>>;
type Adapter = ReturnType<typeof createWorkflowBuiltinAdapter>;
const deliverySchema = (tool: WorkflowToolDescriptor) =>
  tool.effect !== 'artifact'
    ? tool.inputSchema
    : {
        ...tool.inputSchema,
        required: [...new Set([...((tool.inputSchema.required as string[]) ?? []), 'delivery'])],
        properties: {
          ...(tool.inputSchema.properties as object),
          delivery: {
            type: 'string' as const,
            enum: ['final', 'intermediate'],
            description:
              '必填：final 仅用于用户要下载的正式成品；intermediate 仅保存为后续转换输入或临时验证，不作为聊天附件。不要为探测参数生成无关文档；参数错误应按字段修正原报告。',
          },
        },
      };
type Entry = {
  agentId: string;
  tool: WorkflowToolDescriptor;
  owner?: { userId: string; tenantId: string };
};
type State = {
  members: Map<string, Entry>;
  results: Map<string, Promise<string>>;
  arguments: Map<string, string>;
};
export type AgentBuiltinIntegration = {
  prepare: (req: ServerRequest, value: unknown) => Promise<WorkflowToolReference[]>;
  definitions: (req: ServerRequest, agent: Agent) => Promise<LCTool[]>;
  ownsName: (req: ServerRequest, name: string) => boolean;
  execution: (
    req: ServerRequest,
    agentId: string,
    names: string[],
    signal?: AbortSignal,
  ) => LoadedTool[];
};

/** A native chat tool adapter over the existing fixed Sandbox operations. */
export function createAgentBuiltinIntegration(deps: {
  adapter: Adapter;
  authorizeAgent: (req: ServerRequest, id: string) => Promise<Agent>;
}): AgentBuiltinIntegration {
  const states = new WeakMap<ServerRequest, State>();
  const same = (a: WorkflowToolReference, b: WorkflowToolReference) =>
    workflowDigest(a) === workflowDigest(b);
  const key = (ref: WorkflowToolReference) => `${ref.source}:${ref.resourceId}:${ref.operation}`;
  const expandReports = async (
    req: ServerRequest,
    refs: WorkflowToolReference[],
    catalog: WorkflowToolDescriptor[],
  ): Promise<WorkflowToolReference[]> => {
    if (!refs.some(isBuiltinReportTool)) return refs;
    const keys = new Set(refs.map(key));
    const additions = await Promise.all(
      BUILTIN_REPORT_TOOLS.filter((ref) => !keys.has(key(ref))).map(async (ref) => {
        const descriptor = catalog.find(
          (tool) => tool.ref.source === 'builtin' && key(tool.ref) === key(ref),
        );
        if (!descriptor || descriptor.dependency.status !== 'READY')
          throw new WorkflowError(
            descriptor?.dependency.reason ?? 'WORKFLOW_BUILTIN_UNAVAILABLE',
            503,
          );
        return deps.adapter.prepare(req, descriptor.ref);
      }),
    );
    return [...refs, ...additions];
  };
  const prepare = async (req: ServerRequest, value: unknown): Promise<WorkflowToolReference[]> => {
    const parsed = z
      .array(workflowToolReferenceSchema)
      .max(12)
      .safeParse(value ?? []);
    if (!parsed.success) throw new WorkflowError('AGENT_BUILTIN_SELECTION_INVALID', 400);
    const refs = parsed.data;
    const keys = new Set<string>();
    const prepared = await Promise.all(
      refs.map(async (ref) => {
        const key = `${ref.resourceId}:${ref.operation}`;
        if (ref.source !== 'builtin' || keys.has(key))
          throw new WorkflowError('AGENT_BUILTIN_SELECTION_INVALID', 400);
        keys.add(key);
        return deps.adapter.prepare(req, ref);
      }),
    );
    if (!prepared.some(isBuiltinReportTool)) return prepared;
    return expandReports(req, prepared, await deps.adapter.list(req));
  };
  return {
    prepare,
    definitions: async (req, agent) => {
      const ephemeral = isEphemeralAgentId(agent.id);
      if (
        agent.workflowRequired ||
        (!ephemeral && agent.sourceType === 'PLATFORM_MANAGED' && !agent.builtinTools?.length)
      )
        return [];
      if (!req.user?.id || !req.user.tenantId) return [];
      const owner = ephemeral ? { userId: req.user.id, tenantId: req.user.tenantId } : undefined;
      if (!ephemeral) await deps.authorizeAgent(req, agent.id);
      const catalog = await deps.adapter.list(req);
      const expanded = ephemeral
        ? catalog
            .filter(
              (tool) =>
                tool.dependency.status === 'READY' &&
                (isBuiltinReportTool(tool.ref) || isBuiltinComputationTool(tool.ref)),
            )
            .map((tool) => tool.ref)
        : await expandReports(req, agent.builtinTools ?? [], catalog);
      const computations = catalog.filter(
        (tool) => isBuiltinComputationTool(tool.ref) && tool.dependency.status === 'READY',
      );
      const refs = [
        ...expanded,
        ...computations
          .filter((tool) => !expanded.some((ref) => same(ref, tool.ref)))
          .map((tool) => tool.ref),
      ];
      const state = states.get(req) ?? {
        members: new Map(),
        results: new Map(),
        arguments: new Map(),
      };
      states.set(req, state);
      const tools = await Promise.all(refs.map((ref) => deps.adapter.resolve(req, ref)));
      return tools.map((tool) => {
        const name = `rate_builtin_${tool.ref.resourceId}_${tool.ref.operation}`.replace(
          /[^A-Za-z0-9_]/g,
          '_',
        );
        state.members.set(name, {
          agentId: agent.id,
          tool,
          ...(owner ? { owner } : {}),
        });
        return {
          name,
          description: tool.description,
          parameters: deliverySchema(tool),
          defer_loading: false,
        } as LCTool;
      });
    },
    ownsName: (req, name) => states.get(req)?.members.has(name) === true,
    execution: (req, agentId, names, signal) => {
      const state = states.get(req);
      if (!state) return [];
      return names.flatMap((name) => {
        const member = state.members.get(name);
        if (!member || member.agentId !== agentId) return [];
        const schema = convertJsonSchemaToZod({ ...deliverySchema(member.tool), type: 'object' });
        if (!schema) throw new WorkflowError('AGENT_BUILTIN_SCHEMA_INVALID', 409);
        return [
          new DynamicStructuredTool({
            name,
            description: member.tool.description,
            schema,
            func: async (args, _manager, config) => {
              const callId = (config as { toolCall?: { id?: string } } | undefined)?.toolCall?.id;
              const conversationId = z.string().uuid().parse(config?.metadata?.thread_id);
              const messageId = z.string().min(1).max(200).parse(config?.metadata?.run_id);
              if (!callId || !req.user?.id || !req.user.tenantId)
                throw new WorkflowError('AGENT_BUILTIN_IDENTITY_REQUIRED', 403);
              const parsed = z.record(workflowValueSchema).parse(args);
              const { delivery, ...input } = parsed;
              const purpose =
                member.tool.effect === 'artifact'
                  ? z.enum(['final', 'intermediate']).parse(delivery)
                  : undefined;
              const signature = workflowDigest({
                name,
                input,
                delivery: purpose ?? null,
                conversationId,
                messageId,
              });
              if (state.arguments.has(callId) && state.arguments.get(callId) !== signature)
                throw new WorkflowError('AGENT_BUILTIN_CALL_REUSED', 409);
              const callSignal = config?.signal ?? signal ?? new AbortController().signal;
              const authorizeMember = async () => {
                await assertIntegrationExecution(req);
                if (member.owner) {
                  if (
                    req.user?.id !== member.owner.userId ||
                    req.user.tenantId !== member.owner.tenantId
                  )
                    throw new WorkflowError('AGENT_BUILTIN_FORBIDDEN', 403);
                } else {
                  const current = await deps.authorizeAgent(req, agentId);
                  if (
                    current.workflowRequired ||
                    !(
                      isBuiltinComputationTool(member.tool.ref) ||
                      (isBuiltinReportTool(member.tool.ref) &&
                        current.builtinTools?.some(isBuiltinReportTool)) ||
                      current.builtinTools?.some((ref) => same(ref, member.tool.ref))
                    )
                  )
                    throw new WorkflowError('AGENT_BUILTIN_REVOKED', 403);
                }
              };
              callSignal.throwIfAborted();
              await authorizeMember();
              await deps.adapter.resolve(req, member.tool.ref, {
                signal: callSignal,
                onRecovery: authorizeMember,
                callId,
              });
              callSignal.throwIfAborted();
              const prior = state.results.get(callId);
              if (prior) return prior;
              state.arguments.set(callId, signature);
              const execute = async () => {
                const startedAt = Date.now();
                const auditId = `tool:${callId}`;
                auditEvent(req.body, {
                  id: auditId,
                  type: 'TOOL',
                  title: member.tool.name,
                  status: 'RUNNING',
                  toolCallId: callId,
                  phase: 'BUILTIN_EXECUTION',
                  executed: false,
                  shortSummary: '内置插件开始执行',
                });
                try {
                  const identity = {
                    tenantId: req.user!.tenantId!,
                    userId: req.user!.id,
                    assistantId: agentId,
                    conversationId,
                    messageId,
                  };
                  const runId = randomUUID();
                  const result = await deps.adapter.execute(
                    req,
                    member.tool.ref,
                    {
                      identity,
                      workflowId: agentId,
                      versionId: member.tool.ref.version!,
                      runId,
                      nodeId: name,
                      inputs: input,
                      signal: callSignal,
                      idempotencyKey: `${messageId}:${callId}`,
                      activity: async () => {},
                      markDispatched: () => {},
                      markReceipt: () => {},
                    },
                    authorizeMember,
                  );
                  if (purpose !== 'intermediate')
                    registerPrivateArtifactAttachments(
                      req,
                      { ...identity, toolCallId: callId },
                      result.files,
                    );
                  const fileSummary =
                    purpose === 'intermediate' ? '内置插件中间产物已保存' : '内置插件文件已保存';
                  auditEvent(req.body, {
                    id: auditId,
                    type: 'TOOL',
                    title: member.tool.name,
                    status: 'SUCCESS_WITH_DATA',
                    toolCallId: callId,
                    phase: 'BUILTIN_EXECUTION',
                    executed: true,
                    durationMs: Date.now() - startedAt,
                    shortSummary: result.files.length ? fileSummary : '内置插件计算已完成',
                    facts: [{ key: 'savedFiles', value: result.files.length }],
                  });
                  return JSON.stringify({
                    ...result.output,
                    ...(purpose ? { delivery: purpose } : {}),
                  });
                } catch (error) {
                  auditEvent(req.body, {
                    id: auditId,
                    type: 'TOOL',
                    title: member.tool.name,
                    status: 'FAILED',
                    toolCallId: callId,
                    phase: 'BUILTIN_EXECUTION',
                    executed: false,
                    durationMs: Date.now() - startedAt,
                    shortSummary:
                      error instanceof WorkflowError ? error.code : 'AGENT_BUILTIN_FAILED',
                  });
                  throw error;
                }
              };
              const result = execute();
              state.results.set(callId, result);
              return result;
            },
          }),
        ];
      });
    },
  };
}
