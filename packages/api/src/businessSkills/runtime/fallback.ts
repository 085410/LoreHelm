import mongoose from 'mongoose';
import type { BusinessSkillRevision } from '@lorehelm/data-schemas';
import type {
  BusinessSkillRoutingAgent,
  BusinessSkillRoutingDecision,
  BusinessSkillRoutingRepository,
  BusinessSkillRoutingSkillRecord,
} from './types';
import type { BusinessSkillRuntime } from './resources';
import {
  createMongooseBusinessSkillRoutingRepository,
  loadBusinessSkillCandidates,
} from './candidates';
import { boundedSkillRead, rethrowFatalSkillError } from './classification';
import { mergeFixedSkillToolMembers } from './resources';

export type FallbackRevision = Pick<
  BusinessSkillRevision,
  'skillId' | 'state' | 'resources' | 'requiredCapabilities' | 'toolMembers'
>;
type FallbackSource = {
  skillId: string;
  revisionId: string;
  requirements: BusinessSkillRevision['requiredCapabilities'];
  toolMembers: BusinessSkillRevision['toolMembers'];
  signature: string;
};
type FallbackInput = {
  agent: BusinessSkillRoutingAgent;
  decision?: BusinessSkillRoutingDecision;
  requestId?: string;
  signal?: AbortSignal;
  taskState?: {
    restateRequired?: boolean;
    expiredFollowUp?: boolean;
    clarificationStatus?: string;
  };
  /** Re-read the Assistant under the execution user, including its current binding and source. */
  revalidateBinding: (skillId: string) => Promise<boolean>;
};
type FallbackDependencies = {
  repository?: BusinessSkillRoutingRepository;
  revisions?: (skillId: string, revisionId: string) => Promise<FallbackRevision | null>;
};

function requirements(revision: FallbackRevision): BusinessSkillRevision['requiredCapabilities'] {
  return [
    ...(revision.requiredCapabilities ?? []),
    ...(revision.resources ?? [])
      .filter((resource) => resource.status === 'ACTIVE')
      .flatMap((resource) => resource.requiredCapabilities ?? []),
  ];
}

function signature(revision: FallbackRevision): string {
  return JSON.stringify({
    requirements: requirements(revision),
    toolMembers: revision.toolMembers ?? [],
  });
}

function owned(skill: BusinessSkillRoutingSkillRecord, agent: BusinessSkillRoutingAgent): boolean {
  if (agent.sourceType === 'PLATFORM_MANAGED')
    return skill.ownershipScope === 'PLATFORM' && !skill.tenantId;
  return skill.ownershipScope === 'TENANT' && skill.tenantId === agent.tenantId;
}

function distinctRequirements(
  sources: FallbackSource[],
): BusinessSkillRevision['requiredCapabilities'] {
  const result = new Map<string, BusinessSkillRevision['requiredCapabilities'][number]>();
  for (const source of sources)
    for (const requirement of source.requirements) {
      const identity = JSON.stringify([
        requirement.key,
        Object.entries(requirement.qualifiers ?? {})
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, values]) => [key, values ? [...values].sort() : null]),
      ]);
      if (!result.has(identity)) result.set(identity, requirement);
    }
  return [...result.values()];
}

