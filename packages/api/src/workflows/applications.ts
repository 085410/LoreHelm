import { createHash } from 'node:crypto';
import { createWorkflowModels } from '@lorehelm/data-schemas';
import {
  PermissionBits,
  workflowConversation,
  createChatflowDefinition,
  normalizeChatflowDefinition,
} from '@lorehelm/data-provider';
import type {
  Agent,
  AgentWorkbench,
  AgentWorkbenchConfig,
  WorkflowDefinition,
  WorkflowIdentity,
} from '@lorehelm/data-provider';
import { createWorkbenchService } from './workbench';
import { createWorkflowService } from './service';
import { copyWorkflowDefinition } from './management';
import { applyWorkbenchPrompts } from './workbenchPrompts';
import { workflowAccess } from './access';
import { parseWorkflowDraft, WorkflowError } from './validation';
import { ensureWorkflowIndexes } from './repository';

export function applicationConfig(
  workbench: AgentWorkbench,
  workflow: { name: string; description?: string; definition: WorkflowDefinition },
): AgentWorkbenchConfig {
  const conversation = workflowConversation(workflow.definition);
  return {
    ...workbench.config,
    applicationVersion: 1,
    name: workflow.name,
    description: workflow.description ?? '',
    greeting: conversation.greeting ?? '',
    conversation_starters: conversation.conversationStarters ?? [],
  };
}

export async function openWorkflowApplication(
  mongoose: typeof import('mongoose'),
  identity: WorkflowIdentity,
  agent: Agent,
  options: { workflowId?: string; avatar?: AgentWorkbenchConfig['avatar'] } = {},
): Promise<AgentWorkbench> {
  const workbenches = createWorkbenchService(mongoose);
  const workflows = createWorkflowService(mongoose);
  const current = await workbenches.get(identity, agent);
  if (current.migration?.status === 'REQUIRED')
    throw new WorkflowError(current.migration.reason || 'WORKBENCH_MIGRATION_REQUIRED', 409);
  if (current.config.applicationVersion === 1 && current.config.workflow?.kind === 'draft') {
    await workflowAccess(
      mongoose,
      identity,
      current.config.workflow.workflowId,
      PermissionBits.EDIT,
    );
    return current;
  }
  const ref = current.config.workflow;
  const sourceId = options.workflowId || ref?.workflowId;
  let original: WorkflowDefinition | undefined;
  let sourceReference: AgentWorkbenchConfig['workflow'];
  if (sourceId) {
    await workflowAccess(mongoose, identity, sourceId, PermissionBits.EDIT);
    if (!options.workflowId && ref?.kind === 'published') {
      const source = await workflows.getVersion(identity, ref.versionId || '');
      if (source.workflowId !== sourceId) throw new WorkflowError('WORKFLOW_BINDING_INVALID');
      original = source.definition;
      sourceReference = ref;
    } else {
      const source = await workflows.getDraft(identity, sourceId);
      original = source.definition;
      sourceReference = { kind: 'draft', workflowId: sourceId, revision: source.revision };
    }
  }
  let definition = original
    ? normalizeChatflowDefinition(
        copyWorkflowDefinition(applyWorkbenchPrompts(original, current.config)),
      )
    : createChatflowDefinition();
  const start = definition.nodes.find((node) => node.type === 'entry');
  if (!start) throw new WorkflowError('WORKFLOW_START_REQUIRED');
  start.config = {
    greeting: start.config.greeting ?? current.config.greeting,
    conversationStarters:
      start.config.conversationStarters ?? current.config.conversation_starters.slice(0, 8),
  };
  definition = parseWorkflowDraft(definition);
  const hash = createHash('sha256')
    .update(`${identity.tenantId}:${agent.id}:application-v1`)
    .digest('hex');
  const workflowId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  const models = createWorkflowModels(mongoose);
  await ensureWorkflowIndexes(models);
  const ownerUserId = agent.author?.toString() || identity.userId;
  await models.Draft.updateOne(
    { tenantId: identity.tenantId, ownerUserId, workflowId },
    {
      $setOnInsert: {
        name: current.config.name,
        description: current.config.description.slice(0, 1000),
        revision: 1,
        publishedCount: 0,
        definitionJson: JSON.stringify(definition),
      },
    },
    { upsert: true },
  );
  const draft = await workflows.getDraft(identity, workflowId);
  try {
    return await workbenches.save(identity, agent.id, current.revision, {
      ...applicationConfig(current, draft),
      ...(sourceReference ? { applicationSource: sourceReference } : {}),
      ...(options.avatar ? { avatar: options.avatar } : {}),
      workflow: { kind: 'draft', workflowId, revision: draft.revision },
    });
  } catch (error) {
    const latest = await workbenches.get(identity, agent);
    if (latest.config.applicationVersion === 1 && latest.config.workflow?.workflowId === workflowId)
      return latest;
    throw error;
  }
}
