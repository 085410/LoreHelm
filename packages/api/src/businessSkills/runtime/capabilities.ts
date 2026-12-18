import { createHash } from 'node:crypto';
import type { SkillDependencyDrift } from './dependencies';
import type {
  CapabilityProvision,
  CapabilityRequirement,
  SemanticScope,
} from '@lorehelm/data-schemas';
import { isNonEmptyCapabilityQualifiers } from '@lorehelm/data-schemas';
import { createMCPToolKey, parseMCPToolKey } from '@lorehelm/data-provider';
import type { AssistantToolContractIssue } from '@lorehelm/data-provider';

export type MCPToolIdentity = {
  sourceType: 'PLATFORM_MANAGED' | 'TENANT_MANAGED';
  serverId: string;
  serverName: string;
  toolName: string;
  providerKind?: 'PLATFORM_CATALOG' | 'MCP_SERVER';
  providerId?: string;
};

export type ScopeDescriptor = {
  type: string;
  value: string;
  name: string;
  description?: string;
  aliases?: string[];
  contextDimensionKey?: string;
  contextValueKey?: string;
};

export type CapabilityToolCandidate = {
  key: string;
  identity: MCPToolIdentity;
  capabilities: CapabilityProvision[];
  scopeMode: 'GLOBAL' | 'SCOPED' | 'MISSING';
  scopes: SemanticScope[];
  scopeDescriptors?: ScopeDescriptor[];
  scopeDescription?: string;
  scopeDescriptionSource?: string;
  contractDescription?: string;
  contractDescriptionSource?: string;
  mappingStatus: 'ACTIVE' | 'STALE' | 'DISABLED';
  schemaFingerprintValid?: boolean;
  legacyScopePending?: boolean;
  legacyPendingCapabilityKeys?: readonly string[];
};

export type CapabilityCoverage = {
  requirement: CapabilityRequirement;
  toolKeys: string[];
  missingQualifiers: string[];
};

export const CAPABILITY_REJECTION_CODES = [
  'INACTIVE',
  'STALE',
  'FINGERPRINT_MISMATCH',
  'TOOL_NOT_CONFIGURED',
  'TOOL_NOT_AUTHORIZED',
  'SERVER_DISABLED',
  'QUALIFIER_MISMATCH',
  'LEGACY_SCOPE_PENDING',
  'SCOPE_MISMATCH',
  'TOOL_NOT_FOUND',
  'METADATA_MISSING',
] as const;

export type CapabilityRejectionCode = (typeof CAPABILITY_REJECTION_CODES)[number];

export type CapabilityRequirementFailure = Readonly<{
  key: string;
  qualifiers?: CapabilityRequirement['qualifiers'];
  reason: 'NO_ACTIVE_PROVISION' | 'QUALIFIER_MISMATCH' | 'LEGACY_SCOPE_PENDING' | 'SCOPE_MISMATCH';
}>;

export const RUNTIME_AUTHORIZATION_DENIED_REASON = 'RUNTIME_AUTHORIZATION_DENIED' as const;

export type CapabilityToolRejectionReason =
  | typeof RUNTIME_AUTHORIZATION_DENIED_REASON
  | 'FINGERPRINT_MISMATCH'
  | 'INACTIVE'
  | 'STALE';

export type CapabilityToolRejection = Readonly<{
  reason: CapabilityToolRejectionReason;
  capabilityKey?: string;
}>;

export const PLATFORM_CATALOG_MCP_IDENTITY_PREFIX = 'catalog-';

export type CapabilityToolAccessDecision = Readonly<{
  providerKind?: MCPToolIdentity['providerKind'];
  providerId?: string;
  serverId?: string;
  toolName: string;
  serverName?: string;
  serverDisplayName?: string;
  capabilityKey?: string;
  mappingMatched: boolean;
  assistantAllowed: boolean;
  serverAuthorized: boolean;
  toolAuthorized: boolean;
  userEnabled: boolean;
  lifecycleAllowed: boolean;
  effective: boolean;
  rejectionReason?: string;
}>;

export function platformCatalogMCPIdentity(catalogId: string): string {
  return `${PLATFORM_CATALOG_MCP_IDENTITY_PREFIX}${catalogId}`;
}

export function parsePlatformCatalogMCPIdentity(serverName: string): string | undefined {
  if (!serverName.startsWith(PLATFORM_CATALOG_MCP_IDENTITY_PREFIX)) return undefined;
  const catalogId = serverName.slice(PLATFORM_CATALOG_MCP_IDENTITY_PREFIX.length);
  return catalogId || undefined;
}

export function mcpRuntimeIdentityAliases(input: {
  serverName: string;
  catalogId?: string | null;
}): string[] {
  const aliases = [input.serverName];
  if (!input.catalogId) return aliases;
  const catalogIdentity = platformCatalogMCPIdentity(String(input.catalogId));
  if (catalogIdentity !== input.serverName) aliases.push(catalogIdentity);
  return aliases;
}

