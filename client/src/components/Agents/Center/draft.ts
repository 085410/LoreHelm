import type { Agent, AgentWorkbenchConfig, WorkflowModel } from '@lorehelm/data-provider';

export const rateWeaveResumeParam = 'resumeRateweave';

export type RateWeaveDraft = {
  name: string;
  description: string;
  greeting: string;
  instructions: string;
  bindings: NonNullable<Agent['skillBindings']>;
  ontologySourceIds: NonNullable<Agent['ontologySourceIds']>;
  builtinTools: NonNullable<Agent['builtinTools']>;
  avatar: AgentWorkbenchConfig['avatar'];
  model?: WorkflowModel;
  dirty: boolean;
};

export const rateWeaveDraftKey = (
  tenantId: string | undefined,
  userId: string | undefined,
  scope: 'PLATFORM' | 'TENANT',
  id: string,
) => `lorehelm-rateweave-draft:v1:${tenantId ?? ''}:${userId ?? ''}:${scope}:${id}`;

export function readRateWeaveDraft(key: string): RateWeaveDraft | undefined {
  try {
    const draft: RateWeaveDraft | null = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (
      !draft ||
      typeof draft.name !== 'string' ||
      typeof draft.description !== 'string' ||
      typeof draft.greeting !== 'string' ||
      typeof draft.instructions !== 'string' ||
      !Array.isArray(draft.bindings) ||
      !Array.isArray(draft.ontologySourceIds) ||
      !Array.isArray(draft.builtinTools) ||
      !draft.avatar ||
      typeof draft.dirty !== 'boolean'
    )
      return;
    return draft;
  } catch {
    return;
  }
}

export function writeRateWeaveDraft(key: string, draft: RateWeaveDraft): void {
  sessionStorage.setItem(key, JSON.stringify(draft));
}

export function clearRateWeaveDraft(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    return;
  }
}
