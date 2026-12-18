import type { AgentWorkbenchConfig } from '@lorehelm/data-provider';

export type EditorDraft = {
  assistantId: string;
  revision: number;
  config: AgentWorkbenchConfig;
  dirty: boolean;
  returnTo: string;
};
const prefix = 'lorehelm-agent-editor:v2:';
export const editorDraftKey = (
  tenantId: string | undefined,
  userId: string | undefined,
  id: string,
) => `${prefix}${tenantId ?? ''}:${userId ?? ''}:${id}`;

export function readEditorDraft(key: string): EditorDraft | undefined {
  try {
    const value: EditorDraft | null = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (
      !value ||
      !value.config ||
      value.config.mode !== 'workflow' ||
      !value.config.prompts ||
      !value.config.promptBindings ||
      !Number.isInteger(value.revision)
    )
      return;
    return value;
  } catch {
    return;
  }
}
export function writeEditorDraft(key: string, value: EditorDraft): void {
  sessionStorage.setItem(key, JSON.stringify(value));
}
export function clearEditorDraft(key: string): void {
  sessionStorage.removeItem(key);
}
export function updateEditorWorkflow(key: string, workflowId: string, revision: number): boolean {
  const draft = readEditorDraft(key);
  const reference = draft?.config.workflow;
  if (
    !draft ||
    reference?.kind !== 'draft' ||
    reference.workflowId !== workflowId ||
    reference.sourceAssistantId
  )
    return false;
  writeEditorDraft(key, {
    ...draft,
    dirty: draft.dirty || reference.revision !== revision,
    config: { ...draft.config, workflow: { ...reference, revision } },
  });
  return true;
}
