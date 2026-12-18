import mongoose from 'mongoose';
import { logger } from '@lorehelm/data-schemas';
import type {
  BusinessSkillCandidateSet,
  BusinessSkillRoutingDecision,
  BusinessSkillRoutingDependencies,
  BusinessSkillRoutingInput,
  PinnedBusinessSkill,
} from './types';
import {
  createMongooseBusinessSkillRoutingRepository,
  loadBusinessSkillCandidates,
  logBusinessSkillRevisionResolution,
} from './candidates';
import { rethrowFatalSkillError, boundedSkillRead, businessSkillRequestId } from './classification';
import { invokeBusinessSkillRouterModel } from './model';
import { routeBusinessSkillCandidates } from './router';

async function pinFollowUpRevision(input: {
  routingInput: BusinessSkillRoutingInput;
  candidateSet: BusinessSkillCandidateSet;
  repository: NonNullable<BusinessSkillRoutingDependencies['repository']>;
}): Promise<{ routingInput: BusinessSkillRoutingInput; candidateSet: BusinessSkillCandidateSet }> {
  const previous = input.routingInput.followUpTask;
  if (!previous) return { routingInput: input.routingInput, candidateSet: input.candidateSet };
  const current = input.candidateSet.candidates.find(
    (candidate) => candidate.skillId === previous.skill.skillId,
  );
  const unavailable = (
    reason: 'SKILL_NOT_BOUND' | 'REVISION_UNAVAILABLE',
  ): {
    routingInput: BusinessSkillRoutingInput;
    candidateSet: BusinessSkillCandidateSet;
  } => {
    logger.info(
      `[BusinessSkillContinuation] ${JSON.stringify({
        stage: 'TASK_REVISION_UNAVAILABLE',
        conversationId: input.routingInput.conversationId,
        assistantId: input.routingInput.agent.id,
        skillId: previous.skill.skillId,
        revisionId: previous.skill.revisionId,
        reason,
      })}`,
    );
    return {
      routingInput: {
        ...input.routingInput,
        followUpTask: {
          ...previous,
          skill: { ...previous.skill, routeToken: 'PREVIOUS_SKILL_UNAVAILABLE' },
        },
      },
      candidateSet: input.candidateSet,
    };
  };
  if (!current || !mongoose.isObjectIdOrHexString(previous.skill.revisionId)) {
    logger.info(
      `[BusinessSkillContinuation] ${JSON.stringify({
        stage: 'TASK_REVISION_UNAVAILABLE',
        conversationId: input.routingInput.conversationId,
        assistantId: input.routingInput.agent.id,
        skillId: previous.skill.skillId,
        revisionId: previous.skill.revisionId,
        reason: 'SKILL_NOT_BOUND',
      })}`,
    );
    return {
      routingInput: { ...input.routingInput, followUpTask: undefined },
      candidateSet: input.candidateSet,
    };
  }
  const revisions = await boundedSkillRead(
    () =>
      input.repository.findPublishedRevisionsByIds([
        new mongoose.Types.ObjectId(previous.skill.revisionId),
      ]),
    input.routingInput.signal,
  );
  const revision = revisions.find(
    (item) =>
      String(item._id) === previous.skill.revisionId &&
      String(item.skillId) === previous.skill.skillId &&
      item.state !== 'DRAFT',
  );
  if (!revision) return unavailable('REVISION_UNAVAILABLE');
  const pinned: PinnedBusinessSkill = {
    ...previous.skill,
    dependencies: current.dependencies?.filter((dependency) =>
      [
        ...(revision.requiredCapabilities ?? []),
        ...(revision.resources ?? [])
          .filter((resource) => resource.status === 'ACTIVE')
          .flatMap((resource) => resource.requiredCapabilities ?? []),
      ].some(({ key }) => key === dependency.key),
    ),
    routeToken: current.routeToken,
    resolutionSource: 'COMPLETED_TASK_PIN',
  };
  return {
    routingInput: {
      ...input.routingInput,
      followUpTask: { ...previous, skill: pinned },
    },
    candidateSet: {
      ...input.candidateSet,
      candidates: input.candidateSet.candidates.map((candidate) =>
        candidate.skillId === pinned.skillId ? pinned : candidate,
      ),
    },
  };
}