export function mergeRequestedMCPToolSelection(
  current: ReadonlySet<string> | null | undefined,
  incoming: ReadonlySet<string> | null,
): Set<string> | null {
  if (current === null || incoming === null) return null;
  return new Set([...(current ?? []), ...incoming]);
}

export function capabilityToolAccessRejection(
  decision: Omit<CapabilityToolAccessDecision, 'effective' | 'rejectionReason'>,
): Pick<CapabilityToolAccessDecision, 'effective' | 'rejectionReason'> {
  if (!decision.mappingMatched) return { effective: false, rejectionReason: 'MAPPING_IDENTITY' };
  if (!decision.assistantAllowed) return { effective: false, rejectionReason: 'ASSISTANT_SCOPE' };
  if (!decision.serverAuthorized) {
    return { effective: false, rejectionReason: 'SERVER_NOT_AUTHORIZED' };
  }
  if (!decision.toolAuthorized) return { effective: false, rejectionReason: 'TOOL_NOT_AUTHORIZED' };
  if (!decision.userEnabled) return { effective: false, rejectionReason: 'USER_DISABLED' };
  if (!decision.lifecycleAllowed) return { effective: false, rejectionReason: 'LIFECYCLE' };
  return { effective: true };
}

export type CapabilityRuntimeDiagnostics = Readonly<{
  publicationDrift?: SkillDependencyDrift;
  /** Display-only metadata from the resolved catalog; never an authorization input. */
  sourceNames?: Readonly<Record<string, string>>;
  baseConfiguredMcpToolCount?: number;
  authorizedMcpToolCount?: number;
  mappedToolCount?: number;
  activeMappingsFound?: number;
  capabilitiesResolved?: number;
  mappingIdentityMatched?: number;
  mappingIdentityRejected?: number;
  mappingContractMatched?: number;
  userAuthorizedMatched?: number;
  userAuthorizedRejected?: number;
  lifecycleRejected?: number;
  driftedCandidateCount?: number;
  effectiveToolCount?: number;
  scopeCandidateCount: number;
  resolvedScopeCount: number;
  mappingRejectedCounts: Readonly<Record<CapabilityRejectionCode, number>>;
  missingRequirementReasons: readonly CapabilityRequirementFailure[];
  toolRejections?: Readonly<Record<string, CapabilityToolRejection>>;
  toolAccessDecisions?: readonly CapabilityToolAccessDecision[];
  toolContractIssues?: readonly AssistantToolContractIssue[];
  authorizationDeniedCapabilityKeys?: readonly string[];
  authorizationDeniedCapabilityNames?: readonly string[];
}>;

export type CapabilityRuntimePlan = Readonly<{
  status: 'BYPASS' | 'RESOLVED' | 'PARTIAL' | 'NEEDS_CLARIFICATION' | 'UNAVAILABLE' | 'FAILED';
  effectiveToolKeys: readonly string[];
  coverage: readonly CapabilityCoverage[];
  missingRequirements: readonly CapabilityRequirement[];
  resolvedScopes: readonly { type: string; values: readonly string[] }[];
  scopeSource?: TaskScopeResolution['status'];
  executionMode?: 'MCP_FALLBACK' | 'ASSISTANT_MCP_FALLBACK';
  originalReason?: string;

  diagnostics?: CapabilityRuntimeDiagnostics;
  reason?: string;
}>;

export function createCapabilityRejectionCounts(): Record<CapabilityRejectionCode, number> {
  return Object.fromEntries(CAPABILITY_REJECTION_CODES.map((code) => [code, 0])) as Record<
    CapabilityRejectionCode,
    number
  >;
}

const RUNTIME_AUTHORIZATION_DENIED_REPLY: string =
  '当前账号没有本次查询所需业务工具的运行权限，暂时无法重新查询。本轮未取得新的业务数据，也不会把历史结果当作本次查询结果。请联系租户管理员确认或恢复授权。';

/** True only when every identity-matched mapping was an AuthZ denial, not a mapping/scope/lifecycle miss. */
export function isRuntimeAuthorizationDenied(
  plan: Pick<CapabilityRuntimePlan, 'status' | 'effectiveToolKeys' | 'diagnostics'>,
): boolean {
  if (plan.status !== 'UNAVAILABLE' || plan.effectiveToolKeys.length !== 0) return false;
  const diagnostics = plan.diagnostics;
  if (!diagnostics?.mappingRejectedCounts) return false;
  const identityMatched = diagnostics.mappingIdentityMatched ?? 0;
  const contractMatched = diagnostics.mappingContractMatched ?? 0;
  const authorized = diagnostics.userAuthorizedMatched ?? 0;
  const rejected = diagnostics.userAuthorizedRejected ?? 0;
  if (rejected <= 0 || authorized !== 0 || identityMatched <= 0) return false;
  if (rejected !== identityMatched || contractMatched !== identityMatched) return false;
  if ((diagnostics.lifecycleRejected ?? 0) !== 0) return false;
  if ((diagnostics.driftedCandidateCount ?? 0) !== 0) return false;
  if (diagnostics.mappingRejectedCounts.INACTIVE !== 0) return false;
  if (diagnostics.mappingRejectedCounts.STALE !== 0) return false;
  return true;
}

