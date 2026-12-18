import { recordCloudSchemas, recordCloudSearch } from '~/cloud/runtime';
/// <reference lib="es2022.intl" />
import { createToolSearch, StandardGraph, ToolSearchToolDefinition } from '@librechat/agents';
import { logger } from '@lorehelm/data-schemas';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseMCPToolKey } from '@lorehelm/data-provider';
import type { LCTool, LCToolRegistry } from '@librechat/agents';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { AgentToolOptions } from '@lorehelm/data-provider';
import { sourceAvailability, sourceReference } from '~/agents/availability';
import { RUNTIME_AUTHORIZATION_DENIED_REASON } from './capabilities';
import type { CapabilityToolRejection, CapabilityRuntimePlan } from './capabilities';
import { auditEvent, auditText } from '~/agents/audit';

const SEARCH = 'tool_search';
const segmenter = new Intl.Segmenter('und', { granularity: 'word' });

/** Encode Unicode words for the installed SDK's ASCII-only BM25 tokenizer. */
function searchText(value: string): string {
  const normalized = value.normalize('NFKC').toLowerCase();
  const concepts = /词云|(?<![a-z0-9])word[\s_-]*cloud(?![a-z0-9])/.test(normalized)
    ? ['conceptwordcloud']
    : [];
  return Array.from(segmenter.segment(normalized))
    .filter((part) => part.isWordLike)
    .map(({ segment }) =>
      /^[a-z0-9_]+$/.test(segment)
        ? segment.replace(/_/g, ' ')
        : `unicode${Array.from(segment, (char) => char.codePointAt(0)!.toString(16)).join('x')}`,
    )
    .concat(concepts)
    .join(' ');
}

export interface BusinessToolLoading {
  auditScope?: object;
  independentTools?: ReadonlySet<string>;
  mode: 'direct' | 'deferred';
  reason: string;
  planReason?: string;
  upperBound: ReadonlySet<string>;
  loaded: Set<string>;
  /** Validated exact schemas awaiting the next model binding boundary. */
  prepared: Set<string>;
  registry: LCToolRegistry;
  /** Request-only input-validation recovery state. Never persisted to mappings or ACLs. */
  inputRecovery: Map<string, BusinessToolInputRecoveryEntry>;
  pausedTools: Set<string>;
  /** Request-local reasons a mapped tool did not enter E. Not an executable registry. */
  toolRejections?: Map<string, CapabilityToolRejection>;
  callableToCanonical?: Map<string, string>;
  canonicalToCallable?: Map<string, string>;
  modelRegistry?: LCToolRegistry;
  sources?: Map<string, { displayName: string; toolKeys: ReadonlySet<string> }>;
  searchFailures?: Map<string, number>;
  searchNoProgress?: Map<string, number>;
  searchRequestCount?: number;
  searchExecutionCount?: number;
  schemaRecovery?: Map<string, number>;
}

function businessToolSource(state: BusinessToolLoading, name: string): string {
  const server = parseMCPToolKey(name)?.serverName;
  if (server) return server;
  for (const [sourceId, source] of state.sources ?? [])
    if (source.toolKeys.has(name)) return sourceId;
  return 'default';
}

/** Provider names use registered aliases only; raw names never imply a server. */
export function resolveBusinessToolName(
  state: BusinessToolLoading | undefined,
  name: string,
): string {
  return state?.callableToCanonical?.get(name) ?? name;
}

export function businessCallableName(state: BusinessToolLoading, name: string): string {
  return state.canonicalToCallable?.get(name) ?? name;
}

/** Rebuilds the execution view from the latest model registry without changing tool identity. */
export function canonicalBusinessToolRegistry(
  state: BusinessToolLoading | undefined,
  registry: LCToolRegistry | undefined,
): LCToolRegistry | undefined {
  if (!state?.callableToCanonical?.size) return registry;
  return new Map(
    [...(registry ?? [])].map(([name, definition]) => {
      const canonical = resolveBusinessToolName(state, name);
      return [canonical, canonical === name ? definition : { ...definition, name: canonical }];
    }),
  );
}

/** Keeps programmatic aliases on the same executable and rechecks canonical E/F at lookup. */
export function businessToolExecutionMap<T>(
  state: BusinessToolLoading | undefined,
  tools: ReadonlyMap<string, T>,
): Map<string, T> {
  const result = new Map(tools);
  for (const [alias, canonical] of state?.callableToCanonical ?? []) {
    const tool = tools.get(canonical);
    if (tool !== undefined && state && isBusinessToolLoaded(state, canonical))
      result.set(alias, tool);
  }
  const get = result.get.bind(result);
  result.get = (name: string) => {
    const canonical = resolveBusinessToolName(state, name);
    if (state && parseMCPToolKey(canonical) && !isBusinessToolLoaded(state, canonical))
      return undefined;
    return get(name);
  };
  return result;
}

