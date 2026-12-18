import type { BusinessSkillRevision, ICapabilityToolMapping } from '@lorehelm/data-schemas';
import type { CapabilityRuntimePlan } from './capabilities';

export type SkillDependencyDrift = {
  missingMappingIds: string[];
  changedMappingIds: string[];
  unpublishedTools: Array<{ capabilityKey: string; toolName: string }>;
};

/** Compare frozen publication authority with current configuration without granting new tools. */
export function inspectSkillDependencies(
  members: NonNullable<BusinessSkillRevision['toolMembers']>,
  mappings: (Pick<
    ICapabilityToolMapping,
    '_id' | 'capabilityKey' | 'toolName' | 'contractFingerprint'
  > &
    Partial<Pick<ICapabilityToolMapping, 'status'>>)[],
  activeCapabilityKeys: string[],
): SkillDependencyDrift {
  const pinned = new Map(members.map((member) => [member.mappingId, member.contractFingerprint]));
  const current = new Map(mappings.map((mapping) => [String(mapping._id), mapping]));
  const active = new Set(activeCapabilityKeys);
  return {
    missingMappingIds: members
      .filter((member) => !current.has(member.mappingId))
      .map((m) => m.mappingId),
    changedMappingIds: members
      .filter((member) => {
        const mapping = current.get(member.mappingId);
        return (
          mapping &&
          (mapping.status === 'STALE' ||
            mapping.status === 'DISABLED' ||
            mapping.contractFingerprint !== member.contractFingerprint)
        );
      })
      .map((m) => m.mappingId),
    unpublishedTools: mappings
      .filter((mapping) => active.has(mapping.capabilityKey) && !pinned.has(String(mapping._id)))
      .map(({ capabilityKey, toolName }) => ({ capabilityKey, toolName })),
  };
}

export function hasSkillDependencyDrift(drift?: SkillDependencyDrift): boolean {
  return Boolean(
    drift &&
      (drift.missingMappingIds.length ||
        drift.changedMappingIds.length ||
        drift.unpublishedTools.length),
  );
}

export function applySkillDependencyDrift(
  plan: CapabilityRuntimePlan,
  drift?: SkillDependencyDrift,
): CapabilityRuntimePlan {
  if (!hasSkillDependencyDrift(drift)) return plan;
  return {
    ...plan,
    ...((plan.status === 'RESOLVED' ||
      plan.status === 'PARTIAL' ||
      plan.status === 'UNAVAILABLE') &&
    plan.reason !== 'RUNTIME_AUTHORIZATION_DENIED' &&
    plan.reason !== 'SCOPE_NOT_SUPPORTED'
      ? {
          status: plan.effectiveToolKeys.length ? ('PARTIAL' as const) : ('UNAVAILABLE' as const),
          originalReason: plan.reason,
          reason: 'SKILL_DEPENDENCIES_CHANGED',
        }
      : {}),
    diagnostics: plan.diagnostics ? { ...plan.diagnostics, publicationDrift: drift } : undefined,
  };
}

export function skillDependencyNotice(drift?: SkillDependencyDrift): string | undefined {
  if (!hasSkillDependencyDrift(drift)) return;
  return (
    '当前技能发布版本与业务能力配置不同步，部分工具尚未纳入当前发布版本或引用已失效。请管理员检查业务能力并重新发布相关技能。' +
    '\nPublication dependency mismatch is configuration evidence, not an ACL denial or missing upstream data. Use only available tools for supported subtasks; explicitly disclose unavailable dependencies. Never substitute unrelated measurements, claim a complete analysis, or repeatedly search for unpublished tools.' +
    (drift?.unpublishedTools.length
      ? `\nConfigured but not published (metadata only, not callable): ${JSON.stringify(drift.unpublishedTools.slice(0, 80))}`
      : '')
  );
}