export function applyRuntimeAuthorizationDeniedReason(
  plan: CapabilityRuntimePlan,
): CapabilityRuntimePlan {
  if (!isRuntimeAuthorizationDenied(plan)) return plan;
  if (plan.reason === RUNTIME_AUTHORIZATION_DENIED_REASON) return plan;
  return Object.freeze({
    ...plan,
    reason: RUNTIME_AUTHORIZATION_DENIED_REASON,
  });
}

export function buildRuntimeAuthorizationDeniedReply(): string {
  return RUNTIME_AUTHORIZATION_DENIED_REPLY;
}

function buildConfiguredToolBlockedReply(plan: CapabilityRuntimePlan): string | undefined {
  const diagnostics = plan.diagnostics;
  if (!diagnostics) return;
  const missingKeys = new Set(plan.missingRequirements.map(({ key }) => key));
  const decisions = diagnostics.toolAccessDecisions?.filter(
    (decision) =>
      decision.capabilityKey != null &&
      missingKeys.has(decision.capabilityKey) &&
      decision.mappingMatched &&
      decision.assistantAllowed &&
      decision.serverAuthorized &&
      decision.toolAuthorized,
  );
  if (!decisions?.length) return;
  const contractTools: string[] = [];
  const disabledTools: string[] = [];
  for (const decision of decisions) {
    const label = `${decision.serverDisplayName ?? decision.serverName ?? 'MCP'} / ${decision.toolName}`;
    const key = decision.serverName
      ? createMCPToolKey(decision.toolName, decision.serverName)
      : undefined;
    const rejection = key ? diagnostics.toolRejections?.[key] : undefined;
    if (rejection?.reason === 'FINGERPRINT_MISMATCH' || rejection?.reason === 'STALE') {
      contractTools.push(label);
    } else if (decision.lifecycleAllowed && !decision.userEnabled) {
      disabledTools.push(label);
    }
  }
  const reasons: string[] = [];
  if (contractTools.length) {
    reasons.push(
      `以下工具的接口声明与已确认版本不一致，暂时无法使用：${[...new Set(contractTools)].join('、')}。请在助手能力说明中查看不一致详情，并由管理员刷新、确认 MCP 工具接口后重新发布相关技能。`,
    );
  }
  if (disabledTools.length) {
    reasons.push(
      `以下已获授权的工具被当前账号的 MCP 开关关闭：${[...new Set(disabledTools)].join('、')}。请在 MCP 设置中启用对应服务和工具后重试。`,
    );
  }
  if (!reasons.length) return;
  return `${reasons.join('\n\n')}\n\n本轮未执行数据查询，无法据此判断业务系统中是否存在数据。`;
}

/** A terminal empty plan must never run a data-execution prompt without tools. */
export function buildBusinessSkillBlockedReply(plan: CapabilityRuntimePlan): string | undefined {
  if (plan.effectiveToolKeys.length || !['UNAVAILABLE', 'FAILED'].includes(plan.status)) return;
  if (plan.reason === 'SKILL_DEPENDENCIES_CHANGED')
    return '当前技能发布版本与业务能力配置不同步，所需工具尚未纳入当前发布版本或引用已失效。本轮未执行数据查询，请管理员检查业务能力并重新发布相关技能。';
  if (plan.reason === RUNTIME_AUTHORIZATION_DENIED_REASON)
    return buildRuntimeAuthorizationDeniedReply();
  const configuredToolReply = buildConfiguredToolBlockedReply(plan);
  if (configuredToolReply) return configuredToolReply;
  if (plan.reason === 'SCOPE_NOT_SUPPORTED')
    return '当前助手没有覆盖本次请求的可用查询来源，本轮未执行数据查询，无法提供实时数据。';
  if (plan.reason === 'CAPABILITY_UNAVAILABLE')
    return '当前助手缺少本次查询所需的可用工具，本轮未执行数据查询。';
  return '本次查询的工具契约、能力引用或来源信息未能通过检查，本轮未执行数据查询。请管理员核对相关配置后重试。';
}

/** Only a verified choice between described sources is a user-answerable scope question. */
export function buildBusinessSkillScopeClarificationReply(
  plan: CapabilityRuntimePlan,
  resolution?: TaskScopeResolution,
): string | undefined {
  const options = resolution?.clarificationOptions;
  if (
    plan.status !== 'NEEDS_CLARIFICATION' ||
    plan.reason !== 'TASK_SCOPE_REQUIRED' ||
    plan.effectiveToolKeys.length ||
    !options ||
    options.length < 2 ||
    new Set(options.map((option) => option.sourceKey)).size < 2 ||
    new Set(options.map((option) => option.description)).size < 2
  )
    return;
  return `本次查询有多个已配置但口径可能不同的来源。请指定更符合需求的一项：${options
    .map((option, index) => `${index + 1}. ${option.description.slice(0, 120)}`)
    .join('；')}。本轮尚未执行查询。`;
}

