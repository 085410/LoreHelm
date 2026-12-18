import { z } from 'zod';
import { routeSourceSkills } from './sources';
import type {
  BusinessSkillCandidateSet,
  BusinessSkillRouterModelInvoker,
  BusinessSkillRoutingDecision,
  BusinessSkillRoutingInput,
} from './types';
import { buildBusinessSkillRoutingPrompt } from './routingPrompt';
import { classifyBusinessSkill, businessSkillRoutingFailure } from './classification';
import { knowledgePlanSchema } from '../../knowledgeBases/routing';

const selectionSchema = z
  .object({
    selection: z.string(),
    knowledge: knowledgePlanSchema.optional(),
  })
  .strict();

export async function routeBusinessSkillCandidates(input: {
  routingInput: BusinessSkillRoutingInput;
  candidateSet: BusinessSkillCandidateSet;
  invokeModel: BusinessSkillRouterModelInvoker;
}): Promise<BusinessSkillRoutingDecision> {
  if (input.routingInput.agent.toolExecutionMode === 'SKILL_DERIVED')
    return routeSourceSkills(input);
  const { candidates, warnings } = input.candidateSet;
  const base = { candidateCount: candidates.length, warnings };
  input.routingInput.signal?.throwIfAborted();
  if (
    (!candidates.length &&
      !input.routingInput.followUpTask &&
      !input.routingInput.knowledgeRouting) ||
    !input.routingInput.currentUserMessage.trim()
  )
    return { status: 'NONE', ...base };
  if (
    input.routingInput.principal.credentialSource !== 'MODEL_SERVICE' ||
    !input.routingInput.principal.modelService
  ) {
    return { status: 'FAILED', failureCode: 'ROUTER_BOUND_MODEL_REQUIRED', ...base };
  }
  const prompt = buildBusinessSkillRoutingPrompt({
    candidates,
    currentUserMessage: input.routingInput.currentUserMessage,
    knowledgeRouting: input.routingInput.knowledgeRouting,
    ...(input.routingInput.followUpTask
      ? {
          followUpTask: {
            task: input.routingInput.followUpTask.task,
            skill: input.routingInput.followUpTask.skill,
          },
        }
      : {}),
  });
  const allowed = new Set([
    'NONE',
    ...candidates.map((candidate) => candidate.routeToken),
    ...(prompt.followUpRouteToken ? [prompt.followUpRouteToken] : []),
  ]);
  const result = await classifyBusinessSkill({
    request: {
      ...input.routingInput,
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      routingContext: input.routingInput.followUpTask ? 'FOLLOW_UP' : 'CURRENT_MESSAGE',
      stage: 'ROUTER',
    },
    invoke: input.invokeModel,
    validate(value) {
      const parsed = selectionSchema.safeParse(value);
      if (!parsed.success || !allowed.has(parsed.data.selection)) return undefined;
      if (input.routingInput.knowledgeRouting && !parsed.data.knowledge) return undefined;
      return parsed.data;
    },
  });
  if (result.value === undefined)
    return {
      status: 'FAILED',
      ...base,
      failureCode: businessSkillRoutingFailure(result.failure),
    };
  const knowledgePlan = result.value.knowledge;
  if (result.value.selection === 'NONE') return { status: 'NONE', ...base, knowledgePlan };
  const isFollowUp = result.value.selection === prompt.followUpRouteToken;
  if (isFollowUp && !input.routingInput.followUpTask)
    return { status: 'FAILED', ...base, failureCode: 'ROUTER_INVALID_OUTPUT' };
  const selectedRouteToken = isFollowUp
    ? input.routingInput.followUpTask!.skill.routeToken
    : result.value.selection;
  const pinnedSkill = candidates.find((candidate) => candidate.routeToken === selectedRouteToken);
  if (!pinnedSkill)
    return {
      status: 'FAILED',
      ...base,
      failureCode: isFollowUp ? 'FOLLOW_UP_SKILL_UNAVAILABLE' : 'ROUTER_INVALID_OUTPUT',
    };
  const previousSkillId = input.routingInput.followUpTask?.skill.skillId;
  const skillSwitch = Boolean(previousSkillId && previousSkillId !== pinnedSkill.skillId);
  return {
    status: 'SELECTED',
    knowledgePlan,
    selectionSource: isFollowUp ? 'FOLLOW_UP' : 'CURRENT_MESSAGE',
    ...(skillSwitch ? { skillSwitch: true } : {}),
    ...base,
    skillId: pinnedSkill.skillId,
    revisionId: pinnedSkill.revisionId,
    routeToken: pinnedSkill.routeToken,
    pinnedSkill,
  };
}
