import type {
  TBusinessSkill,
  TBusinessSkillInput,
  TCapabilityRequirement,
  TSkillResource,
} from '@lorehelm/data-provider';
import type useLocalize from '~/hooks/useLocalize';
import { businessSkillMessage } from './copy';

export const skillSaveDraftButtonClass =
  '!border-[#5B8A81] !bg-[#5B8A81] !text-white hover:!border-[#4F7A72] hover:!bg-[#4F7A72]';

export const skillUnsavedToneClass = 'bg-[#F3EFE6] text-[#6F5428]';

export function stripLegacyRateChartFlag(text: string): string {
  return text
    .replace(/^[ \t]*visualization\.rateChart\s*:\s*true[ \t]*\r?\n?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type SkillEditorBadge =
  | 'unsaved_draft'
  | 'saved_draft'
  | 'unpublished_changes'
  | 'published'
  | 'disabled';

export function snapshotSkillDraft(draft: TBusinessSkillInput): string {
  return JSON.stringify({
    name: draft.name ?? '',
    description: draft.description ?? '',
    routingDescriptor: draft.routingDescriptor ?? '',
    instructions: draft.instructions ?? '',
    requiredCapabilities: (draft.requiredCapabilities ?? []).map((item) => ({
      key: item.key,
      qualifiers: item.qualifiers ?? {},
    })),
    resources: (draft.resources ?? []).map((resource) => ({
      resourceKey: resource.resourceKey,
      name: resource.name,
      conditions: resource.conditions,
      requiredCapabilities: resource.requiredCapabilities,
      content: resource.content,
      status: resource.status,
    })),
  });
}

export function isSkillDraftDirty(
  current: TBusinessSkillInput,
  saved: TBusinessSkillInput,
): boolean {
  return snapshotSkillDraft(current) !== snapshotSkillDraft(saved);
}

export function snapshotCapabilityDraft(input: {
  name: string;
  description: string;
  toolIds: string[];
}): string {
  return JSON.stringify({
    name: input.name,
    description: input.description,
    toolIds: [...input.toolIds].sort(),
  });
}

export function isCapabilityDraftDirty(
  current: { name: string; description: string; toolIds: string[] },
  saved: { name: string; description: string; toolIds: string[] },
): boolean {
  return snapshotCapabilityDraft(current) !== snapshotCapabilityDraft(saved);
}

export function skillEditorBadge({
  skill,
  isDirty,
}: {
  skill: Pick<TBusinessSkill, 'status' | 'draftRevisionId' | 'publishedRevisionId'>;
  isDirty: boolean;
}): SkillEditorBadge {
  if (isDirty) return 'unsaved_draft';
  if (skill.status === 'DISABLED') return 'disabled';
  if (skill.publishedRevisionId && skill.draftRevisionId) return 'unpublished_changes';
  if (skill.publishedRevisionId) return 'published';
  return 'saved_draft';
}

export function skillEditorBadgeKey(
  badge: SkillEditorBadge,
):
  | 'com_ui_business_skills_unsaved_draft'
  | 'com_ui_business_skills_saved_draft'
  | 'com_ui_business_skills_unpublished_changes'
  | 'com_ui_business_skills_published'
  | 'com_ui_business_skills_disabled' {
  if (badge === 'unsaved_draft') return 'com_ui_business_skills_unsaved_draft';
  if (badge === 'saved_draft') return 'com_ui_business_skills_saved_draft';
  if (badge === 'unpublished_changes') return 'com_ui_business_skills_unpublished_changes';
  if (badge === 'published') return 'com_ui_business_skills_published';
  return 'com_ui_business_skills_disabled';
}

export function toSkillUpdatePayload(draft: TBusinessSkillInput): TBusinessSkillInput {
  return {
    name: draft.name ?? '',
    description: draft.description ?? '',
    routingDescriptor: draft.routingDescriptor ?? '',
    instructions: draft.instructions ?? '',
    requiredCapabilities: (draft.requiredCapabilities ?? []).map(
      (item): TCapabilityRequirement =>
        item.qualifiers ? { key: item.key, qualifiers: item.qualifiers } : { key: item.key },
    ),
    resources: (draft.resources ?? []).map(
      (resource): TSkillResource => ({
        resourceKey: resource.resourceKey,
        name: resource.name,
        conditions: resource.conditions,
        requiredCapabilities: resource.requiredCapabilities,
        content: resource.content,
        status: resource.status,
      }),
    ),
  };
}

export function skillSaveErrorMessage(
  error: unknown,
  fallback: string,
  localize?: ReturnType<typeof useLocalize>,
): string {
  if (typeof error !== 'object' || error === null) return fallback;
  if (!('response' in error)) return fallback;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('data' in response)) return fallback;
  const data = response.data;
  if (typeof data !== 'object' || data === null || !('message' in data)) return fallback;
  if (typeof data.message !== 'string' || !data.message.trim()) return fallback;
  return localize ? businessSkillMessage(data.message, localize) : data.message;
}

export function capabilitySaveErrorMessage(
  error: unknown,
  messages: {
    fallback: string;
    contractChanged: string;
    toolMissing: string;
    versionConflict: string;
    forbidden: string;
    invalidSchema: string;
    duplicateName?: string;
  },
): string {
  if (typeof error !== 'object' || error === null || !('response' in error))
    return messages.fallback;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('data' in response))
    return messages.fallback;
  const data = response.data;
  if (typeof data !== 'object' || data === null || !('error' in data)) return messages.fallback;
  if (data.error === 'TOOL_CONTRACT_CONFLICT') return messages.contractChanged;
  if (data.error === 'TOOL_NOT_FOUND' || data.error === 'MCP_NOT_FOUND')
    return messages.toolMissing;
  if (data.error === 'VERSION_CONFLICT') return messages.versionConflict;
  if (data.error === 'FORBIDDEN') return messages.forbidden;
  if (data.error === 'INVALID_CONTRACT_SCHEMA') return messages.invalidSchema;
  if (data.error === 'SKILL_KEY_CONFLICT') return messages.duplicateName ?? messages.fallback;
  return messages.fallback;
}

export function skillPublishErrorMessage(
  error: unknown,
  messages: {
    fallback: string;
    invalidCondition: string;
    invalidOption: string;
    invalidCapability: string;
    capabilityRequired: string;
    localize?: ReturnType<typeof useLocalize>;
  },
): string {
  if (typeof error !== 'object' || error === null || !('response' in error))
    return messages.fallback;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('data' in response))
    return messages.fallback;
  const data = response.data;
  if (typeof data !== 'object' || data === null || !('error' in data)) return messages.fallback;
  const resourceName =
    'resourceName' in data && typeof data.resourceName === 'string'
      ? data.resourceName.slice(0, 160)
      : '';
  const prefix = resourceName ? `“${resourceName}”：` : '';
  if (data.error === 'INVALID_CONDITION') {
    return `${prefix}${'field' in data && data.field === 'resources.conditions.values' ? messages.invalidOption : messages.invalidCondition}`;
  }
  if (data.error === 'INVALID_CAPABILITY' || data.error === 'INVALID_CAPABILITY_KIND')
    return `${prefix}${messages.invalidCapability}`;
  if (data.error === 'CAPABILITY_REQUIRED') return messages.capabilityRequired;
  return skillSaveErrorMessage(error, messages.fallback, messages.localize);
}
