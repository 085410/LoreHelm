import type { Types } from 'mongoose';
import type { BusinessSkillRevision } from '@lorehelm/data-schemas';
import type { AssistantModelExecutionPrincipal } from '~/modelServices';
import type { ServerRequest } from '~/types';
import type { KnowledgePlan, KnowledgeRoutingContext } from '../../knowledgeBases/routing';

export type BusinessSkillRoutingAgent = {
  id: string;
  provider: string;
  model: string;
  sourceType?: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  tenantId?: string;
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings?: Array<{ skillId: string | Types.ObjectId; revisionId?: string | Types.ObjectId }>;
};

export type BusinessSkillRoutingSkillRecord = {
  _id: string | Types.ObjectId;
  name: string;
  description?: string;
  ownershipScope: 'PLATFORM' | 'TENANT';
  tenantId?: string;
  status: 'ACTIVE' | 'DISABLED';
  publishedRevisionId?: string | Types.ObjectId;
};

export type BusinessSkillRoutingRevisionRecord = {
  _id: string | Types.ObjectId;
  skillId: string | Types.ObjectId;
  state: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  routingDescriptor: string;
  requiredCapabilities?: BusinessSkillRevision['requiredCapabilities'];
  resources?: BusinessSkillRevision['resources'];
  toolMembers?: BusinessSkillRevision['toolMembers'];
};

export interface BusinessSkillRoutingRepository {
  findDependencyHints?(input: {
    capabilityKeys: string[];
    ownershipScope: 'PLATFORM' | 'TENANT';
    tenantId?: string;
  }): Promise<SkillRoutingDependency[]>;
  findOwnedSkillsByIds(input: {
    skillIds: Types.ObjectId[];
    ownershipScope: 'PLATFORM' | 'TENANT';
    tenantId?: string;
  }): Promise<BusinessSkillRoutingSkillRecord[]>;
  findPublishedRevisionsByIds(
    revisionIds: Types.ObjectId[],
  ): Promise<BusinessSkillRoutingRevisionRecord[]>;
}

export type BusinessSkillCandidateWarning = {
  code:
    | 'INVALID_BINDING'
    | 'DUPLICATE_BINDING'
    | 'BOUND_SKILL_UNAVAILABLE'
    | 'SKILL_DISABLED'
    | 'SKILL_UNPUBLISHED'
    | 'PUBLISHED_REVISION_UNAVAILABLE';
  skillId: string;
};

export type PinnedBusinessSkill = {
  skillId: string;
  revisionId: string;
  resolutionSource?: 'LATEST_PUBLISHED' | 'COMPLETED_TASK_PIN' | 'PENDING_TASK_PIN';
  routeToken: string;
  name: string;
  description?: string;
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  routingDescriptor: string;
  dependencies?: SkillRoutingDependency[];
};

/** Routing metadata is never an execution grant; runtime rechecks the published members and ACL. */
export type SkillRoutingDependency = {
  key: string;
  name: string;
  description: string;
  tools: string[];
};

export type BusinessSkillCandidateSet = {
  candidates: PinnedBusinessSkill[];
  warnings: BusinessSkillCandidateWarning[];
};

export type BusinessSkillRoutingDecision = {
  knowledgePlan?: KnowledgePlan;
  evidenceMode?: 'FETCH_REQUIRED' | 'USER_PROVIDED' | 'METHOD_ONLY';
} & (
  | {
      status: 'SELECTED';
      selectionSource?: 'CURRENT_MESSAGE' | 'FOLLOW_UP' | 'PENDING_CLARIFICATION';
      skillSwitch?: boolean;
      skillId: string;
      revisionId: string;
      routeToken: string;
      pinnedSkill: PinnedBusinessSkill;
      selectedSkills?: PinnedBusinessSkill[];
      candidateCount: number;
      warnings: BusinessSkillCandidateWarning[];
    }
  | {
      status: 'NONE';
      /** Independent method selection can still be a dependent follow-up. */
      selectionSource?: 'CURRENT_MESSAGE' | 'FOLLOW_UP';
      blockedReason?: 'INCOMPLETE_SKILL_COMPOSITION';
      candidateCount: number;
      warnings: BusinessSkillCandidateWarning[];
    }
  | {
      status: 'FAILED';
      failureCode:
        | 'ROUTER_BOUND_MODEL_REQUIRED'
        | 'ROUTER_PROVIDER_FAILURE'
        | 'ROUTER_TIMEOUT'
        | 'ROUTER_CANDIDATE_FAILURE'
        | 'ROUTER_INVALID_OUTPUT'
        | 'FOLLOW_UP_SKILL_UNAVAILABLE';
      candidateCount: number;
      warnings: BusinessSkillCandidateWarning[];
    }
);

export type BusinessSkillRouterModelRequest = {
  systemPrompt: string;
  userPrompt: string;
  agent: Pick<BusinessSkillRoutingAgent, 'provider' | 'model'>;
  principal: AssistantModelExecutionPrincipal;
  req: ServerRequest;
  signal?: AbortSignal;
  stage?: 'ROUTER' | 'CONTEXT';
  routingContext?: 'CURRENT_MESSAGE' | 'FOLLOW_UP';
  classification?: {
    attempt: number;
    previousFailure?: string;
    minimalParameters?: boolean;
  };
};

export type BusinessSkillRouterModelInvoker = (
  request: BusinessSkillRouterModelRequest,
) => Promise<string | BusinessSkillModelOutput>;

export type BusinessSkillModelOutput = {
  text: string;
  finishReason?: string;
  truncated: boolean;
  completionTokens?: number;
  reasoningTokens?: number;
};

export type BusinessSkillRoutingInput = {
  knowledgeRouting?: KnowledgeRoutingContext;
  agent: BusinessSkillRoutingAgent;
  currentUserMessage: string;
  conversationId?: string;
  principal: AssistantModelExecutionPrincipal;
  req: ServerRequest;
  signal?: AbortSignal;
  followUpTask?: {
    task: string;
    skill: PinnedBusinessSkill;
    skills?: PinnedBusinessSkill[];
  };
};

export type BusinessSkillRoutingDependencies = {
  repository?: BusinessSkillRoutingRepository;
  invokeModel?: BusinessSkillRouterModelInvoker;
  now?: () => number;
};
