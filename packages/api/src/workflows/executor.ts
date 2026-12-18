import { validate } from '@cfworker/json-schema';
import type {
  Agent,
  WorkflowExecutionIdentity,
  WorkflowNode,
  WorkflowInputNode,
  WorkflowObject,
  WorkflowToolDescriptor,
  WorkflowToolReference,
  WorkflowValue,
  WorkflowVersion,
  WorkflowEvent,
} from '@lorehelm/data-provider';
import type { PrivateArtifactFile } from '../artifacts/persist';
import type { AssistantModelExecutionPrincipal } from '~/modelServices/service';
import type { BaseInitializeParams, ServerRequest, EndpointTokenConfig } from '~/types';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { WorkflowRunRepository } from './repository';
import type {
  WorkflowNodeContext,
  WorkflowExecutionOptions,
  WorkflowExecutionResult,
} from './runtime';
import type { WorkflowModelPrompt } from './model';
import type { WorkflowAttachmentContent } from './attachments';
import { executeWorkflow } from './runtime';
import { executeWorkflowPython } from './python';
import { streamWorkflowModel, createWorkflowAgentModel } from './model';
import { runBoundedWorkflowAgent } from './agent';
import { WorkflowError } from './validation';
import { workflowNodePrompt, workflowAnswerGuidance } from './prompts';
import { executeWorkflowChild } from './subworkflow';
import {
  activeOntologySourceSelection,
  authorizeOntologySources,
  createOntologyNavigationModel,
  enhanceOntologyContext,
} from '~/remoteKnowledge/context';

function deliveryIdentity(identity: WorkflowExecutionIdentity): WorkflowExecutionIdentity {
  return { ...identity, messageId: identity.deliveryMessageId ?? identity.messageId };
}
function deliveryContext(context: WorkflowNodeContext): WorkflowNodeContext {
  return { ...context, identity: deliveryIdentity(context.identity) };
}