/** Applies the installed OpenAI-compatible adapters' documented function-name contract. */
export function applyBusinessToolNames(
  state: BusinessToolLoading | undefined,
  definitions: LCTool[],
  provider: string,
  existingRegistry?: LCToolRegistry,
): { definitions: LCTool[]; registry?: LCToolRegistry; state?: BusinessToolLoading } {
  if (!['openAI', 'azureOpenAI', 'deepseek'].includes(provider))
    return { definitions, registry: state?.registry ?? existingRegistry, state };
  if (!state) {
    const business = definitions.filter((def) => parseMCPToolKey(def.name));
    if (!business.some((def) => !/^[a-zA-Z0-9_-]{1,64}$/.test(def.name)))
      return { definitions, registry: existingRegistry };
    const upperBound = new Set(business.map((def) => def.name));
    const canonicalRegistry: LCToolRegistry = new Map(
      [...(existingRegistry ?? [])].filter(
        ([name]) => !parseMCPToolKey(name) || upperBound.has(name),
      ),
    );
    for (const definition of definitions) canonicalRegistry.set(definition.name, definition);
    const bound = business.filter((def) => !def.defer_loading).map((def) => def.name);
    state = {
      mode: business.some((def) => def.defer_loading) ? 'deferred' : 'direct',
      reason: 'DIRECT_MCP_PROVIDER_NAMES',
      upperBound,
      loaded: new Set(bound),
      prepared: new Set(bound),
      registry: canonicalRegistry,
      inputRecovery: new Map(),
      pausedTools: new Set(),
    };
  }
  const canonicalToCallable = new Map<string, string>();
  const callableToCanonical = new Map<string, string>();
  const reserved = new Set(state.registry.keys());
  for (const name of state.upperBound) {
    if (/^[a-zA-Z0-9_-]{1,64}$/.test(name)) continue;
    const raw = parseMCPToolKey(name)?.toolName ?? 'tool';
    const alias = `mcp_${raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 26)}_${createHash('sha256').update(name).digest('hex').slice(0, 32)}`;
    if (reserved.has(alias) || callableToCanonical.has(alias))
      throw new Error('TOOL_ALIAS_COLLISION');
    canonicalToCallable.set(name, alias);
    callableToCanonical.set(alias, name);
  }
  state.canonicalToCallable = canonicalToCallable;
  state.callableToCanonical = callableToCanonical;
  const registry: LCToolRegistry = new Map();
  for (const [name, def] of state.registry) {
    const callable = businessCallableName(state, name);
    registry.set(callable, callable === name ? def : { ...def, name: callable });
  }
  state.modelRegistry = registry;
  return {
    definitions: definitions.map(
      (def) => registry.get(businessCallableName(state, def.name)) ?? def,
    ),
    registry,
    state,
  };
}

export interface BusinessToolInputIssue {
  path: string;
  code: string;
  expected?: string;
  message: string;
}

export interface BusinessToolInputRecoveryEntry {
  invalidSignatures: Set<string>;
  handledToolCallIds: Map<string, BusinessToolInputFailure>;
  failureCount: number;
  paused: boolean;
}

export interface BusinessToolInputFailure {
  kind: 'CORRECTABLE' | 'PAUSED';
  reason: 'FIRST_INVALID_INPUT' | 'PARAMETERS_UNCHANGED' | 'CORRECTION_STILL_INVALID';
  failureCount: number;
  repeated: boolean;
  paused: boolean;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableValue(item)]),
  );
}

function inputSignature(value: unknown): string {
  const serialized = JSON.stringify(stableValue(value)) ?? String(value);
  return createHash('sha256').update(serialized).digest('hex');
}

function recoveryKey(state: BusinessToolLoading, toolName: string): string {
  toolName = resolveBusinessToolName(state, toolName);
  const schema = state.registry.get(toolName)?.parameters ?? {};
  return `${toolName}:${inputSignature(schema)}`;
}

function pauseBusinessTool(state: BusinessToolLoading, toolName: string): void {
  toolName = resolveBusinessToolName(state, toolName);
  state.pausedTools.add(toolName);
  const definition = state.registry.get(toolName);
  if (!definition) return;
  definition.allowed_callers = (definition.allowed_callers ?? ['direct']).filter(
    (caller) => caller !== 'direct',
  );
  definition.defer_loading = true;
  const modelDefinition = state.modelRegistry?.get(businessCallableName(state, toolName));
  if (modelDefinition) {
    modelDefinition.allowed_callers = definition.allowed_callers;
    modelDefinition.defer_loading = true;
  }
}

/** Returns the request-local stop decision before another SDK validation or remote dispatch. */
export function getBusinessToolExecutionBlock(
  state: BusinessToolLoading | undefined,
  toolName: string,
): BusinessToolInputFailure | undefined {
  toolName = resolveBusinessToolName(state, toolName);
  if (!state?.upperBound.has(toolName) || !state.pausedTools.has(toolName)) return undefined;
  const entry = state.inputRecovery.get(recoveryKey(state, toolName));
  return {
    kind: 'PAUSED',
    reason:
      entry?.invalidSignatures.size === 1 ? 'PARAMETERS_UNCHANGED' : 'CORRECTION_STILL_INVALID',
    failureCount: entry?.failureCount ?? 2,
    repeated: true,
    paused: true,
  };
}

/**
 * Records one deterministic SDK input-validation event. The first failure gets one correction;
 * any second invalid submission for the same tool contract pauses that tool for this request.
 */
export function recordBusinessToolInputFailure({
  state,
  toolName,
  toolCallId,
  args,
}: {
  state: BusinessToolLoading;
  toolName: string;
  toolCallId: string;
  args: unknown;
}): BusinessToolInputFailure {
  const key = recoveryKey(state, toolName);
  let entry = state.inputRecovery.get(key);
  if (!entry) {
    entry = {
      invalidSignatures: new Set(),
      handledToolCallIds: new Map(),
      failureCount: 0,
      paused: false,
    };
    state.inputRecovery.set(key, entry);
  }
  const handled = entry.handledToolCallIds.get(toolCallId);
  if (handled) return handled;

  const signature = inputSignature(args);
  const repeated = entry.invalidSignatures.has(signature);
  entry.invalidSignatures.add(signature);
  entry.failureCount += 1;
  const failure: BusinessToolInputFailure =
    entry.failureCount === 1
      ? {
          kind: 'CORRECTABLE',
          reason: 'FIRST_INVALID_INPUT',
          failureCount: 1,
          repeated: false,
          paused: false,
        }
      : {
          kind: 'PAUSED',
          reason: repeated ? 'PARAMETERS_UNCHANGED' : 'CORRECTION_STILL_INVALID',
          failureCount: entry.failureCount,
          repeated,
          paused: true,
        };
  entry.paused = failure.paused;
  entry.handledToolCallIds.set(toolCallId, failure);
  if (failure.paused) pauseBusinessTool(state, toolName);
  return failure;
}

