import { createMCPToolKey } from '@lorehelm/data-provider';
import {
  applyRuntimeAuthorizationDeniedReason,
  buildBusinessSkillBlockedReply,
  createCapabilityRejectionCounts,
} from '../runtime/capabilities';
import type { CapabilityRuntimePlan, CapabilityToolAccessDecision } from '../runtime/capabilities';

const toolKey = createMCPToolKey('query_air_quality', 'hubei-air-quality-mcp');
const decision: CapabilityToolAccessDecision = {
  toolName: 'query_air_quality',
  serverName: 'hubei-air-quality-mcp',
  serverDisplayName: 'Rate 湖北大气 MCP',
  capabilityKey: 'hubei',
  mappingMatched: true,
  assistantAllowed: true,
  serverAuthorized: true,
  toolAuthorized: true,
  userEnabled: true,
  lifecycleAllowed: false,
  effective: false,
  rejectionReason: 'LIFECYCLE',
};

function blockedPlan(): CapabilityRuntimePlan {
  return {
    status: 'UNAVAILABLE',
    effectiveToolKeys: [],
    coverage: [{ requirement: { key: 'hubei' }, toolKeys: [], missingQualifiers: [] }],
    missingRequirements: [{ key: 'hubei' }],
    resolvedScopes: [],
    reason: 'CAPABILITY_UNAVAILABLE',
    diagnostics: {
      scopeCandidateCount: 0,
      resolvedScopeCount: 0,
      missingRequirementReasons: [{ key: 'hubei', reason: 'NO_ACTIVE_PROVISION' }],
      mappingRejectedCounts: {
        ...createCapabilityRejectionCounts(),
        FINGERPRINT_MISMATCH: 1,
      },
      mappingIdentityMatched: 1,
      mappingContractMatched: 1,
      userAuthorizedMatched: 1,
      userAuthorizedRejected: 0,
      driftedCandidateCount: 1,
      toolAccessDecisions: [decision],
      toolRejections: {
        [toolKey]: { reason: 'FINGERPRINT_MISMATCH', capabilityKey: 'hubei' },
      },
    },
  };
}

test('an authorized zero-tool query names the drifted tool without claiming missing permissions or data', () => {
  const plan = applyRuntimeAuthorizationDeniedReason(blockedPlan());
  const reply = buildBusinessSkillBlockedReply(plan);
  expect(plan.reason).toBe('CAPABILITY_UNAVAILABLE');
  expect(reply).toContain('Rate 湖北大气 MCP / query_air_quality');
  expect(reply).toContain('接口声明');
  expect(reply).toContain('刷新、确认');
  expect(reply).toContain('重新发布');
  expect(reply).toContain('无法据此判断业务系统中是否存在数据');
  expect(reply).not.toContain('没有本次查询所需业务工具的运行权限');
  expect(plan.effectiveToolKeys).toEqual([]);
});

test('a preference-disabled tool explains the current account switch independently of ACLs', () => {
  const base = blockedPlan();
  const reply = buildBusinessSkillBlockedReply({
    ...base,
    diagnostics: {
      ...base.diagnostics!,
      mappingRejectedCounts: createCapabilityRejectionCounts(),
      driftedCandidateCount: 0,
      toolRejections: {},
      toolAccessDecisions: [{ ...decision, lifecycleAllowed: true, userEnabled: false }],
    },
  });
  expect(reply).toContain('当前账号的 MCP 开关关闭');
  expect(reply).toContain('MCP 设置');
  expect(reply).not.toContain('接口声明');
});

test('an actual authorization denial remains denied and never discloses inaccessible contract details', () => {
  const base = blockedPlan();
  const plan = applyRuntimeAuthorizationDeniedReason({
    ...base,
    diagnostics: {
      ...base.diagnostics!,
      mappingRejectedCounts: { ...createCapabilityRejectionCounts(), TOOL_NOT_AUTHORIZED: 1 },
      userAuthorizedMatched: 0,
      userAuthorizedRejected: 1,
      driftedCandidateCount: 0,
      lifecycleRejected: 0,
      toolAccessDecisions: [{ ...decision, toolAuthorized: false, lifecycleAllowed: true }],
      toolRejections: {
        [toolKey]: { reason: 'RUNTIME_AUTHORIZATION_DENIED', capabilityKey: 'hubei' },
      },
    },
  });
  expect(plan.reason).toBe('RUNTIME_AUTHORIZATION_DENIED');
  const reply = buildBusinessSkillBlockedReply(plan);
  expect(reply).toContain('当前账号没有本次查询所需业务工具的运行权限');
  expect(reply).not.toContain('query_air_quality');
  expect(plan.effectiveToolKeys).toEqual([]);
});

test('contract diagnostics cannot reveal tools outside the selected assistant, tenant authorization or missing requirements', () => {
  const base = blockedPlan();
  for (const extra of [
    { assistantAllowed: false },
    { serverAuthorized: false },
    { toolAuthorized: false },
    { capabilityKey: 'another-region' },
  ]) {
    expect(
      buildBusinessSkillBlockedReply({
        ...base,
        diagnostics: { ...base.diagnostics!, toolAccessDecisions: [{ ...decision, ...extra }] },
      }),
    ).not.toContain('query_air_quality');
  }
});

test('working partial plans and publication drift retain their original behavior', () => {
  const base = blockedPlan();
  expect(
    buildBusinessSkillBlockedReply({ ...base, status: 'PARTIAL', effectiveToolKeys: ['working'] }),
  ).toBeUndefined();
  expect(
    buildBusinessSkillBlockedReply({ ...base, reason: 'SKILL_DEPENDENCIES_CHANGED' }),
  ).toContain('所需工具尚未纳入当前发布版本或引用已失效');
});