export async function routeBusinessSkillRequest(
  input: BusinessSkillRoutingInput,
  dependencies: BusinessSkillRoutingDependencies = {},
): Promise<BusinessSkillRoutingDecision> {
  const startedAt = (dependencies.now ?? Date.now)();
  const repository = dependencies.repository ?? createMongooseBusinessSkillRoutingRepository();
  input.signal?.throwIfAborted();
  let decision: BusinessSkillRoutingDecision;
  try {
    const candidateSet = await boundedSkillRead(
      () => loadBusinessSkillCandidates({ agent: input.agent, repository }),
      input.signal,
    );
    const routed = await pinFollowUpRevision({ routingInput: input, candidateSet, repository });
    if (input.agent.toolExecutionMode === 'SKILL_DERIVED' && input.followUpTask?.skills) {
      const pinned = [];
      for (const skill of input.followUpTask.skills) {
        const item = await pinFollowUpRevision({
          routingInput: { ...input, followUpTask: { ...input.followUpTask, skill } },
          candidateSet: routed.candidateSet,
          repository,
        });
        routed.candidateSet = item.candidateSet;
        if (item.routingInput.followUpTask?.skill.routeToken !== 'PREVIOUS_SKILL_UNAVAILABLE') {
          const current = item.candidateSet.candidates.find(
            (candidate) => candidate.skillId === skill.skillId,
          );
          if (current) pinned.push(current);
        }
      }
      routed.routingInput = { ...input, followUpTask: { ...input.followUpTask, skills: pinned } };
    }
    decision = await routeBusinessSkillCandidates({
      routingInput: routed.routingInput,
      candidateSet: routed.candidateSet,
      invokeModel: dependencies.invokeModel ?? invokeBusinessSkillRouterModel,
    });
    if (decision.status === 'SELECTED' && decision.selectionSource !== 'FOLLOW_UP') {
      const latestById = new Map(candidateSet.candidates.map((skill) => [skill.skillId, skill]));
      const selected = (decision.selectedSkills ?? [decision.pinnedSkill]).map((skill) => {
        const latest = latestById.get(skill.skillId);
        if (!latest) throw new Error('SELECTED_SKILL_UNAVAILABLE');
        return latest;
      });
      const primary = selected[0];
      decision = {
        ...decision,
        skillId: primary.skillId,
        revisionId: primary.revisionId,
        routeToken: primary.routeToken,
        pinnedSkill: primary,
        ...(decision.selectedSkills ? { selectedSkills: selected } : {}),
      };
    }
  } catch (error) {
    rethrowFatalSkillError(error, input.signal);
    decision = {
      status: 'FAILED',
      failureCode: 'ROUTER_CANDIDATE_FAILURE',
      candidateCount: 0,
      warnings: [],
    };
  }
  const latencyMs = Math.max(0, (dependencies.now ?? Date.now)() - startedAt);
  if (decision.status === 'SELECTED') {
    logBusinessSkillRevisionResolution(
      input.agent.id,
      decision.selectedSkills ?? [decision.pinnedSkill],
    );
  }

  const telemetry = {
    requestId: businessSkillRequestId(input.req),
    assistantId: input.agent.id,
    conversationId: input.conversationId,
    taskContextPresent: Boolean(input.followUpTask),
    candidateCount: decision.candidateCount,
    selectionStatus: decision.status,
    ...(decision.status === 'SELECTED'
      ? {
          selectedSkillId: decision.skillId,
          selectedRevisionId: decision.revisionId,
          resolutionSource: decision.pinnedSkill.resolutionSource,
          selectedSkillName: decision.pinnedSkill.name,
          activeSkills: (decision.selectedSkills ?? [decision.pinnedSkill]).map((skill) => ({
            category: skill.role ?? 'LEGACY',
            skillId: skill.skillId,
            revisionId: skill.revisionId,
          })),
          selectionSource: decision.selectionSource ?? 'CURRENT_MESSAGE',
          ...(input.followUpTask
            ? {
                previousSkillId: input.followUpTask.skill.skillId,
                skillSwitch: decision.skillId !== input.followUpTask.skill.skillId,
              }
            : {}),
        }
      : {}),
    ...(decision.status !== 'SELECTED' && input.followUpTask
      ? { previousSkillId: input.followUpTask.skill.skillId, skillSwitch: false }
      : {}),
    ...(decision.status === 'FAILED' ? { failureCode: decision.failureCode } : {}),
    ...(decision.status === 'NONE' && decision.blockedReason
      ? { blockedReason: decision.blockedReason }
      : {}),
    warningCodes: decision.warnings.map((warning) => warning.code),
    routerLatencyMs: latencyMs,
  };
  logger.info(`[BusinessSkillRouting] ${JSON.stringify(telemetry)}`);
  return decision;
}
