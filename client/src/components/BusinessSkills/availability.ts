import type { TCapabilityCatalogItem, TBusinessSkill } from '@lorehelm/data-provider';

export function isCapabilityAvailable(capability: TCapabilityCatalogItem): boolean {
  return (
    capability.status === 'ACTIVE' &&
    capability.available === true &&
    !capability.legacyScopePending &&
    !capability.requiresManualUpdate
  );
}

export function isBusinessSkillAvailable(skill: TBusinessSkill): boolean {
  return (
    skill.status === 'ACTIVE' &&
    skill.available === true &&
    Boolean(skill.publishedRevisionId) &&
    !skill.requiresManualUpdate
  );
}