/** Build a tool scope from published Assistant bindings without activating their instructions. */
export async function prepareAssistantFallbackRuntime(
  input: FallbackInput,
  dependencies: FallbackDependencies = {},
): Promise<BusinessSkillRuntime | undefined> {
  if (
    input.agent.toolExecutionMode !== 'SKILL_DERIVED' ||
    input.decision?.status !== 'NONE' ||
    input.decision.blockedReason ||
    input.taskState?.restateRequired ||
    ['INSUFFICIENT', 'CANCEL'].includes(input.taskState?.clarificationStatus ?? '') ||
    (input.taskState?.expiredFollowUp && input.decision.selectionSource !== 'CURRENT_MESSAGE') ||
    (input.agent.sourceType !== 'PLATFORM_MANAGED' && !input.agent.tenantId)
  )
    return;
  input.signal?.throwIfAborted();
  const repository = dependencies.repository ?? createMongooseBusinessSkillRoutingRepository();
  const candidates = await boundedSkillRead(
    () => loadBusinessSkillCandidates({ agent: input.agent, repository }),
    input.signal,
  );
  const readRevision =
    dependencies.revisions ??
    (async (skillId, revisionId) =>
      mongoose.models.BusinessSkillRevision.findOne({
        _id: revisionId,
        skillId,
        state: 'PUBLISHED',
      })
        .select(
          'skillId state resources.status resources.requiredCapabilities requiredCapabilities toolMembers',
        )
        .maxTimeMS(5000)
        .lean<FallbackRevision | null>());
  const reads = await Promise.all(
    candidates.candidates.map(async (candidate): Promise<FallbackSource | undefined> => {
      try {
        if (
          !(await boundedSkillRead(() => input.revalidateBinding(candidate.skillId), input.signal))
        )
          return;
        const revision = await boundedSkillRead(
          () => readRevision(candidate.skillId, candidate.revisionId),
          input.signal,
        );
        if (
          !revision ||
          revision.state !== 'PUBLISHED' ||
          String(revision.skillId) !== candidate.skillId
        )
          return;
        return {
          skillId: candidate.skillId,
          revisionId: candidate.revisionId,
          requirements: structuredClone(requirements(revision)),
          toolMembers: structuredClone(revision.toolMembers ?? []),
          signature: signature(revision),
        };
      } catch (error) {
        rethrowFatalSkillError(error, input.signal);
        return;
      }
    }),
  );
  let retained = reads.filter((source): source is FallbackSource => source !== undefined);
  if (!retained.length) return;
  const initialMembers = new Map(
    mergeFixedSkillToolMembers(retained).members.map((member) => [
      member.mappingId,
      member.contractFingerprint,
    ]),
  );
  const runtime: BusinessSkillRuntime = {
    mode: 'ASSISTANT_FALLBACK',
    fallbackSources: [],
    requestId: input.requestId,
    fragment: '',
    status: 'BASE',
    matchedCount: 0,
    skillId: retained[0].skillId,
    revisionId: retained[0].revisionId,
    ownershipScope: input.agent.sourceType === 'PLATFORM_MANAGED' ? 'PLATFORM' : 'TENANT',
    ...(input.agent.sourceType === 'PLATFORM_MANAGED' ? {} : { tenantId: input.agent.tenantId }),
    requiredCapabilities: [],
    toolMembers: [],
    taskContext: [],
    revalidate: async () => {
      input.signal?.throwIfAborted();
      const checked = retained;
      const current = await boundedSkillRead(
        () =>
          repository.findOwnedSkillsByIds({
            skillIds: checked.map((source) => new mongoose.Types.ObjectId(source.skillId)),
            ownershipScope: runtime.ownershipScope,
            ...(runtime.ownershipScope === 'TENANT' ? { tenantId: input.agent.tenantId } : {}),
          }),
        input.signal,
      );
      const byId = new Map(current.map((skill) => [String(skill._id), skill]));
      const checks = await Promise.all(
        checked.map(async (source) => {
          const skill = byId.get(source.skillId);
          if (
            !skill ||
            !owned(skill, input.agent) ||
            skill.status !== 'ACTIVE' ||
            String(skill.publishedRevisionId) !== source.revisionId
          )
            return;
          try {
            if (
              !(await boundedSkillRead(() => input.revalidateBinding(source.skillId), input.signal))
            )
              return;
            const revision = await boundedSkillRead(
              () => readRevision(source.skillId, source.revisionId),
              input.signal,
            );
            if (
              revision?.state === 'PUBLISHED' &&
              String(revision.skillId) === source.skillId &&
              signature(revision) === source.signature
            )
              return source.skillId;
          } catch (error) {
            rethrowFatalSkillError(error, input.signal);
          }
          return;
        }),
      );
      const valid = new Set(checks);
      retained = retained.filter((source) => valid.has(source.skillId));
      refresh();
      return retained.length > 0;
    },
  };
  const refresh = () => {
    runtime.requiredCapabilities = distinctRequirements(retained);
    runtime.toolMembers = mergeFixedSkillToolMembers(retained).members.filter(
      (member) => initialMembers.get(member.mappingId) === member.contractFingerprint,
    );
    runtime.fallbackSources = retained.map(({ skillId, revisionId }) => ({ skillId, revisionId }));
  };
  refresh();
  return (await runtime.revalidate()) ? runtime : undefined;
}