export function resolveAuthorizationDeniedCapabilityKeys(input: {
  requirements: readonly CapabilityRequirement[];
  candidates: readonly CapabilityToolCandidate[];
  toolRejections: Readonly<Record<string, CapabilityToolRejection>>;
}): readonly string[] {
  const authorizedKeys = new Set(
    input.candidates.flatMap((candidate) =>
      candidate.capabilities.map((provision) => provision.key),
    ),
  );
  const deniedKeys = new Set(
    Object.values(input.toolRejections)
      .filter(
        (rejection): rejection is CapabilityToolRejection & { capabilityKey: string } =>
          rejection.reason === RUNTIME_AUTHORIZATION_DENIED_REASON &&
          Boolean(rejection.capabilityKey),
      )
      .map((rejection) => rejection.capabilityKey),
  );
  return input.requirements
    .map((requirement) => requirement.key)
    .filter((key) => deniedKeys.has(key) && !authorizedKeys.has(key));
}

export function resolveAuthorizationDeniedCapabilityNames(
  keys: readonly string[],
  capabilityNameByKey: ReadonlyMap<string, string | undefined>,
): readonly string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const name = capabilityNameByKey.get(key)?.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

export function buildPartialAuthorizationAvailabilityNotice(
  deniedCapabilityNames: readonly string[] = [],
): string {
  const base =
    'Only part of the required business capabilities is available. State the limitation and do not present partial data as a complete result.';
  if (deniedCapabilityNames.length === 0) return base;
  const listed = deniedCapabilityNames.join('、');
  return `${base} 本轮${listed}因当前账号运行授权不足而不可执行。其他获权能力仍可按任务需要使用。搜索无法恢复被授权排除的工具。`;
}

function stable(value: object): object {
  if (Array.isArray(value)) {
    return value.map((item) => (item && typeof item === 'object' ? stable(item) : item));
  }
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [
        key,
        item && typeof item === 'object' ? stable(item as object) : item,
      ]),
  );
}

export function fingerprintMCPToolSchema(schema: object): string {
  return createHash('sha256')
    .update(JSON.stringify(stable(schema)))
    .digest('hex');
}

type MCPToolFunctionMap = Readonly<
  Record<string, { function?: { parameters?: object } } | undefined>
>;

export function configuredMCPToolNames(
  toolFunctions: MCPToolFunctionMap | undefined,
  serverIdentities: readonly string[],
): string[] {
  const identities = new Set(serverIdentities);
  return [
    ...new Set(
      Object.keys(toolFunctions ?? {}).flatMap((key) => {
        const parsed = parseMCPToolKey(key);
        return parsed && identities.has(parsed.serverName) ? [parsed.toolName] : [];
      }),
    ),
  ].sort();
}

/** Resolves only exact, governed runtime identities; no fuzzy tool-name matching. */
export function resolveMCPToolSchema(
  toolFunctions: MCPToolFunctionMap | undefined,
  toolName: string,
  serverIdentities: readonly string[],
): object | undefined {
  if (!toolFunctions || !toolName) return undefined;
  for (const serverIdentity of serverIdentities) {
    if (!serverIdentity) continue;
    const schema = toolFunctions[createMCPToolKey(toolName, serverIdentity)]?.function?.parameters;
    if (schema) return schema;
  }
  return undefined;
}

export function applyCapabilityPlanToAgentTools(
  tools: readonly string[],
  plan: CapabilityRuntimePlan,
  parse: (key: string) => { toolName: string; serverName: string } | null,
  allToolName?: string,
): string[] {
  if (plan.status === 'BYPASS') return [...tools];
  const allowed = new Set(plan.effectiveToolKeys);
  const narrowed = tools.filter((tool) => {
    const identity = parse(tool);
    if (!identity) return true;
    if (allToolName != null && identity.toolName === allToolName) return false;
    return allowed.has(tool);
  });
  for (const tool of plan.effectiveToolKeys) {
    if (!narrowed.includes(tool)) narrowed.push(tool);
  }
  return narrowed;
}

export function constrainAdditionalMCPTools(
  tools: readonly string[],
  plan: CapabilityRuntimePlan | undefined,
  parse: (key: string) => { toolName: string; serverName: string } | null,
): string[] {
  if (!plan || plan.status === 'BYPASS') return [...tools];
  const allowed = new Set(plan.effectiveToolKeys);
  return tools.filter((tool) => !parse(tool) || allowed.has(tool));
}

export function capabilityToolIdentityKey(identity: MCPToolIdentity): string {
  return `${identity.sourceType}:${identity.serverId}:${identity.toolName}`;
}

function candidateIsUsable(candidate: CapabilityToolCandidate): boolean {
  return candidate.mappingStatus === 'ACTIVE' && candidate.schemaFingerprintValid !== false;
}

