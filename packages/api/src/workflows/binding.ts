import { workflowValueSchema } from '@lorehelm/data-provider';
import type { Agent, WorkflowBinding } from '@lorehelm/data-provider';
import { captureAssistantModelExecutionIdentity } from '~/modelServices/service';
import { assertSafeValue, workflowDigest, WorkflowError } from './validation';

export function workflowModelBindingDigest(agent: Agent): string {
  const parameters = workflowValueSchema.parse(agent.model_parameters ?? {});
  assertSafeValue(parameters);
  return workflowDigest({ ...captureAssistantModelExecutionIdentity(agent), parameters });
}
export function assertWorkflowModelBinding(binding: WorkflowBinding, agent: Agent): void {
  if (binding.modelBindingDigest) {
    if (workflowModelBindingDigest(agent) !== binding.modelBindingDigest)
      throw new WorkflowError('WORKFLOW_MODEL_BINDING_CHANGED', 409);
    return;
  }
  if (
    binding.assistantConfigVersion !== undefined &&
    (agent.configVersion ?? 0) !== binding.assistantConfigVersion
  )
    throw new WorkflowError('WORKFLOW_ASSISTANT_VERSION_CHANGED', 409);
}