/** A valid corrected invocation consumes the one recovery opportunity and clears prior failures. */
export function recordBusinessToolInputSuccess(
  state: BusinessToolLoading | undefined,
  toolName: string,
): boolean {
  toolName = resolveBusinessToolName(state, toolName);
  if (!state?.upperBound.has(toolName)) return false;
  const key = recoveryKey(state, toolName);
  const recovered = state.inputRecovery.has(key) && !state.pausedTools.has(toolName);
  if (recovered) state.inputRecovery.delete(key);
  return recovered;
}

export type BusinessToolExecutionDenialReason =
  | typeof RUNTIME_AUTHORIZATION_DENIED_REASON
  | 'SCHEMA_NOT_LOADED'
  | 'SCHEMA_RECOVERY_EXHAUSTED'
  | 'NO_ACTIVE_ORCHESTRATION'
  | 'OUTSIDE_CURRENT_SCOPE';

export type BusinessToolExecutionDenial = Readonly<{
  reason: BusinessToolExecutionDenialReason;
}>;

export const RUNTIME_AUTHORIZATION_DENIED_TOOL_MESSAGE: string =
  '当前账号没有该业务工具的运行权限。重新搜索、修改参数或重复调用不能解决。请说明该部分未完成；其他获权能力仍可按用户需求使用。';

export function getBusinessToolExecutionDenial(
  state: BusinessToolLoading | undefined,
  name: string,
): BusinessToolExecutionDenial | undefined {
  name = resolveBusinessToolName(state, name);
  if (!state || (!parseMCPToolKey(name) && !state.independentTools?.has(name))) return undefined;
  if (state.upperBound.has(name)) {
    if (state.loaded.has(name)) return undefined;
    if ((state.schemaRecovery?.get(name) ?? 0) > 2) return { reason: 'SCHEMA_RECOVERY_EXHAUSTED' };
    return { reason: 'SCHEMA_NOT_LOADED' };
  }
  const rejection =
    state.toolRejections instanceof Map ? state.toolRejections.get(name) : undefined;
  if (rejection?.reason === RUNTIME_AUTHORIZATION_DENIED_REASON) {
    return { reason: RUNTIME_AUTHORIZATION_DENIED_REASON };
  }
  return {
    reason:
      state.planReason === 'NO_ACTIVE_SOURCE' ? 'NO_ACTIVE_ORCHESTRATION' : 'OUTSIDE_CURRENT_SCOPE',
  };
}

/** Two preparation attempts per tool; each still requires a later model binding. */
export function recoverBusinessToolSchema(
  state: BusinessToolLoading,
  name: string,
): BusinessToolExecutionDenial {
  name = resolveBusinessToolName(state, name);
  const denial = getBusinessToolExecutionDenial(state, name);
  if (denial?.reason !== 'SCHEMA_NOT_LOADED') return denial ?? { reason: 'SCHEMA_NOT_LOADED' };
  const failures = (state.schemaRecovery ??= new Map());
  const count = (failures.get(name) ?? 0) + 1;
  failures.set(name, count);
  if (count > 2) {
    state.prepared.delete(name);
    state.pausedTools.add(name);
    return { reason: 'SCHEMA_RECOVERY_EXHAUSTED' };
  }
  prepareBusinessToolSchemas(state, [name]);
  return denial;
}

export function businessToolDenialSummary(denial: BusinessToolExecutionDenial): string {
  if (denial.reason === 'SCHEMA_NOT_LOADED')
    return '当前模型轮次尚未绑定工具参数定义；未执行上游调用，等待下一轮加载';
  if (denial.reason === 'SCHEMA_RECOVERY_EXHAUSTED')
    return '工具定义加载恢复次数已用尽；本轮暂停该工具，未执行上游调用';
  if (denial.reason === 'NO_ACTIVE_ORCHESTRATION')
    return '本轮未启用业务编排方案，该业务工具未绑定；未执行上游调用';
  if (denial.reason === 'OUTSIDE_CURRENT_SCOPE')
    return '该工具不在本轮已确认的可用范围内；未执行上游调用';
  return '当前账号没有该业务工具的运行权限；未执行上游调用';
}

export function formatBusinessToolExecutionDenial(input: {
  name: string;
  denial: BusinessToolExecutionDenial;
}): string {
  if (input.denial.reason === RUNTIME_AUTHORIZATION_DENIED_REASON) {
    return JSON.stringify({
      errorType: 'TOOL_UNAVAILABLE',
      tool: input.name,
      reason: RUNTIME_AUTHORIZATION_DENIED_REASON,
      retryAllowed: false,
      remoteDispatched: false,
      message: RUNTIME_AUTHORIZATION_DENIED_TOOL_MESSAGE,
      next: 'Do not search for, load, or retry this tool. State that this part could not be completed because of missing execution authorization. Other authorized tools remain available.',
    });
  }
  if (
    input.denial.reason === 'NO_ACTIVE_ORCHESTRATION' ||
    input.denial.reason === 'OUTSIDE_CURRENT_SCOPE'
  )
    return JSON.stringify({
      errorType: 'TOOL_UNAVAILABLE',
      tool: input.name,
      reason: input.denial.reason,
      retryAllowed: false,
      remoteDispatched: false,
      message: businessToolDenialSummary(input.denial),
      next: 'Do not retry, search for, or load this out-of-scope tool in this turn. The skill/execute_skill tools load native skills or personal plugins; they cannot activate LoreHelm orchestration plans or grant business tools. Do not describe this scope decision as missing account authorization. Explain missing evidence accurately; historical alarm text is not a verified complete current rule or configuration.',
    });
  if (input.denial.reason === 'SCHEMA_RECOVERY_EXHAUSTED')
    return JSON.stringify({
      errorType: 'TOOL_UNAVAILABLE',
      tool: input.name,
      reason: input.denial.reason,
      retryAllowed: false,
      remoteDispatched: false,
      message:
        'Schema recovery attempts exhausted. This tool is paused for this request; do not search for or retry it. Preserve other successful tools and explain this missing result.',
    });
  return JSON.stringify({
    errorType: 'TOOL_UNAVAILABLE',
    tool: input.name,
    reason: 'SCHEMA_NOT_LOADED',
    retryAllowed: true,
    remoteDispatched: false,
    message:
      'This call was not executed because the tool schema was not bound to this model turn. Its authorized schema is being prepared for the next model turn. Use the newly bound schema before issuing a new call.',
    next: 'On the next model turn, use the tool only if its exact schema is available. Otherwise use tool_search. Do not repeat this unbound call or treat it as a permission denial.',
  });
}