export function pendingCapabilityKeys(candidate: CapabilityToolCandidate): string[] {
  if (candidate.legacyPendingCapabilityKeys?.length) {
    return [...candidate.legacyPendingCapabilityKeys];
  }
  if (!candidate.legacyScopePending) return [];
  return candidate.capabilities.map((item) => item.key);
}

function coversRequirement(
  candidate: CapabilityToolCandidate,
  requirement: CapabilityRequirement,
): boolean {
  return (
    !pendingCapabilityKeys(candidate).includes(requirement.key) &&
    candidate.capabilities.some((provision) => provisionMatches(requirement, provision))
  );
}

export function mergeCapabilityToolCandidates(
  candidates: readonly CapabilityToolCandidate[],
): CapabilityToolCandidate[] {
  const merged = new Map<string, CapabilityToolCandidate>();
  for (const candidate of [...candidates].sort((a, b) =>
    JSON.stringify([
      a.identity.sourceType,
      a.identity.serverId,
      a.identity.serverName,
      a.identity.toolName,
    ]).localeCompare(
      JSON.stringify([
        b.identity.sourceType,
        b.identity.serverId,
        b.identity.serverName,
        b.identity.toolName,
      ]),
    ),
  )) {
    const identity = capabilityToolIdentityKey(candidate.identity);
    const current = merged.get(identity);
    if (!current) {
      const legacyPendingCapabilityKeys = pendingCapabilityKeys(candidate);
      merged.set(identity, {
        ...candidate,
        capabilities: [...candidate.capabilities],
        legacyPendingCapabilityKeys,
        legacyScopePending: legacyPendingCapabilityKeys.length > 0,
      });
      continue;
    }
    const incomingUsable = candidateIsUsable(candidate);
    const currentUsable = candidateIsUsable(current);
    const capabilities = [...current.capabilities];
    if (incomingUsable || !currentUsable) {
      for (const provision of candidate.capabilities) {
        if (!capabilities.some((item) => item.key === provision.key)) {
          capabilities.push(provision);
        }
      }
    }
    const legacyPendingCapabilityKeys = [
      ...new Set([...pendingCapabilityKeys(current), ...pendingCapabilityKeys(candidate)]),
    ];
    merged.set(identity, {
      ...current,
      capabilities,
      legacyPendingCapabilityKeys,
      legacyScopePending: legacyPendingCapabilityKeys.length > 0,
      schemaFingerprintValid:
        current.schemaFingerprintValid !== false && candidate.schemaFingerprintValid !== false,
      mappingStatus: currentUsable || incomingUsable ? 'ACTIVE' : current.mappingStatus,
    });
  }
  return [...merged.values()];
}

export function provisionMatches(
  requirement: CapabilityRequirement,
  provision: CapabilityProvision,
): boolean {
  if (requirement.key !== provision.key) return false;
  if (
    isNonEmptyCapabilityQualifiers(requirement.qualifiers) ||
    isNonEmptyCapabilityQualifiers(provision.qualifiers)
  ) {
    return false;
  }
  return true;
}

function resolveScopes(
  candidates: CapabilityToolCandidate[],
  userText: string,
  taskContext: ReadonlyArray<{ dimensionKey: string; values: readonly string[] }>,
): Map<string, Set<string>> {
  const resolved = new Map<string, Set<string>>();
  const text = userText.toLocaleLowerCase();
  for (const candidate of candidates) {
    for (const descriptor of candidate.scopeDescriptors ?? []) {
      if (
        !candidate.scopes.some(
          (scope) => scope.type === descriptor.type && scope.values.includes(descriptor.value),
        )
      )
        continue;
      const contextMatch = taskContext.some(
        (context) =>
          context.dimensionKey === descriptor.contextDimensionKey &&
          context.values.includes(descriptor.contextValueKey ?? ''),
      );
      const textMatch = [descriptor.name, ...(descriptor.aliases ?? []), descriptor.value].some(
        (label) => label && text.includes(label.toLocaleLowerCase()),
      );
      if (!contextMatch && !textMatch) continue;
      const values = resolved.get(descriptor.type) ?? new Set<string>();
      values.add(descriptor.value);
      resolved.set(descriptor.type, values);
    }
  }
  return resolved;
}

function scopeMatches(
  candidate: CapabilityToolCandidate,
  resolved: Map<string, Set<string>>,
): boolean {
  if (candidate.scopeMode === 'GLOBAL') return true;
  if (candidate.scopes.length === 0) return false;
  return candidate.scopes.every((scope) =>
    scope.values.some((value) => resolved.get(scope.type)?.has(value)),
  );
}

