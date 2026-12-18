import type { TUser } from '@lorehelm/data-provider';

const LAST_KNOWLEDGE_BASE_PREFIX = 'lorehelm:last-knowledge-base:';

type LastKnowledgeBasePreference = {
  knowledgeBaseId: string | null;
  updatedAt: string;
};

export function getChatCapabilityScope(
  user?: Pick<TUser, 'id' | 'tenantId'> | null,
): string | undefined {
  if (!user?.tenantId || !user.id) {
    return undefined;
  }
  return `${encodeURIComponent(user.tenantId)}:${encodeURIComponent(user.id)}`;
}

export function readLastKnowledgeBase(scope?: string): string | null | undefined {
  if (!scope) {
    return undefined;
  }
  try {
    const raw = localStorage.getItem(`${LAST_KNOWLEDGE_BASE_PREFIX}${scope}`);
    if (!raw) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as Partial<LastKnowledgeBasePreference>;
    return typeof parsed.knowledgeBaseId === 'string' || parsed.knowledgeBaseId === null
      ? parsed.knowledgeBaseId
      : undefined;
  } catch {
    return undefined;
  }
}

export function writeLastKnowledgeBase(
  scope: string | undefined,
  knowledgeBaseId: string | null,
): void {
  if (!scope) {
    return;
  }
  const value: LastKnowledgeBasePreference = {
    knowledgeBaseId,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(`${LAST_KNOWLEDGE_BASE_PREFIX}${scope}`, JSON.stringify(value));
  } catch {
    // Storage can be unavailable in hardened/private browser contexts.
  }
}