export function businessToolOptions(
  plan: CapabilityRuntimePlan | undefined,
  options: AgentToolOptions = {},
): AgentToolOptions {
  if (!plan || plan.status === 'BYPASS') return options;
  const result = { ...options };
  for (const name of plan.effectiveToolKeys) {
    result[name] = { ...options[name], defer_loading: plan.effectiveToolKeys.length > 3 };
  }
  return result;
}

/** Applies a request-local view after the existing authorized definition loader. */
export function prepareBusinessToolLoading({
  auditScope,
  plan,
  definitions,
  registry,
  hasDeferredTools,
  independentTools = new Set<string>(),
  independentSources = new Map(),
}: {
  independentTools?: ReadonlySet<string>;
  independentSources?: Map<string, { displayName: string; toolKeys: ReadonlySet<string> }>;
  auditScope?: object;
  plan?: CapabilityRuntimePlan;
  definitions: LCTool[];
  registry?: LCToolRegistry;
  hasDeferredTools: boolean;
}): {
  definitions: LCTool[];
  registry?: LCToolRegistry;
  state?: BusinessToolLoading;
  hasDeferredTools: boolean;
} {
  if ((!plan || plan.status === 'BYPASS') && !independentTools.size) {
    logger.debug('[BusinessSkillLoading] mode=compatibility reason=E_NOT_APPLIED');
    return { definitions, registry, hasDeferredTools };
  }
  const businessKeys =
    plan && plan.status !== 'BYPASS'
      ? plan.effectiveToolKeys
      : definitions.filter((def) => parseMCPToolKey(def.name)).map((def) => def.name);
  const upperBound = new Set([...businessKeys, ...independentTools]);
  const permitted = (name: string) => !parseMCPToolKey(name) || upperBound.has(name);
  const scoped = definitions.filter((def) => permitted(def.name) && def.name !== SEARCH);
  const business = scoped.filter((def) => upperBound.has(def.name));
  const bytes = Buffer.byteLength(JSON.stringify(business));
  const programmatic = business.some((def) => def.allowed_callers?.includes('code_execution'));
  const runtimeSupported =
    typeof createToolSearch === 'function' &&
    typeof StandardGraph?.prototype?.createCallModel === 'function' &&
    ToolSearchToolDefinition?.schema != null;
  const deferred =
    runtimeSupported &&
    (independentTools.size > 0 || (business.length > 3 && bytes > 4096 && !programmatic));
  let reason = 'SCHEMA_BELOW_THRESHOLD';
  if (business.length <= 3) reason = 'SMALL_TOOL_SET';
  if (business.length === 0) reason = 'NO_EFFECTIVE_TOOLS';
  if (programmatic) reason = 'PROGRAMMATIC_COMPATIBILITY';
  if (business.length > 3 && !runtimeSupported) reason = 'RUNTIME_UNSUPPORTED';
  if (deferred) reason = 'DEFERRED';
  const state: BusinessToolLoading = {
    auditScope,
    mode: deferred ? 'deferred' : 'direct',
    reason,
    planReason: plan?.reason,
    independentTools,
    upperBound,
    loaded: new Set(),
    prepared: new Set(),
    registry: new Map(),
    sources: new Map(
      sourceAvailability(plan).map((source) => [
        source.sourceId,
        {
          displayName: source.displayName,
          toolKeys: new Set(
            source.toolKeys ??
              (plan?.coverage ?? [])
                .filter((row) => sourceReference(row.requirement.key) === source.sourceId)
                .flatMap((row) => row.toolKeys)
                .filter((name) => upperBound.has(name)),
          ),
        },
      ]),
    ),
    searchFailures: new Map(),
    inputRecovery: new Map(),
    pausedTools: new Set(),
    toolRejections: new Map(Object.entries(plan?.diagnostics?.toolRejections ?? {})),
  };
  for (const [id, source] of independentSources) state.sources!.set(id, source);
  for (const [name, def] of registry ?? []) {
    if (permitted(name) && name !== SEARCH) state.registry.set(name, { ...def });
  }
  const result = scoped.map((def) => {
    const copy = { ...def };
    if (upperBound.has(copy.name)) {
      copy.defer_loading = deferred;
      if (!deferred) {
        state.loaded.add(copy.name);
        state.prepared.add(copy.name);
      }
    }
    state.registry.set(copy.name, copy);
    return copy;
  });
  const needsSearch = result.some((def) => def.defer_loading);
  if (needsSearch) {
    /** SDK JsonSchemaType omits valid JSON Schema keywords such as oneOf and minimum. */
    const parameters: object = {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          maxLength: 200,
          description: 'Specific next-step name or purpose. Chinese and English supported.',
        },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 2,
          default: 2,
          description:
            'Maximum matching schemas per MCP Server, not a shared quota across Servers.',
        },
        source_ids: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 20,
          description: 'Exact sourceId references from Runtime Source Availability.',
        },
        mcp_server: {
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          description: 'Legacy exact filter only. Prefer source_ids.',
        },
      },
      required: ['query'],
    };
    const helper: LCTool = {
      name: SEARCH,
      description:
        "Find tools for the specific next step using a short name or purpose, in Chinese or English. Filter with source_ids from Runtime Source Availability. Up to two relevant schemas are discovered per MCP Server so one Server cannot consume another Server's quota. Discovery never invokes MCP tools. Newly discovered tools can only be called on the NEXT model turn after their full schemas are bound. Do not emit a search and an unbound tool call together. Already bound tools may run concurrently. Use already loaded tools when sufficient. A failed source does not prevent discovering other relevant sources for unfinished targets. A search miss is not source absence or authorization denial.",
      parameters: parameters as LCTool['parameters'],
      allowed_callers: ['direct'],
    };
    result.push(helper);
    state.registry.set(SEARCH, helper);
  }
  logger.info(
    `[BusinessSkillLoading] ${JSON.stringify({
      stage: 'PREPARED',
      mode: state.mode,
      reason: state.reason,
      candidateCount: upperBound.size,
      initialSchemaCount: state.loaded.size,
      loadedCount: state.loaded.size,
      pendingCount: upperBound.size - state.loaded.size,
      internalSearchCount: Number(needsSearch),
    })}`,
  );
  return { definitions: result, registry: state.registry, state, hasDeferredTools: needsSearch };
}

