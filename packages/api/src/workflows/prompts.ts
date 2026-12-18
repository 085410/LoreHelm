import type { WorkflowInputBinding, WorkflowNode } from '@lorehelm/data-provider';
import { LOREHELM_ANSWER_GUIDANCE } from '~/prompts/lorehelm';
import { relaxedDelivery, RELAXED_ANSWER_GUIDANCE } from '~/agents/experience';
import { assertWorkflowPromptRole } from './validation';

type PromptNode = Extract<WorkflowNode, { type: 'llm' | 'agent' }>;

export function workflowAnswerGuidance(
  node: PromptNode,
  visible?: WorkflowInputBinding,
): string | undefined {
  if (
    visible?.kind !== 'node' ||
    visible.nodeId !== node.id ||
    visible.path !== 'text' ||
    node.config.promptRole === 'parameter_extraction' ||
    node.config.outputSchema ||
    node.config.finishOnToolResults
  )
    return;
  return relaxedDelivery() ? RELAXED_ANSWER_GUIDANCE : LOREHELM_ANSWER_GUIDANCE;
}

export function workflowNodePrompt(node: PromptNode): string {
  assertWorkflowPromptRole(node);
  const sections: PromptNode['config']['promptSections'] = node.config.promptSections;
  const parts: string[] = [node.config.prompt];
  if (sections?.goal) parts.push(`Task goal:\n${sections.goal}`);
  if (sections?.workflowInstructions)
    parts.push(`Parameter extraction instructions:\n${sections.workflowInstructions}`);
  if (sections?.constraints) parts.push(`Execution constraints:\n${sections.constraints}`);
  if (sections?.outputPreferences)
    parts.push(`Report output preferences:\n${sections.outputPreferences}`);
  return parts.join('\n\n');
}