export function resolveCapabilityRuntimePlan(input: {
  requirements: CapabilityRequirement[];
  candidates: CapabilityToolCandidate[];
  userText: string;
  taskContext?: ReadonlyArray<{ dimensionKey: string; values: readonly string[] }>;
  scopeResolution?: TaskScopeResolution;
}): CapabilityRuntimePlan {
  const mappingRejectedCounts = createCapabilityRejectionCounts();
  if (input.requirements.length === 0) {
    return Object.freeze({
      status: 'BYPASS',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
      diagnostics: Object.freeze({
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        mappingRejectedCounts: Object.freeze(mappingRejectedCounts),
        missingRequirementReasons: Object.freeze([]),
      }),
    });
  }
  for (const candidate of input.candidates) {
    if (candidate.mappingStatus === 'DISABLED') mappingRejectedCounts.INACTIVE += 1;
    if (candidate.mappingStatus === 'STALE') mappingRejectedCounts.STALE += 1;
    if (candidate.schemaFingerprintValid === false) {
      mappingRejectedCounts.FINGERPRINT_MISMATCH += 1;
    }
    if (candidate.scopeMode === 'MISSING') mappingRejectedCounts.METADATA_MISSING += 1;
  }
  const eligible = input.candidates.filter(
    (candidate) =>
      candidate.mappingStatus === 'ACTIVE' && candidate.schemaFingerprintValid !== false,
  );
  const hasMissingScopeMetadata = eligible.some((candidate) => candidate.scopeMode === 'MISSING');
  const governed = eligible.filter((candidate) => candidate.scopeMode !== 'MISSING');
  const resolved = input.scopeResolution
    ? new Map<string, Set<string>>()
    : resolveScopes(governed, input.userText, input.taskContext ?? []);
  for (const scope of input.scopeResolution?.scopes ?? []) {
    const values = resolved.get(scope.type) ?? new Set<string>();
    scope.values.forEach((value) => values.add(value));
    resolved.set(scope.type, values);
  }
  const structured = resolveScopes(governed, '', input.taskContext ?? []);
  const useStructured =
    structured.size > 0 &&
    resolved.size === 0 &&
    (!input.scopeResolution || input.scopeResolution.status === 'UNRESOLVED');
  if (useStructured) for (const [type, values] of structured) resolved.set(type, values);
  const scopeFailed =
    input.scopeResolution?.status === 'FAILED' || input.scopeResolution?.status === 'NOT_SUPPORTED';
  const scoped = scopeFailed
    ? []
    : governed.filter(
        (candidate) =>
          (!input.scopeResolution?.sourceKeys ||
            input.scopeResolution.sourceKeys.includes(capabilitySourceKey(candidate.identity)) ||
            (useStructured && candidate.scopeMode === 'SCOPED')) &&
          scopeMatches(candidate, resolved),
      );
  const scopedKeys = new Set(scoped.map((candidate) => candidate.key));
  mappingRejectedCounts.SCOPE_MISMATCH = governed.filter(
    (candidate) => !scopedKeys.has(candidate.key),
  ).length;
  const hasAmbiguousScopedTools =
    governed.some(
      (candidate) =>
        candidate.scopeMode === 'SCOPED' &&
        input.requirements.some((requirement) => coversRequirement(candidate, requirement)),
    ) && resolved.size === 0;
  const coverage = input.requirements.map((requirement) => {
    const matches = scoped.filter((candidate) => coversRequirement(candidate, requirement));
    const toolKeys = matches.map((candidate) => candidate.key);
    const uncoveredScopes = Array.from(resolved).flatMap(([type, values]) =>
      Array.from(values)
        .filter(
          (value) =>
            !matches.some(
              (candidate) =>
                (candidate.scopeMode === 'GLOBAL' &&
                  (!input.scopeResolution?.sourceKeys ||
                    (type === 'MCP_SOURCE' &&
                      value === capabilitySourceKey(candidate.identity)))) ||
                candidate.scopes.some(
                  (scope) => scope.type === type && scope.values.includes(value),
                ),
            ),
        )
        .map((value) => `scope:${type}:${value}`),
    );
    return {
      requirement,
      toolKeys,
      missingQualifiers:
        toolKeys.length && uncoveredScopes.length === 0
          ? []
          : [...Object.keys(requirement.qualifiers ?? {}), ...uncoveredScopes],
    };
  });
  const missingRequirements = coverage
    .filter((item) => item.toolKeys.length === 0 || item.missingQualifiers.length > 0)
    .map((item) => item.requirement);
  const missingRequirementReasons = missingRequirements.map((requirement) => {
    const sameKey = eligible.filter((candidate) =>
      candidate.capabilities.some((provision) => provision.key === requirement.key),
    );
    const legacyPending =
      isNonEmptyCapabilityQualifiers(requirement.qualifiers) ||
      sameKey.some(
        (candidate) =>
          pendingCapabilityKeys(candidate).includes(requirement.key) ||
          candidate.capabilities.some(
            (provision) =>
              provision.key === requirement.key &&
              isNonEmptyCapabilityQualifiers(provision.qualifiers),
          ),
      );
    const qualifierMatched = sameKey.filter((candidate) =>
      candidate.capabilities.some((provision) => provisionMatches(requirement, provision)),
    );
    let reason: CapabilityRequirementFailure['reason'] = 'NO_ACTIVE_PROVISION';
    if (legacyPending) {
      reason = 'LEGACY_SCOPE_PENDING';
      mappingRejectedCounts.LEGACY_SCOPE_PENDING += Math.max(sameKey.length, 1);
    } else if (sameKey.length > 0 && qualifierMatched.length === 0) {
      reason = 'QUALIFIER_MISMATCH';
      mappingRejectedCounts.QUALIFIER_MISMATCH += sameKey.length;
    } else if (qualifierMatched.length > 0) {
      reason = 'SCOPE_MISMATCH';
    }
    return Object.freeze({
      key: requirement.key,
      ...(requirement.qualifiers ? { qualifiers: requirement.qualifiers } : {}),
      reason,
    });
  });
  const effectiveToolKeys = [...new Set(coverage.flatMap((item) => item.toolKeys))].sort();
  const resolvedScopes = Array.from(resolved, ([type, values]) => ({
    type,
    values: [...values].sort(),
  }));
  let status: CapabilityRuntimePlan['status'] = 'RESOLVED';
  let reason: string | undefined;
  if (
    (hasAmbiguousScopedTools || (input.scopeResolution?.clarificationOptions?.length ?? 0) >= 2) &&
    effectiveToolKeys.length === 0
  ) {
    status = 'NEEDS_CLARIFICATION';
    reason = 'TASK_SCOPE_REQUIRED';
  } else if (effectiveToolKeys.length === 0) {
    status = 'UNAVAILABLE';
    reason = hasMissingScopeMetadata ? 'SCOPE_METADATA_MISSING' : 'CAPABILITY_UNAVAILABLE';
    if (missingRequirementReasons.some((item) => item.reason === 'LEGACY_SCOPE_PENDING'))
      reason = 'LEGACY_SCOPE_PENDING';
    else if (missingRequirementReasons.some((item) => item.reason === 'QUALIFIER_MISMATCH'))
      reason = 'QUALIFIER_UNSATISFIED';
  } else if (missingRequirements.length > 0) {
    status = 'PARTIAL';
    reason = 'REQUIREMENTS_PARTIAL';
  }
  if (effectiveToolKeys.length && input.scopeResolution?.unresolvedContextValues?.length) {
    status = 'PARTIAL';
    reason = 'SOURCE_COVERAGE_PARTIAL';
  }
  if (input.scopeResolution?.status === 'NOT_SUPPORTED') {
    status = 'UNAVAILABLE';
    reason = 'SCOPE_NOT_SUPPORTED';
  } else if (input.scopeResolution?.status === 'FAILED') {
    status = 'FAILED';
    reason = 'SCOPE_RESOLUTION_FAILED';
  } else if (
    effectiveToolKeys.length === 0 &&
    input.scopeResolution?.status === 'UNRESOLVED' &&
    input.scopeResolution.reason === 'COVERAGE_UNSPECIFIED'
  ) {
    status = 'UNAVAILABLE';
    reason = 'SCOPE_METADATA_MISSING';
  }
  return Object.freeze({
    status,
    effectiveToolKeys: Object.freeze(effectiveToolKeys),
    coverage: Object.freeze(coverage),
    missingRequirements: Object.freeze(missingRequirements),
    resolvedScopes: Object.freeze(resolvedScopes),
    scopeSource: useStructured ? 'STRUCTURED' : input.scopeResolution?.status,
    diagnostics: Object.freeze({
      scopeCandidateCount: governed.filter((candidate) => candidate.scopeMode === 'SCOPED').length,
      resolvedScopeCount: resolvedScopes.reduce((count, scope) => count + scope.values.length, 0),
      mappingRejectedCounts: Object.freeze(mappingRejectedCounts),
      missingRequirementReasons: Object.freeze(missingRequirementReasons),
    }),
    ...(reason ? { reason } : {}),
  });
}

