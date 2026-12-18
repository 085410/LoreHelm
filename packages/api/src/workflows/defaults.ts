import { randomUUID } from 'crypto';
import { createWorkflowModels } from '@lorehelm/data-schemas';
import type { Model } from 'mongoose';
import type { IAgent } from '@lorehelm/data-schemas';
import type { Agent, WorkflowDefinition, WorkflowIdentity } from '@lorehelm/data-provider';
import { createWorkflowService } from './service';
import { workflowModelBindingDigest } from './binding';
import { ensureWorkflowIndexes } from './repository';
import { parseWorkflowDraft, WorkflowError } from './validation';
import { isPersonalAgentOwner } from '~/agents/authoring';

const defaultPrompt = '{{instructions}}\n\n{{text}}';
export function defaultWorkflowDefinition(instructions: string): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      {
        id: 'llm',
        name: 'Reply',
        type: 'llm',
        inputs: {
          instructions: { kind: 'literal', value: instructions },
          text: { kind: 'input', path: 'text' },
        },
        config: { prompt: defaultPrompt },
        position: { x: 80, y: 150 },
      },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        inputs: { text: { kind: 'node', nodeId: 'llm', path: 'text' } },
        config: {},
        position: { x: 380, y: 150 },
      },
    ],
    edges: [{ source: 'llm', target: 'output' }],
  };
}
export function createDefaultWorkflowService(mongoose: typeof import('mongoose')) {
  const workflows = createWorkflowService(mongoose);
  const models = createWorkflowModels(mongoose);
  const agents = mongoose.models.Agent as Model<IAgent>;
  const owned = (actor: WorkflowIdentity, agent: Agent) => {
    if (!agent.workflowRequired || !isPersonalAgentOwner(actor, agent))
      throw new WorkflowError('WORKFLOW_DEFAULT_OWNER_REQUIRED', 403);
  };
  return {
    async ensure(
      actor: WorkflowIdentity,
      agent: Agent,
    ): Promise<{ status: 'READY'; workflowId: string; versionId: string }> {
      owned(actor, agent);
      await ensureWorkflowIndexes(models);
      let workflowId = agent.defaultWorkflowId;
      if (!workflowId) {
        const claimed = await agents
          .findOneAndUpdate(
            {
              id: agent.id,
              tenantId: actor.tenantId,
              author: actor.userId,
              workflowRequired: true,
              $or: [{ defaultWorkflowId: { $exists: false } }, { defaultWorkflowId: null }],
            },
            { $set: { defaultWorkflowId: randomUUID() } },
            { new: true },
          )
          .lean();
        workflowId = claimed?.defaultWorkflowId;
        if (!workflowId)
          workflowId = (
            await agents
              .findOne({ id: agent.id, tenantId: actor.tenantId, author: actor.userId })
              .lean()
          )?.defaultWorkflowId;
      }
      if (!workflowId) throw new WorkflowError('WORKFLOW_DEFAULT_RESERVATION_FAILED', 409);
      const scope = { tenantId: actor.tenantId, ownerUserId: actor.userId, workflowId };
      if (!(await models.Draft.exists(scope))) {
        try {
          await models.Draft.create({
            ...scope,
            name: agent.name || 'Personal agent workflow',
            definitionJson: JSON.stringify(
              parseWorkflowDraft(defaultWorkflowDefinition(agent.instructions ?? '')),
            ),
            revision: 1,
            publishedCount: 0,
          });
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 11000)) throw error;
        }
      }
      const existing = await workflows.getBinding(actor, agent.id);
      if (existing?.mode === 'workflow' && existing.workflowId && existing.versionId)
        return { status: 'READY', workflowId: existing.workflowId, versionId: existing.versionId };
      const draft = await workflows.getDraft(actor, workflowId);
      const version = draft.publishedVersionId
        ? await workflows.getVersion(actor, draft.publishedVersionId)
        : await workflows.publish(actor, { workflowId, expectedRevision: draft.revision });
      await workflows.setBinding(actor, {
        assistantId: agent.id,
        mode: 'workflow',
        workflowId,
        versionId: version.versionId,
        expectedRevision: existing?.bindingVersion ?? 0,
        assistantConfigVersion: agent.configVersion ?? 0,
        modelBindingDigest: workflowModelBindingDigest(agent),
      });
      return { status: 'READY', workflowId, versionId: version.versionId };
    },
    async syncInstructions(actor: WorkflowIdentity, agent: Agent): Promise<boolean> {
      if (
        !agent.workflowRequired ||
        !agent.defaultWorkflowId ||
        !isPersonalAgentOwner(actor, agent)
      )
        return false;
      const binding = await workflows.getBinding(actor, agent.id);
      if (binding?.mode !== 'workflow' || binding.workflowId !== agent.defaultWorkflowId)
        return false;
      const draft = await workflows.getDraft(actor, agent.defaultWorkflowId);
      const node = draft.definition.nodes.find((value) => value.id === 'llm');
      if (
        draft.definition.nodes.length !== 2 ||
        draft.definition.edges.length !== 1 ||
        node?.type !== 'llm' ||
        node.config.prompt !== defaultPrompt ||
        node.inputs.instructions?.kind !== 'literal' ||
        typeof node.inputs.instructions.value !== 'string' ||
        node.inputs.text?.kind !== 'input' ||
        node.inputs.text.path !== 'text' ||
        draft.definition.edges[0].source !== 'llm' ||
        draft.definition.edges[0].target !== 'output' ||
        !draft.definition.nodes.some(
          (value) =>
            value.id === 'output' &&
            value.type === 'output' &&
            value.inputs.text?.kind === 'node' &&
            value.inputs.text.nodeId === 'llm' &&
            value.inputs.text.path === 'text',
        )
      )
        return false;
      if (node.inputs.instructions.value === (agent.instructions ?? '')) return false;
      const definition = {
        ...draft.definition,
        nodes: draft.definition.nodes.map((value) =>
          value.id === 'llm'
            ? {
                ...node,
                inputs: {
                  ...node.inputs,
                  instructions: { kind: 'literal' as const, value: agent.instructions ?? '' },
                },
              }
            : value,
        ),
      };
      await workflows.saveDraft(actor, {
        workflowId: draft.workflowId,
        name: draft.name,
        definition,
        expectedRevision: draft.revision,
      });
      return true;
    },
  };
}