export type WorkflowEntryDependencies = {
  input?: (node: WorkflowInputNode, ctx: WorkflowNodeContext) => Promise<WorkflowObject>;
  attachments?: (refs: WorkflowValue | undefined) => Promise<WorkflowAttachmentContent>;
  output?: (
    node: Extract<WorkflowNode, { type: 'output' }>,
    ctx: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;

  subworkflow?: (
    node: Extract<WorkflowNode, { type: 'subworkflow' }>,
    ctx: WorkflowNodeContext,
  ) => Promise<{ version: WorkflowVersion; deps: WorkflowEntryDependencies }>;
  req: ServerRequest;
  db: BaseInitializeParams['db'];
  authorize: (node: WorkflowNode) => Promise<void>;
  model: (
    node: Extract<WorkflowNode, { type: 'llm' | 'agent' }>,
  ) => Promise<{ agent: Agent; principal: AssistantModelExecutionPrincipal }>;
  resolve: (ref: WorkflowToolReference) => Promise<WorkflowToolDescriptor>;
  invoke: (
    ref: WorkflowToolReference,
    ctx: WorkflowNodeContext,
  ) => Promise<{ output: WorkflowValue; files?: PrivateArtifactFile[] }>;
  domain: (
    node: Extract<WorkflowNode, { type: 'domain' }>,
    ctx: WorkflowNodeContext,
  ) => Promise<WorkflowValue>;
  knowledge?: (ids: string[], query: string, signal: AbortSignal) => Promise<WorkflowValue>;
  preflight: (
    agent: Agent,
    prompt: WorkflowModelPrompt,
    config?: EndpointTokenConfig,
  ) => Promise<void>;
  usage: (
    usage: UsageMetadata,
    identity: WorkflowExecutionIdentity,
    config?: EndpointTokenConfig,
  ) => Promise<void>;
};

export type WorkflowEntryInput = {
  version: WorkflowVersion;
  identity: WorkflowExecutionIdentity;
  input: WorkflowObject;
  repository: WorkflowRunRepository;
  deps: WorkflowEntryDependencies;
  signal: AbortSignal;
  resume?: WorkflowExecutionOptions['resume'];
  chatContext?: string;
  inheritedContext?: string;
  onOutput?: WorkflowExecutionOptions['onOutput'];
  onEvent?: (event: WorkflowEvent) => Promise<void>;
  onText?: (text: string) => Promise<void>;
  onFile?: (file: PrivateArtifactFile) => Promise<void>;
  versionPath?: string[];
  onDispatch?: (effect: 'read' | 'artifact' | 'write') => void;
  onReceipt?: () => void;
};
export async function executeWorkflowEntry(
  input: WorkflowEntryInput,
): Promise<WorkflowExecutionResult> {
  const { deps } = input;
  const outputs = input.version.definition.nodes.filter((node) => node.type === 'output');
  const visible =
    input.version.definition.schemaVersion === 1 ? outputs[0]?.inputs.text : undefined;
  const runModel = async (
    node: Extract<WorkflowNode, { type: 'llm' | 'agent' }>,
    ctx: WorkflowNodeContext,
  ) => {
    await deps.authorize(node);
    const prompt: string = workflowNodePrompt(node);
    const selected = await deps.model(node);
    const ontologySourceIds = activeOntologySourceSelection(node.config.ontologySourceIds);
    if (node.config.receiveAttachments && !deps.attachments)
      throw new WorkflowError('WORKFLOW_ATTACHMENT_ADAPTER_REQUIRED');
    const common = {
      req: deps.req,
      agent: selected.agent,
      principal: selected.principal,
      refreshPrincipal: async () => (await deps.model(node)).principal,
      db: deps.db,
      answerGuidance: workflowAnswerGuidance(
        node,
        outputs.find(
          ({ inputs }) =>
            inputs.text?.kind === 'node' &&
            inputs.text.nodeId === node.id &&
            inputs.text.path === 'text',
        )?.inputs.text,
      ),
      signal: ctx.signal,
      attachments: node.config.receiveAttachments
        ? () => deps.attachments!(ctx.inputs.files)
        : undefined,
      beforeRequest: async (prompt: WorkflowModelPrompt, config?: EndpointTokenConfig) => {
        await deps.authorize(node);
        await deps.model(node);
        await deps.preflight(selected.agent, prompt, config);
        await authorizeOntologySources(deps.req, ontologySourceIds, ctx.signal);
      },
      onUsage: (usage: UsageMetadata, config?: EndpointTokenConfig) =>
        deps.usage(usage, deliveryIdentity(ctx.identity), config),
    };
    const ontology = ctx.resumeState
      ? { context: '' }
      : await enhanceOntologyContext({
          req: deps.req,
          sourceIds: ontologySourceIds,
          query: JSON.stringify(ctx.inputs),
          signal: ctx.signal,
          navigate: createOntologyNavigationModel({
            req: deps.req,
            agent: selected.agent,
            principal: selected.principal,
            db: deps.db,
            refreshPrincipal: common.refreshPrincipal,
            beforeRequest: common.beforeRequest,
            onUsage: common.onUsage,
          }),
        });
    const referenceContext = [ctx.referenceContext, ontology.context].filter(Boolean).join('\n\n');
    if (node.type === 'llm' && !node.config.tools?.length)
      return streamWorkflowModel({
        ...common,
        prompt,
        referenceContext,
        inputs: ctx.inputs,
        outputSchema: node.config.outputSchema,
        onText: async (text) => {
          if (visible?.kind === 'node' && visible.nodeId === node.id) await input.onText?.(text);
        },
      });
    const tools = await Promise.all(
      (node.config.tools ?? []).map(async (ref, index) => {
        const descriptor = await deps.resolve(ref);
        return {
          name: `tool_${index + 1}`,
          description: `${descriptor.resourceName} / ${descriptor.name}: ${descriptor.description}`,
          inputSchema: descriptor.inputSchema,
          outputSchema:
            ref.source !== 'mcp' && descriptor.output.kind === 'schema'
              ? descriptor.output.schema
              : undefined,
          effect: descriptor.effect,
          invoke: async (
            args: WorkflowObject,
            call: { signal: AbortSignal; idempotencyKey: string },
          ) => {
            await deps.authorize(node);
            const current = await deps.resolve(ref);
            if (!validate(args, current.inputSchema).valid)
              throw new WorkflowError('WORKFLOW_TOOL_INPUT_INVALID');
            if (ref.source !== 'mcp') ctx.markDispatched(current.effect);
            const result = await deps.invoke(
              ref,
              deliveryContext({
                ...ctx,
                inputs: args,
                signal: call.signal,
                idempotencyKey: call.idempotencyKey,
              }),
            );
            ctx.markReceipt();
            for (const file of result.files || []) await input.onFile?.(file);
            return result.output;
          },
        };
      }),
    );
    const inputs = { ...ctx.inputs };
    if (node.type === 'agent' && node.config.knowledgeBaseIds.length) {
      if (!deps.knowledge) throw new WorkflowError('WORKFLOW_KNOWLEDGE_UNAVAILABLE', 409);
      inputs.knowledge = await deps.knowledge(
        node.config.knowledgeBaseIds,
        JSON.stringify(inputs),
        ctx.signal,
      );
    }
    return runBoundedWorkflowAgent({
      prompt,
      answerGuidance: common.answerGuidance,
      referenceContext,
      inputs,
      inputSchema: node.type === 'agent' ? node.config.inputSchema : undefined,
      outputSchema: node.config.outputSchema,
      includeToolResults: node.config.includeToolResults,
      finishOnToolResults: node.config.finishOnToolResults,
      maxIterations: node.config.maxIterations ?? 6,
      maxToolCalls: node.config.maxToolCalls ?? 12,
      timeoutMs: node.config.timeoutMs ?? 120000,
      context: ctx,
      request: createWorkflowAgentModel(common),
      tools,
      resumeState: ctx.resumeState,
      onText: async (text) => {
        if (visible?.kind === 'node' && visible.nodeId === node.id) await input.onText?.(text);
      },
    });
  };
  return executeWorkflow({
    ...input,
    adapters: {
      mcpDispatchManaged: true,
      input: deps.input,
      output: deps.output,
      subworkflow: (node, context) =>
        executeWorkflowChild({
          node,
          context,
          repository: input.repository,
          resolve: deps.subworkflow,
          execute: executeWorkflowEntry,
          onEvent: input.onEvent,
          onFile: input.onFile,
          onText: visible?.kind === 'node' && visible.nodeId === node.id ? input.onText : undefined,
        }),
      authorize: (node) => deps.authorize(node),
      domain: (node, context) => deps.domain(node, deliveryContext(context)),
      llm: runModel,
      agent: runModel,
      mcp: async (node, ctx) =>
        (
          await deps.invoke(
            {
              source: 'mcp',
              resourceId: node.config.serverName,
              operation: node.config.toolName,
              contractFingerprint: node.config.contractFingerprint,
            },
            deliveryContext(ctx),
          )
        ).output,
      python: (node, ctx) =>
        executeWorkflowPython({
          identity: deliveryIdentity(ctx.identity),
          runId: ctx.runId,
          workflowId: ctx.workflowId,
          versionId: ctx.versionId,
          nodeId: node.id,
          code: node.config.code,
          imageId: node.config.imageId!,
          inputs: ctx.inputs,
          signal: ctx.signal,
          timeoutMs: node.config.timeoutMs,
          authorize: () => deps.authorize(node),
        }),
      tool: async (node, ctx) => {
        const descriptor = await deps.resolve(node.config.tool);
        if (!validate(ctx.inputs, descriptor.inputSchema).valid)
          throw new WorkflowError('WORKFLOW_TOOL_INPUT_INVALID');
        if (node.config.tool.source !== 'mcp') ctx.markDispatched(descriptor.effect);
        const result = await deps.invoke(node.config.tool, deliveryContext(ctx));
        ctx.markReceipt();
        for (const file of result.files || []) await input.onFile?.(file);
        return result.output;
      },
    },
  });
}