export type TaskScopeResolution = {
  semanticFallbackAllowed?: boolean;
  unresolvedContextValues?: readonly string[];
  status: 'STRUCTURED' | 'SEMANTIC' | 'UNRESOLVED' | 'NOT_SUPPORTED' | 'FAILED';
  reason?: string;
  scopes: readonly { type: string; values: readonly string[] }[];
  sourceKeys?: readonly string[];
  clarificationOptions?: readonly { sourceKey: string; name: string; description: string }[];
};
export type TaskScopeCandidate = {
  token: string;
  name: string;
  description?: string;
  scopeMode?: 'GLOBAL' | 'SCOPED';
  type: string;
  value: string;
  sourceKey?: string;
  identity?: MCPToolIdentity;
  scopeDescription?: string;
  descriptionSource?: string;
  contractDescriptions?: Array<{ toolName: string; description: string; source: string }>;
};

function capabilitySourceKey(identity: MCPToolIdentity): string {
  return `${identity.sourceType}:${identity.serverId}`;
}

/** Prefer the visible service description; retain the old scope text only for older documents. */
export function resolveMCPServiceScopeDescription(
  description?: string,
  legacyScopeDescription?: string,
): string | undefined {
  return description?.trim() || legacyScopeDescription?.trim() || undefined;
}

