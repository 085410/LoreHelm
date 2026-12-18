import { parseMCPToolKey } from '@lorehelm/data-provider';
import type { ExecutionStatus } from '@lorehelm/data-provider';
import type { BusinessSkillRoutingDecision } from '~/businessSkills/runtime/types';
import type { BusinessSkillRuntime } from '~/businessSkills/runtime/resources';
import type { CapabilityRuntimePlan } from '~/businessSkills/runtime/capabilities';
import { auditEvent, auditText } from './audit';
import { taskCoverage } from './coverage';

export function auditPreparationStart(scope: object, stage: 'ROUTING' | 'PREPARATION'): void {
  auditEvent(scope, {
    id: stage === 'ROUTING' ? 'routing' : 'preparation',
    type: stage === 'ROUTING' ? 'SKILL' : 'CANDIDATES',
    status: 'RUNNING',
    title: stage === 'ROUTING' ? '编排方案匹配' : '场景与工具准备',
    shortSummary:
      stage === 'ROUTING'
        ? '已收到请求，正在选择适用的编排方案'
        : '正在匹配场景，并准备本次可用的数据能力与工具',
  });
}

export function auditRouting(
  scope: object,
  decision: BusinessSkillRoutingDecision | undefined,
  durationMs: number,
): void {
  const skills =
    decision?.status === 'SELECTED' ? (decision.selectedSkills ?? [decision.pinnedSkill]) : [];
  let selectionSource: string = decision?.status ?? 'DEFAULT';
  if (decision?.status === 'SELECTED')
    selectionSource = decision.selectionSource ?? 'CURRENT_MESSAGE';
  if (decision?.status === 'NONE' && decision.selectionSource)
    selectionSource = decision.selectionSource;
  let status: ExecutionStatus = skills.length ? 'DISCOVERED' : 'SKIPPED';
  if (decision?.status === 'FAILED') status = 'FAILED';
  auditEvent(scope, {
    id: 'routing',
    type: 'SKILL',
    status,
    title: '编排方案路由',
    shortSummary: skills.length
      ? `命中 ${skills.length} 个编排方案；主辅顺序来自后端路由结果`
      : '本轮未选择业务编排方案，使用默认回答流程',
    durationMs,
    entities: skills.map((skill, index) => ({
      kind: 'SKILL',
      id: skill.skillId,
      name: skill.name,
      role: index ? 'SUPPORT' : 'PRIMARY',
    })),
    facts: [
      {
        key: 'selectionSource',
        value: selectionSource,
      },
      ...skills.map((skill) => ({
        key: `revision.${skill.skillId.slice(-8)}`,
        value: skill.revisionId.slice(-8),
      })),
      { key: 'candidateCount', value: decision?.candidateCount ?? 0 },
    ],
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
}

export function auditRuntime(
  scope: object,
  runtime: BusinessSkillRuntime | undefined,
  plan: CapabilityRuntimePlan,
  durationMs: number,
): void {
  const fallback = runtime?.mode === 'ASSISTANT_FALLBACK';
  auditEvent(scope, {
    id: 'preparation',
    type: 'CANDIDATES',
    title: fallback ? '助手能力工具池准备' : '场景与工具准备',
    status: runtime?.status === 'FAILED' || plan.status === 'FAILED' ? 'FAILED' : 'DISCOVERED',
    shortSummary: fallback
      ? '未命中编排方案；已独立检查助手配置的业务工具范围，未装配未选方案指令'
      : '场景与工具准备阶段已结束，以实际候选集合与调用记录为准',
    durationMs,
  });
  if (runtime && !fallback && !runtime.matchedResourceIds?.length)
    auditEvent(scope, {
      type: 'SCENE',
      title: '场景 / Resource 命中',
      status: runtime.status === 'FAILED' ? 'FAILED' : 'SKIPPED',
      shortSummary:
        runtime.status === 'FAILED'
          ? '场景准备失败；未进入具体场景执行'
          : '通用场景执行（没有命中具体 Resource）',
      facts: [{ key: 'skillId', value: runtime.skillId.slice(-8) }],
      responsibilityHint: 'LOREHELM_RUNTIME',
    });
  auditEvent(scope, {
    type: 'CANDIDATES',
    status:
      (
        {
          FAILED: 'FAILED',
          UNAVAILABLE: 'BLOCKED',
          PARTIAL: 'PARTIAL',
          NEEDS_CLARIFICATION: 'UNVERIFIED',
        } as Partial<Record<CapabilityRuntimePlan['status'], ExecutionStatus>>
      )[plan.status] ?? 'DISCOVERED',
    title: '候选工具集合',
    shortSummary:
      plan.status === 'BYPASS'
        ? '使用助手默认工具配置'
        : `已准备 ${plan.effectiveToolKeys.length} 个有效候选工具`,
    durationMs,
    entities: plan.coverage.map(({ requirement }) => ({
      kind: 'CAPABILITY',
      id: requirement.key,
      name: plan.diagnostics?.sourceNames?.[requirement.key] ?? requirement.key,
    })),
    facts: [
      { key: 'effectiveToolCount', value: plan.effectiveToolKeys.length },
      { key: 'reason', value: plan.reason ?? plan.status },
      ...(fallback
        ? [
            { key: 'toolScope', value: 'ASSISTANT_CAPABILITIES' },
            { key: 'methodInstructionsApplied', value: false },
            { key: 'sourcePlanCount', value: runtime.fallbackSources?.length ?? 0 },
          ]
        : []),
    ],
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
  const decisions = plan.diagnostics?.toolAccessDecisions ?? [];
  const serverDisplayNames = new Map(
    decisions.map((item) => [item.serverName, item.serverDisplayName]),
  );
  const servers = new Map(
    decisions
      .filter(
        (item) =>
          item.effective &&
          plan.effectiveToolKeys.some((key) => {
            const parsed = parseMCPToolKey(key);
            return parsed?.serverName === item.serverName;
          }),
      )
      .map((item) => [`${item.serverName ?? ''}:${item.capabilityKey ?? ''}`, item]),
  );
  auditEvent(scope, {
    type: 'SERVER',
    status: servers.size ? 'DISCOVERED' : 'SKIPPED',
    title: 'MCP Server 候选',
    shortSummary: servers.size
      ? `已引入 ${new Set([...servers.values()].map((item) => item.serverName)).size} 个 MCP Server；候选不代表已调用`
      : '此阶段没有记录 MCP 候选；默认工具配置和实际调用以后续节点为准',
    entities: [...servers.values()].map((item) => ({
      kind: 'SERVER',
      id: item.serverName ?? '',
      name: item.serverDisplayName ?? item.serverName ?? '',
      parentId: item.capabilityKey,
    })),
    facts: [
      {
        key: fallback ? 'candidateSourceIds' : 'skillIds',
        value: (
          (fallback ? runtime.fallbackSources : runtime?.selectedSkills)?.map(
            (item) => item.skillId,
          ) ?? (runtime && !fallback ? [runtime.skillId] : [])
        )
          .map((id) => id.slice(-8))
          .join(' / '),
      },
    ],
  });
  for (const [key, rejection] of Object.entries(plan.diagnostics?.toolRejections ?? {}).slice(
    0,
    60,
  )) {
    const parsed = parseMCPToolKey(key);
    auditEvent(scope, {
      type: 'CANDIDATES',
      title: parsed?.toolName ?? key,
      status: 'BLOCKED',
      shortSummary: '候选工具未通过运行条件检查，未进入可执行工具池',
      executed: false,
      toolName: parsed?.toolName,
      serverId: parsed?.serverName,
      serverName: serverDisplayNames.get(parsed?.serverName),
      facts: [
        { key: 'reason', value: rejection.reason },
        { key: 'stage', value: 'CANDIDATE_CHECK' },
        { key: 'remoteDispatched', value: false },
      ],
      responsibilityHint: /AUTHORIZ|ASSISTANT_SCOPE/.test(rejection.reason)
        ? 'AUTHZ'
        : 'LOREHELM_RUNTIME',
    });
  }
}

export function auditVerification(scope: object): void {
  const coverage = taskCoverage(scope);
  auditEvent(scope, {
    type: 'VERIFICATION',
    title: '任务核验与对象绑定',
    status:
      (
        { FULL: 'SUCCESS_WITH_DATA', NOT_APPLICABLE: 'SKIPPED', PARTIAL: 'PARTIAL' } as Partial<
          Record<string, ExecutionStatus>
        >
      )[coverage.status] ?? 'UNVERIFIED',
    shortSummary:
      coverage.status === 'NOT_APPLICABLE'
        ? '本轮未配置编排目标；默认聊天仅记录实际工具调用，不按问句推断任务完成'
        : '结果准入与任务完成度分别核验；有数据不代表所有目标已核验',
    entities: coverage.targets.map((target) => ({
      kind: 'TARGET',
      id: target.target || 'unresolved-target',
      name: target.target || '请求范围（具体对象未解析）',
    })),
    facts: [
      { key: 'taskCoverage', value: coverage.status },
      {
        key: 'unverifiedTargetCount',
        value: coverage.targets.filter((target) => target.status !== 'COVERED').length,
      },
      { key: 'evidenceCount', value: coverage.evidenceCount },
      ...coverage.targets.slice(0, 12).map((target) => ({
        key: `target.${auditText(target.target || '请求范围', 60)}`,
        value: `${target.status} · ${target.reason}${target.issues?.length ? ` · ${target.issues.join('；')}` : ''}`,
      })),
    ],
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
}

export function auditEvidenceBinding(scope: object, callIds: string[], contextUnits: number): void {
  auditEvent(scope, {
    type: 'MODEL',
    title: 'LLM 证据输入',
    status: callIds.length ? 'SUCCESS_WITH_DATA' : 'DISCOVERED',
    shortSummary: callIds.length
      ? '这些工具结果在裁剪后仍保留于实际模型输入；不代表模型最终采纳或结论正确'
      : '本次模型输入没有工具结果证据',
    entities: callIds.slice(-60).map((id) => ({ kind: 'EVIDENCE', id, name: id })),
    facts: [
      { key: 'evidenceCount', value: callIds.length },
      { key: 'contextUnits', value: contextUnits },
    ],
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
}