/** Validates the whole discovery result before committing any request-local schema. */
export function prepareBusinessToolSchemas(
  state: BusinessToolLoading,
  names: readonly string[],
): number {
  const unique = [...new Set(names.map((name) => resolveBusinessToolName(state, name)))];
  for (const name of unique) {
    const definition = state.registry.get(name);
    if (
      !state.upperBound.has(name) ||
      state.pausedTools.has(name) ||
      !definition ||
      definition.name !== name ||
      !definition.parameters ||
      typeof definition.parameters !== 'object'
    )
      throw new Error('SCHEMA_NOT_AVAILABLE');
  }
  const before = state.prepared.size;
  for (const name of unique) state.prepared.add(name);
  recordCloudSchemas(state.auditScope, unique, 'SCHEMA_PREPARED');
  return state.prepared.size - before;
}

/** Installs a request-local gate on the SDK's actual model-binding boundary. */
export function bindBusinessToolLoading<T extends readonly unknown[] | undefined>(
  state: BusinessToolLoading,
  context: {
    discoveredToolNames: Set<string>;
    markToolsAsDiscovered: (names: string[]) => boolean;
    getToolsForBinding: () => T;
    markTokensStale: () => void;
  },
): void {
  const bind = context.getToolsForBinding.bind(context);
  const startModelCall = context.markTokensStale.bind(context);
  let bindingNames: string[] = [];
  context.getToolsForBinding = () => {
    for (const name of context.discoveredToolNames) {
      const canonical = resolveBusinessToolName(state, name);
      if (
        state.upperBound.has(canonical) &&
        (!state.prepared.has(canonical) || state.pausedTools.has(canonical))
      )
        context.discoveredToolNames.delete(name);
    }
    context.markToolsAsDiscovered(
      [...state.prepared]
        .filter((name) => !state.pausedTools.has(name))
        .map((name) => businessCallableName(state, name)),
    );
    const tools = bind();
    bindingNames = [];
    for (const tool of tools ?? []) {
      if (!tool || typeof tool !== 'object' || !('name' in tool) || typeof tool.name !== 'string')
        continue;
      const canonical = resolveBusinessToolName(state, tool.name);
      if (
        state.upperBound.has(canonical) &&
        state.prepared.has(canonical) &&
        !state.pausedTools.has(canonical)
      )
        bindingNames.push(canonical);
    }
    return tools;
  };
  /** SDK also reads tools for token diagnostics. Only its pre-invoke marker commits execution readiness. */
  context.markTokensStale = () => {
    startModelCall();
    state.loaded.clear();
    for (const name of bindingNames) state.loaded.add(name);
    recordCloudSchemas(state.auditScope, bindingNames, 'SCHEMA_BOUND');
    logger.debug('[BusinessSkillLoading]', {
      stage: 'MODEL_SCHEMAS_BOUND',
      loadedCount: state.loaded.size,
      pendingCount: state.upperBound.size - state.loaded.size,
    });
  };
}

export function isBusinessToolLoaded(state: BusinessToolLoading, name: string): boolean {
  name = resolveBusinessToolName(state, name);
  if (name === SEARCH || name === 'run_tools_with_bash' || name === 'run_tools_with_code') {
    return state.registry.has(name);
  }
  if (!parseMCPToolKey(name) && !state.independentTools?.has(name)) return true;
  const allowed = state.upperBound.has(name) && state.loaded.has(name);
  if (!allowed) {
    let reason = 'OUTSIDE_E';
    if (state.upperBound.has(name)) reason = 'SCHEMA_NOT_LOADED';
    else if (state.toolRejections?.get(name)?.reason === RUNTIME_AUTHORIZATION_DENIED_REASON) {
      reason = RUNTIME_AUTHORIZATION_DENIED_REASON;
    }
    logger.info(
      `[BusinessSkillLoading] ${JSON.stringify({
        stage: 'EXECUTION_REJECTED',
        reason,
      })}`,
    );
  }
  return allowed;
}