/** Only already-authorized, reviewed provisions contribute classification candidates. */
export function prepareTaskScopeCandidates(
  requirements: CapabilityRequirement[],
  candidates: CapabilityToolCandidate[],
): TaskScopeCandidate[] {
  const result = new Map<string, TaskScopeCandidate>();
  for (const candidate of [...candidates].sort((a, b) =>
    JSON.stringify([
      a.identity.sourceType,
      a.identity.serverId,
      a.identity.serverName,
      a.identity.toolName,
    ]).localeCompare(
      JSON.stringify([
        b.identity.sourceType,
        b.identity.serverId,
        b.identity.serverName,
        b.identity.toolName,
      ]),
    ),
  )) {
    if (
      candidate.mappingStatus !== 'ACTIVE' ||
      candidate.schemaFingerprintValid === false ||
      candidate.scopeMode === 'MISSING' ||
      !requirements.some((requirement) => coversRequirement(candidate, requirement))
    )
      continue;
    const sourceKey = capabilitySourceKey(candidate.identity);
    const scopes =
      candidate.scopeMode === 'GLOBAL'
        ? [{ type: 'MCP_SOURCE', values: [sourceKey] }]
        : candidate.scopes;
    for (const scope of [...scopes].sort((a, b) => a.type.localeCompare(b.type)))
      for (const value of [...scope.values].sort()) {
        const descriptor = candidate.scopeDescriptors?.find(
          (entry) => entry.type === scope.type && entry.value === value,
        );
        const description = candidate.scopeDescription?.trim() || descriptor?.description;
        const key = JSON.stringify([
          candidate.identity.sourceType,
          candidate.identity.serverId,
          scope.type,
          value,
        ]);
        if (!result.has(key))
          result.set(key, {
            token: `P${result.size + 1}`,
            name: descriptor?.name ?? candidate.identity.serverName,
            description,
            scopeMode: candidate.scopeMode,
            ...(description
              ? {
                  descriptionSource: candidate.scopeDescription?.trim()
                    ? (candidate.scopeDescriptionSource ?? 'service description')
                    : 'semanticMetadata.scopeDescriptors.description',
                }
              : {}),
            scopeDescription: descriptor?.description,
            sourceKey,
            identity: candidate.identity,
            type: scope.type,
            value,
            contractDescriptions: [],
          });
        const source = result.get(key)!;
        const contractDescription = candidate.contractDescription?.trim();
        if (
          contractDescription &&
          !source.contractDescriptions?.some(
            (item) => item.toolName === candidate.identity.toolName,
          )
        )
          source.contractDescriptions?.push({
            toolName: candidate.identity.toolName,
            description: contractDescription.slice(0, 600),
            source: candidate.contractDescriptionSource ?? 'tool contract',
          });
      }
  }
  return [...result.values()];
}

/** Only fresh, already authorized mapping candidates may enter semantic recovery.
 * The caller supplies the verified subset of the assistant base pool, never a catalog. */
export function recoverSemanticMCPPlan(input: {
  plan: CapabilityRuntimePlan;
  scopeResolution?: TaskScopeResolution;
  candidates: readonly CapabilityToolCandidate[];
  hardDeniedToolKeys: readonly string[];
  referencesValid: boolean;
}): CapabilityRuntimePlan {
  const { plan, scopeResolution } = input;
  if (
    plan.executionMode ||
    plan.effectiveToolKeys.length ||
    !input.referencesValid ||
    scopeResolution?.status !== 'UNRESOLVED' ||
    !scopeResolution.semanticFallbackAllowed ||
    scopeResolution.clarificationOptions?.length ||
    !['UNAVAILABLE', 'NEEDS_CLARIFICATION'].includes(plan.status)
  )
    return plan;
  const denied = new Set(input.hardDeniedToolKeys);
  const effectiveToolKeys = input.candidates
    .filter(
      (candidate) =>
        !denied.has(candidate.key) &&
        candidate.mappingStatus === 'ACTIVE' &&
        candidate.schemaFingerprintValid === true &&
        candidate.scopeMode !== 'MISSING' &&
        !candidate.legacyScopePending &&
        !candidate.legacyPendingCapabilityKeys?.length &&
        plan.missingRequirements.some((requirement) => coversRequirement(candidate, requirement)),
    )
    .map((candidate) => candidate.key);
  if (!effectiveToolKeys.length) return plan;
  return Object.freeze({
    ...plan,
    status: 'PARTIAL',
    executionMode: 'MCP_FALLBACK',
    originalReason: plan.reason,
    reason: 'SEMANTIC_MCP_FALLBACK',
    effectiveToolKeys: Object.freeze([...new Set(effectiveToolKeys)].sort()),
  });
}

export const PARTIAL_DATA_CONSTRAINTS =
  'Complete independently supported parts and explicitly identify missing objects or results. Preserve requested dates, object levels, metrics and statistical granularity. Use only native tool results: never turn hourly observations into official daily values, or invent statistics, rankings or comparisons. Label sources and their returned methodology; do not claim unlike series are strictly comparable. Only chart values actually returned by applicable tools. Source coverage and capability counts do not prove per-object data availability.';
