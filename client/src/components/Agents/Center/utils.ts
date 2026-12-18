import type { Agent, TAgentInventoryItem } from '@lorehelm/data-provider';
import type { LocalizeFunction } from '~/common';
import type { TranslationKeys } from '~/hooks';

export type AssistantProvenance = 'official' | 'mine' | 'organization';

const ASSISTANT_SOURCE_PRIORITY: Record<TAgentInventoryItem['sourceType'], number> = {
  PLATFORM_MANAGED: 0,
  TENANT_MANAGED: 1,
};

export function sortAssistantsForDisplay<T extends Pick<TAgentInventoryItem, 'sourceType'>>(
  assistants: readonly T[],
): T[] {
  return assistants
    .map((assistant, index) => ({ assistant, index }))
    .sort(
      (left, right) =>
        ASSISTANT_SOURCE_PRIORITY[left.assistant.sourceType] -
          ASSISTANT_SOURCE_PRIORITY[right.assistant.sourceType] || left.index - right.index,
    )
    .map(({ assistant }) => assistant);
}

export function getAssistantProvenance(
  agent: Pick<Agent, 'sourceType' | 'author'> | Pick<TAgentInventoryItem, 'sourceType' | 'author'>,
  userId?: string,
): AssistantProvenance {
  if (agent.sourceType === 'PLATFORM_MANAGED') {
    return 'official';
  }
  if (agent.sourceType !== 'TENANT_MANAGED' && userId != null && agent.author === userId) {
    return 'mine';
  }
  return 'organization';
}

export function getAssistantAuthorLabel(
  agent:
    | Pick<Agent, 'sourceType' | 'authorName'>
    | Pick<TAgentInventoryItem, 'sourceType' | 'authorName'>,
  localize: LocalizeFunction,
): string {
  const authorName =
    agent.authorName ||
    (agent.sourceType === 'PLATFORM_MANAGED' ? localize('com_ui_agent_rate_official') : '');
  return authorName
    ? localize('com_ui_agent_card_author', { 0: authorName })
    : localize('com_ui_agent_card_author_unknown');
}

export function provenanceLabelKey(provenance: AssistantProvenance): TranslationKeys {
  if (provenance === 'official') {
    return 'com_ui_agent_rate_official';
  }
  if (provenance === 'mine') {
    return 'com_ui_agent_created_by_me';
  }
  return 'com_ui_agent_organization_created';
}