/** Native BM25 and native discovery artifacts, with a bounded request-only metadata view. */
export function createBusinessToolSearch(
  state: BusinessToolLoading,
  options: { initial?: boolean; signal?: AbortSignal } = {},
): ReturnType<typeof createToolSearch> {
  const view: LCToolRegistry = new Map();
  for (const [name, def] of state.registry) {
    if (!state.upperBound.has(name) || !def.defer_loading || state.pausedTools.has(name)) continue;
    const shortName = parseMCPToolKey(name)?.toolName ?? name;
    view.set(name, {
      name,
      description: searchText(
        [
          shortName,
          def.description?.slice(0, 2048) ?? '',
          def.parameters?.description?.slice(0, 512) ?? '',
          ...Object.entries(def.parameters?.properties ?? {})
            .slice(0, 32)
            .map(([key, schema]) => `${key} ${schema.description?.slice(0, 256) ?? ''}`),
        ].join(' '),
      ),
      defer_loading: true,
    });
  }
  const search = createToolSearch({ mode: 'local', toolRegistry: view });
  search.description = state.registry.get(SEARCH)?.description ?? 'Search available tools.';
  search.schema = z.object({
    query: z.string().max(200),
    source_ids: z.array(z.string()).min(1).max(20).optional(),
    mcp_server: z.union([z.string(), z.array(z.string()).min(1).max(20)]).optional(),
    max_results: z.number().int().min(1).max(2).optional(),
  });
  const invoke = search.func.bind(search);
  search.func = async (input, manager, config) => {
    const signal = options.signal ?? config?.signal;
    signal?.throwIfAborted();
    const started = Date.now();
    const searchRequestId = (state.searchRequestCount = (state.searchRequestCount ?? 0) + 1);
    const callId = (config as { toolCall?: { id?: string } } | undefined)?.toolCall?.id;
    const auditId = auditEvent(state.auditScope, {
      id: typeof callId === 'string' ? `search:${callId}` : undefined,
      toolCallId: typeof callId === 'string' ? callId : undefined,
      type: 'SEARCH',
      status: 'RUNNING',
      title: 'Tool Search / Discovery',
      shortSummary: '正在授权候选工具池中检索',
      facts: [
        {
          key: 'query',
          value: typeof input.query === 'string' ? auditText(input.query) : '未提供有效查询',
        },
        { key: 'publicCandidateCount', value: state.independentTools?.size ?? 0 },
        {
          key: 'businessCandidateCount',
          value: state.upperBound.size - (state.independentTools?.size ?? 0),
        },
      ],
    });
    const failureKey = inputSignature(input);
    const failures = (state.searchFailures ??= new Map());
    const fail = (code: string) => {
      auditEvent(state.auditScope, {
        id: auditId,
        type: 'SEARCH',
        status: 'BLOCKED',
        title: 'Tool Search / Discovery',
        shortSummary: '本次工具检索没有执行或未完成',
        durationMs: Date.now() - started,
        facts: [{ key: 'reason', value: code }],
        responsibilityHint: 'LOREHELM_RUNTIME',
      });
      const count = (failures.get(failureKey) ?? 0) + 1;
      failures.set(failureKey, count);
      if (count >= 3) code = 'SEARCH_RECOVERY_EXHAUSTED';
      logger.info('[BusinessSkillLoading]', {
        stage: 'SEARCH_REJECTED',
        searchRequestId,
        code,
        candidateCount: state.upperBound.size,
        elapsedMs: Date.now() - started,
      });
      return [
        JSON.stringify({
          code,
          found: 0,
          tool_references: [],
          retryAllowed: code !== 'SEARCH_RECOVERY_EXHAUSTED',
          legalSources: [...(state.sources ?? [])].map(([sourceId, source]) => ({
            sourceId,
            displayName: source.displayName,
          })),
        }),
        { tool_references: [] },
      ];
    };
    try {
      const params = input as {
        query?: string;
        max_results?: number;
        source_ids?: string[];
        mcp_server?: string | string[];
      };
      if ((failures.get(failureKey) ?? 0) >= 3) return fail('SEARCH_RECOVERY_EXHAUSTED');
      if ((state.searchNoProgress?.get(failureKey) ?? 0) >= 2)
        return fail('SEARCH_RECOVERY_EXHAUSTED');
      const query = params.query?.trim() ?? '';
      if (!query || !searchText(query)) return fail('INVALID_QUERY');
      if (!state.upperBound.size) return fail('NO_EFFECTIVE_TOOLS');
      let filter: Set<string> | undefined;
      const refs = params.source_ids;
      if (refs !== undefined) {
        if (!Array.isArray(refs) || !refs.length || refs.length > 20)
          return fail('INVALID_SOURCE_REF');
        filter = new Set();
        for (const ref of refs) {
          const source = state.sources?.get(ref);
          if (!source) return fail('INVALID_SOURCE_REF');
          for (const name of source.toolKeys) filter.add(name);
        }
      }
      if (params.mcp_server !== undefined) {
        const legacy =
          typeof params.mcp_server === 'string' ? [params.mcp_server] : params.mcp_server;
        if (!Array.isArray(legacy) || !legacy.length || legacy.length > 20)
          return fail('INVALID_SOURCE_REF');
        const allowed = new Set<string>();
        for (const ref of legacy) {
          const source = state.sources?.get(ref);
          if (source) {
            for (const name of source.toolKeys) allowed.add(name);
            continue;
          }
          const serverTools = [...state.upperBound].filter(
            (name) => parseMCPToolKey(name)?.serverName === ref,
          );
          if (serverTools.length) {
            for (const name of serverTools) allowed.add(name);
            continue;
          }
          const labels = [...(state.sources ?? []).values()].filter(
            (entry) => entry.displayName === ref,
          );
          if (labels.length > 1) return fail('AMBIGUOUS_SOURCE');
          if (!labels.length) return fail('INVALID_SOURCE_REF');
          for (const name of labels[0].toolKeys) allowed.add(name);
        }
        filter = filter ? new Set([...filter].filter((name) => allowed.has(name))) : allowed;
      }
      const exactDenied =
        parseMCPToolKey(query) &&
        state.toolRejections?.get(query)?.reason === RUNTIME_AUTHORIZATION_DENIED_REASON;
      if (exactDenied) {
        auditEvent(state.auditScope, {
          id: auditId,
          type: 'SEARCH',
          status: 'BLOCKED',
          title: 'Tool Search / Discovery',
          shortSummary: '指定工具因权限限制未进入检索结果',
          durationMs: Date.now() - started,
          facts: [{ key: 'reason', value: RUNTIME_AUTHORIZATION_DENIED_REASON }],
          responsibilityHint: 'AUTHZ',
        });
        return [
          formatBusinessToolExecutionDenial({
            name: query,
            denial: { reason: RUNTIME_AUTHORIZATION_DENIED_REASON },
          }),
          { tool_references: [] },
        ];
      }
      const activeView: LCToolRegistry = new Map(
        [...view].filter(([name]) => !state.pausedTools.has(name) && (!filter || filter.has(name))),
      );
      const resolvedQuery = resolveBusinessToolName(state, query);
      const canonical = activeView.has(resolvedQuery) ? [resolvedQuery] : [];
      const raw = canonical.length
        ? []
        : [...activeView.keys()].filter((name) => parseMCPToolKey(name)?.toolName === query);
      let branch = 'LEXICAL';
      if (raw.length) branch = 'RAW_EXACT';
      if (canonical.length) branch = 'CANONICAL_EXACT';
      const exact = canonical.length ? canonical : raw;
      if (raw.length > 1) {
        auditEvent(state.auditScope, {
          id: auditId,
          type: 'SEARCH',
          status: 'UNVERIFIED',
          title: 'Tool Search / Discovery',
          shortSummary: '同名工具存在歧义，尚未选择或执行',
          durationMs: Date.now() - started,
          facts: [{ key: 'reason', value: 'AMBIGUOUS_TOOL' }],
          responsibilityHint: 'LOREHELM_RUNTIME',
        });
        return [
          JSON.stringify({
            code: 'AMBIGUOUS_TOOL',
            candidates: raw.map((name) => ({
              name: businessCallableName(state, name),
              sourceIds: [...(state.sources ?? [])]
                .filter(([, source]) => source.toolKeys.has(name))
                .map(([id]) => id),
            })),
          }),
          { tool_references: [] },
        ];
      }
      const searchExecutionId = (state.searchExecutionCount =
        (state.searchExecutionCount ?? 0) + 1);
      let references: { tool_name: string }[] = exact.map((tool_name) => ({ tool_name }));
      if (!exact.length && activeView.size) {
        const groups = new Map<string, LCToolRegistry>();
        for (const [name, definition] of activeView) {
          const source = businessToolSource(state, name);
          const group = groups.get(source) ?? new Map();
          group.set(name, definition);
          groups.set(source, group);
        }
        references = [];
        for (const group of groups.values()) {
          const pending = new Map([...group].filter(([name]) => !state.prepared.has(name)));
          const find = (toolRegistry: LCToolRegistry): ReturnType<typeof invoke> => {
            const discoveryConfig = { ...config, toolCall: { toolRegistry, onlyDeferred: true } };
            return invoke(
              {
                query: searchText(query),
                fields: ['description'],
                max_results: Math.min(2, Math.max(1, params.max_results ?? 2)),
              },
              manager,
              discoveryConfig,
            );
          };
          let result = await find(pending.size ? pending : group);
          const found = (result as [string, { tool_references?: { tool_name: string }[] }])[1];
          if (pending.size && pending.size < group.size && !found.tool_references?.length)
            result = await find(group);
          references.push(
            ...((result as [string, { tool_references?: { tool_name: string }[] }])[1]
              .tool_references ?? []),
          );
        }
      }
      if (
        references.some(
          (ref) => !state.upperBound.has(ref.tool_name) || !activeView.has(ref.tool_name),
        )
      )
        throw new Error('OUTSIDE_E');
      signal?.throwIfAborted();
      if (options.initial) references = initialSchemaReferences(state, references);
      recordCloudSearch(
        state.auditScope,
        [...activeView.keys()],
        references.map((ref) => ref.tool_name),
        branch,
        auditId ?? `${searchRequestId}:${searchExecutionId}`,
        query,
      );
      const newlyPreparedCount = prepareBusinessToolSchemas(
        state,
        references.map((ref) => ref.tool_name),
      );
      const noProgress = (state.searchNoProgress ??= new Map());
      if (references.length)
        noProgress.set(failureKey, newlyPreparedCount ? 0 : (noProgress.get(failureKey) ?? 0) + 1);
      logger.info(
        `[BusinessSkillLoading] ${JSON.stringify({
          stage: 'SEARCH_COMPLETED',
          searchRequestCount: searchRequestId,
          searchExecutionCount: searchExecutionId,
          queryLength: query.length,
          sourceCount: refs?.length ?? 0,
          legacyFilter: params.mcp_server !== undefined,
          candidateCount: state.upperBound.size,
          filteredCount: activeView.size,
          branch,
          initial: options.initial === true,
          hitCount: references.length,
          newlyPreparedCount,
          preparedCount: state.prepared.size,
          loadedCount: state.loaded.size,
          elapsedMs: Date.now() - started,
        })}`,
      );
      const tools = references.map(({ tool_name }) => ({
        name: businessCallableName(state, tool_name),
        rawName: parseMCPToolKey(tool_name)?.toolName,
        sourceIds: [...(state.sources ?? [])]
          .filter(([, source]) => source.toolKeys.has(tool_name))
          .map(([id]) => id),
        loaded: state.loaded.has(tool_name),
        snippet: state.registry.get(tool_name)?.description?.slice(0, 240) ?? '',
      }));
      const misses = tools.length ? 0 : (failures.get(failureKey) ?? 0) + 1;
      if (misses) failures.set(failureKey, misses);
      const code = misses >= 3 ? 'SEARCH_RECOVERY_EXHAUSTED' : 'NO_MATCH';
      auditEvent(state.auditScope, {
        id: auditId,
        type: 'SEARCH',
        status: tools.length ? 'DISCOVERED' : 'SKIPPED',
        title: 'Tool Search / Discovery',
        shortSummary: tools.length
          ? `找到 ${tools.length} 个候选；此步骤没有调用这些工具`
          : '没有匹配的候选工具；不等同于上游没有能力',
        durationMs: Date.now() - started,
        facts: [
          { key: 'query', value: auditText(query) },
          { key: 'searchBranch', value: branch },
          { key: 'newlyPreparedCount', value: newlyPreparedCount },
          {
            key: 'publicCandidateCount',
            value: [...activeView.keys()].filter((name) => state.independentTools?.has(name))
              .length,
          },
          {
            key: 'businessCandidateCount',
            value: [...activeView.keys()].filter((name) => !state.independentTools?.has(name))
              .length,
          },
        ],
        entities: references.map(({ tool_name }) => ({
          kind: 'TOOL',
          id: tool_name,
          name: parseMCPToolKey(tool_name)?.toolName ?? tool_name,
        })),
        responsibilityHint: 'LOREHELM_RUNTIME',
      });
      return [
        JSON.stringify({
          code: tools.length ? 'FOUND' : code,
          retryAllowed: tools.length ? newlyPreparedCount > 0 : misses < 3,
          found: tools.length,
          tools,
          newlyPrepared: newlyPreparedCount,
          binding: tools.length ? 'NEXT_MODEL_TURN' : 'UNCHANGED',
          searchMiss: !tools.length,
          availabilityChanged: false,
          ...(!tools.length
            ? {
                meaning:
                  'Search terms did not match candidate tools; this is not evidence of source absence or authorization denial. Refine search within the authorized pool. Runtime Source Availability remains authoritative.',
              }
            : {}),
        }),
        {
          tool_references: references.map(({ tool_name }) => ({
            tool_name: businessCallableName(state, tool_name),
          })),
        },
      ];
    } catch {
      signal?.throwIfAborted();
      return fail('LOCAL_SEARCH_FAILED_CLOSED');
    }
  };
  return search;
}

