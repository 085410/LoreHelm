import { z } from 'zod';
import { workflowValueSchema } from '@lorehelm/data-provider';
import type { Agent, WorkflowNode } from '@lorehelm/data-provider';
import { WorkflowError } from './validation';

const parameter = z.union([z.number().finite(), z.string(), z.null()]).default(null);
const parameters = z
  .object({
    temperature: parameter,
    maxContextTokens: parameter,
    max_context_tokens: parameter,
    max_output_tokens: parameter,
    top_p: parameter,
    frequency_penalty: parameter,
    presence_penalty: parameter,
    useResponsesApi: z.boolean().optional(),
  })
  .catchall(workflowValueSchema);

export function workflowNodeAgent(
  agent: Agent | Pick<Agent, 'id' | 'name'>,
  node: Extract<WorkflowNode, { type: 'llm' | 'agent' }>,
): Agent {
  if (!node.config.model) throw new WorkflowError('WORKFLOW_NODE_MODEL_REQUIRED');
  const { provider, model, model_parameters } = node.config.model;
  return {
    description: null,
    created_at: 0,
    avatar: null,
    ...agent,
    provider,
    model,
    model_parameters: parameters.parse(model_parameters),
    modelServiceId: undefined,
    modelCredentialOwnerUserId: undefined,
    modelCredentialOwnerTenantId: undefined,
    ...node.config.modelCredential,
    tools: [],
    instructions: node.config.prompt,
  };
}