/** History supplies identities only; schemas and authorization always come from this request. */
export function restoreBusinessToolSchemas(
  state: BusinessToolLoading | undefined,
  messages: readonly BaseMessage[],
  options: { isSubagent?: boolean; signal?: AbortSignal } = {},
): number {
  options.signal?.throwIfAborted();
  if (!state || state.mode !== 'deferred' || options.isSubagent) return 0;
  const pending = new Map<string, string>();
  const recent = new Set<string>();
  for (const message of messages.slice(-80)) {
    const type = message._getType();
    if (type === 'ai') {
      pending.clear();
      for (const call of (message as { tool_calls?: { id?: string; name: string }[] }).tool_calls ??
        [])
        if (call.id) pending.set(call.id, call.name);
      if (Array.isArray(message.content))
        for (const block of message.content)
          if (
            block.type === 'tool_use' &&
            typeof block.id === 'string' &&
            typeof block.name === 'string'
          )
            pending.set(block.id, block.name);
      continue;
    }
    if (type !== 'tool') {
      pending.clear();
      continue;
    }
    const result = message as BaseMessage & { tool_call_id?: string; status?: string };
    const name = result.tool_call_id && pending.get(result.tool_call_id);
    if (result.tool_call_id) pending.delete(result.tool_call_id);
    if (!name || result.status === 'error') continue;
    const canonical = resolveBusinessToolName(state, name);
    const definition = state.registry.get(canonical);
    if (
      !state.upperBound.has(canonical) ||
      state.pausedTools.has(canonical) ||
      definition?.name !== canonical ||
      !definition.parameters ||
      typeof definition.parameters !== 'object'
    )
      continue;
    recent.delete(canonical);
    recent.add(canonical);
  }
  let bytes = [...state.prepared].reduce(
    (sum, name) => sum + Buffer.byteLength(JSON.stringify(state.registry.get(name))),
    0,
  );
  const selected: string[] = [];
  for (const name of [...recent].reverse()) {
    if (state.prepared.size + selected.length >= 4) break;
    if (state.prepared.has(name)) continue;
    const cost = Buffer.byteLength(JSON.stringify(state.registry.get(name)));
    if (bytes + cost > 16384) continue;
    selected.push(name);
    bytes += cost;
  }
  options.signal?.throwIfAborted();
  const count = prepareBusinessToolSchemas(state, selected);
  if (count)
    auditEvent(state.auditScope, {
      type: 'SEARCH',
      status: 'DISCOVERED',
      title: 'Tool Schema Preparation',
      shortSummary: `按当前授权和契约准备 ${count} 个近期使用的工具定义；尚未调用上游`,
      facts: [
        { key: 'searchBranch', value: 'AUTHORIZED_HISTORY' },
        { key: 'newlyPreparedCount', value: count },
        { key: 'remoteDispatched', value: false },
      ],
      entities: selected.map((name) => ({
        kind: 'TOOL',
        id: name,
        name: parseMCPToolKey(name)?.toolName ?? name,
      })),
      responsibilityHint: 'LOREHELM_RUNTIME',
    });
  return count;
}

function initialSchemaReferences(
  state: BusinessToolLoading,
  references: { tool_name: string }[],
): { tool_name: string }[] {
  const groups = new Map<string, { tool_name: string }[]>();
  for (const ref of references) {
    const server = businessToolSource(state, ref.tool_name);
    const group = groups.get(server) ?? [];
    group.push(ref);
    groups.set(server, group);
  }
  const selected: { tool_name: string }[] = [];
  let bytes = 0;
  for (let rank = 0; rank < 2; rank++) {
    for (const group of groups.values()) {
      const ref = group[rank];
      if (!ref) continue;
      const cost = Buffer.byteLength(JSON.stringify(state.registry.get(ref.tool_name)));
      if (bytes + cost > 8192) continue;
      selected.push(ref);
      bytes += cost;
      if (selected.length === 2) return selected;
    }
  }
  return selected;
}

/** Local discovery primes at most two relevant schemas (8 KiB) before the first model call. */
export async function primeBusinessToolSchemas(
  state: BusinessToolLoading | undefined,
  query: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!state || state.mode !== 'deferred' || !query.trim()) return;
  await createBusinessToolSearch(state, { initial: true, signal }).func({
    query: query.slice(0, 200),
    max_results: 2,
  });
}
