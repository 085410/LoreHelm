import { createHash } from 'node:crypto';
import { fingerprintMCPToolContract } from './catalog';
import { fingerprintMCPToolSchema } from './runtime/capabilities';
import type {
  BusinessSkill,
  BusinessSkillRevision,
  ContextDimensionCatalog,
  MCPToolContractSnapshot,
} from '@lorehelm/data-schemas';

export type SkillMigrationSnapshot = Pick<
  BusinessSkill,
  'name' | 'ownershipScope' | 'tenantId' | 'status'
> & {
  id: string;
  updatedAt: string;
  publishedRevisionId?: string;
  draftRevisionId?: string;
};
export type SkillMigrationRevision = Pick<
  BusinessSkillRevision,
  | 'state'
  | 'instructions'
  | 'routingDescriptor'
  | 'resources'
  | 'requiredCapabilities'
  | 'toolMembers'
> & { id: string; skillId: string; updatedAt: string };
export type SkillMigrationReference = {
  id: string;
  kind: 'ASSISTANT' | 'CATALOG';
  skillId: string;
  revisionId?: string;
  tenantId?: string;
  updatedAt?: string;
};
export type SkillMigrationMapping = {
  id: string;
  capabilityKey: string;
  ownershipScope: 'PLATFORM' | 'TENANT';
  tenantId?: string;
  status: string;
  contractFingerprint: string;
  updatedAt: string;
  version: number;
};
export type SkillMigrationDistribution = {
  catalogId: string;
  entitlementId: string;
  tenantId: string;
  agentId: string;
  agentObjectId: string;
  updatedAt: string;
};
export type SkillMigrationInput = {
  scope: 'PLATFORM' | 'TENANT';
  tenantId?: string;
  sourceSkillId: string;
  targetSkillId: string;
  sourceResourceKey: string;
  targetResourceKey: string;
  assistantIds: string[];
  mappingIds: string[];
  skills: SkillMigrationSnapshot[];
  revisions: SkillMigrationRevision[];
  references: SkillMigrationReference[];
  mappings: SkillMigrationMapping[];
  distributions?: SkillMigrationDistribution[];
  businessRulesConfirmed?: boolean;
  liveContractsConfirmed?: boolean;
};
export type SkillMigrationStep =
  | 'REVALIDATE_SNAPSHOTS_AND_LIVE_CONTRACTS'
  | 'CONFIRM_MAPPING_CONTRACTS'
  | 'CREATE_TARGET_DRAFT_WITH_SCENARIO_RULES'
  | 'PUBLISH_NEW_TARGET_REVISION'
  | 'REPLACE_ALLOWLISTED_UNPINNED_BINDINGS_THROUGH_SERVICES'
  | 'RECHECK_ALL_REFERENCES_BEFORE_SOURCE_DISABLE';
type SkillMigrationPlanSnapshot = SkillMigrationSnapshot & {
  digest: string;
  revisionDigest?: string;
};
export type SkillMigrationPlan = {
  version: 1;
  mode: 'DRY_RUN';
  scope: SkillMigrationInput['scope'];
  tenantId?: string;
  allowlists: {
    skillIds: string[];
    assistantIds: string[];
    mappingIds: string[];
  };
  source: SkillMigrationPlanSnapshot | null;
  target: SkillMigrationPlanSnapshot | null;
  transfer: {
    sourceResourceKey: string;
    targetResourceKey: string;
    capabilityKeys: string[];
    sourceBaseInstructionsDigest: string;
    sourceResourceInstructionsDigest: string;
    targetInstructionsPreserved: boolean;
    businessRulePlacement:
      | 'APPEND_SOURCE_RULES_TO_TARGET_SCENARIO'
      | 'REQUIRES_REVIEW_OF_BASE_AND_RESOURCE_INSTRUCTIONS';
  };
  distributions: SkillMigrationDistribution[];
  mappings: SkillMigrationMapping[];
  references: SkillMigrationReference[];
  blockers: string[];
  steps: SkillMigrationStep[];
  rollback: string[];
  planDigest: string;
};
type SkillMigrationDimension = Pick<
  ContextDimensionCatalog,
  'key' | 'name' | 'ownershipScope' | 'tenantId' | 'values'
>;
export type SkillMigrationInventory = {
  status: 'MIGRATION_TARGET_REQUIRED';
  dimensions: SkillMigrationDimension[];
  skills: Array<
    SkillMigrationSnapshot & {
      revisionDigest?: string;
      instructionDigest: string;
      capabilityKeys: string[];
      resources: Array<{
        key: string;
        name: string;
        status: BusinessSkillRevision['resources'][number]['status'];
        conditions: BusinessSkillRevision['resources'][number]['conditions'];
        capabilityKeys: string[];
        instructionDigest: string;
      }>;
    }
  >;
  references: SkillMigrationReference[];
  nextAction: string;
};
export type SkillMigrationContractEvidence = {
  mappingId: string;
  toolName: string;
  storedFingerprint: string;
  snapshotFingerprint: string;
  snapshotOutputSchemaPresent: boolean;
  providers: Array<{
    providerId: string;
    kind: 'CATALOG' | 'MATERIALIZED';
    toolFound: boolean;
    outputSchemaPresent: boolean;
    fingerprint?: string;
    matchesMapping: boolean;
  }>;
  status: 'CONSISTENT_STORED_EVIDENCE' | 'CONTRACT_REFRESH_REQUIRES_CONFIRMATION';
};
const digest = (value: object | string) =>
  typeof value === 'string'
    ? createHash('sha256').update(value).digest('hex')
    : fingerprintMCPToolSchema(value);

/** Read-only planning. A plan grants no publication, binding or contract approval. */
export function planUnifiedSkillMigration(input: SkillMigrationInput): SkillMigrationPlan {
  const blockers: string[] = [];
  if (!input.businessRulesConfirmed) blockers.push('BUSINESS_RULE_PLACEMENT_UNCONFIRMED');
  if (!input.liveContractsConfirmed) blockers.push('LIVE_CONTRACT_EVIDENCE_UNCONFIRMED');
  if (input.scope === 'TENANT' && !input.tenantId) blockers.push('TENANT_SCOPE_REQUIRED');
  if (input.sourceSkillId === input.targetSkillId) blockers.push('SOURCE_TARGET_IDENTICAL');
  const snapshots = [input.sourceSkillId, input.targetSkillId].map((id) =>
    input.skills.find((skill) => skill.id === id),
  );
  const [source, target] = snapshots;
  const sourceRevision = input.revisions.find(
    (revision) =>
      revision.id === source?.publishedRevisionId && revision.skillId === input.sourceSkillId,
  );
  const targetRevision = input.revisions.find(
    (revision) =>
      revision.id === target?.publishedRevisionId && revision.skillId === input.targetSkillId,
  );
  for (const skill of snapshots) {
    if (!skill) {
      blockers.push('SKILL_NOT_FOUND');
      continue;
    }
    if (
      skill.ownershipScope !== input.scope ||
      (input.scope === 'TENANT' && skill.tenantId !== input.tenantId)
    )
      blockers.push('OWNERSHIP_MISMATCH');
    if (skill.draftRevisionId) blockers.push(`EXISTING_DRAFT:${skill.id}`);
    if (skill.status !== 'ACTIVE') blockers.push(`INACTIVE_SKILL:${skill.id}`);
  }
  if (!sourceRevision || !targetRevision) blockers.push('PUBLISHED_REVISION_NOT_FOUND');
  const sourceResource = sourceRevision?.resources.find(
    (resource) => resource.resourceKey === input.sourceResourceKey,
  );
  const targetResource = targetRevision?.resources.find(
    (resource) => resource.resourceKey === input.targetResourceKey,
  );
  if (!sourceResource || !targetResource) blockers.push('RESOURCE_KEY_NOT_FOUND');
  if (sourceResource && sourceResource.status !== 'ACTIVE')
    blockers.push('SOURCE_RESOURCE_NOT_ACTIVE');
  if (targetResource && targetResource.status !== 'ACTIVE')
    blockers.push('TARGET_RESOURCE_NOT_ACTIVE');
  if (
    sourceResource &&
    targetResource &&
    JSON.stringify(sourceResource.conditions) !== JSON.stringify(targetResource.conditions)
  )
    blockers.push('RESOURCE_CONDITIONS_REQUIRE_EXPLICIT_MAPPING');
  const requirements = [
    ...(sourceRevision?.requiredCapabilities ?? []),
    ...(sourceResource?.requiredCapabilities ?? []),
  ];
  const requirementKeys = new Set(requirements.map((requirement) => requirement.key));
  const mappings = input.mappings.filter((mapping) => requirementKeys.has(mapping.capabilityKey));
  if (!mappings.length && requirements.length) blockers.push('DEPENDENCY_MAPPING_EVIDENCE_MISSING');
  for (const mapping of mappings) {
    if (!input.mappingIds.includes(mapping.id))
      blockers.push(`MAPPING_NOT_ALLOWLISTED:${mapping.id}`);
    if (mapping.status !== 'ACTIVE') blockers.push(`MAPPING_NOT_ACTIVE:${mapping.id}`);
    if (
      mapping.ownershipScope !== input.scope ||
      (input.scope === 'TENANT' && mapping.tenantId !== input.tenantId)
    )
      blockers.push(`MAPPING_OWNERSHIP_MISMATCH:${mapping.id}`);
  }
  for (const member of sourceRevision?.toolMembers ?? []) {
    if (!input.mappingIds.includes(member.mappingId))
      blockers.push(`FIXED_MEMBER_NOT_ALLOWLISTED:${member.mappingId}`);
  }
  const references = input.references.filter(
    (reference) => reference.skillId === input.sourceSkillId,
  );
  for (const reference of references) {
    if (reference.revisionId) blockers.push(`PINNED_REFERENCE:${reference.kind}:${reference.id}`);
    if (!input.assistantIds.includes(reference.id))
      blockers.push(`REFERENCE_NOT_ALLOWLISTED:${reference.kind}:${reference.id}`);
  }
  for (const distribution of input.distributions ?? []) {
    if (!input.assistantIds.includes(distribution.agentId))
      blockers.push(`DISTRIBUTION_NOT_ALLOWLISTED:${distribution.agentId}`);
  }
  const plan: Omit<SkillMigrationPlan, 'planDigest'> = {
    version: 1,
    mode: 'DRY_RUN',
    scope: input.scope,
    tenantId: input.tenantId,
    allowlists: {
      skillIds: [input.sourceSkillId, input.targetSkillId],
      assistantIds: input.assistantIds,
      mappingIds: input.mappingIds,
    },
    source: source
      ? {
          ...source,
          digest: digest(source),
          revisionDigest: sourceRevision ? digest(sourceRevision) : undefined,
        }
      : null,
    target: target
      ? {
          ...target,
          digest: digest(target),
          revisionDigest: targetRevision ? digest(targetRevision) : undefined,
        }
      : null,
    transfer: {
      sourceResourceKey: input.sourceResourceKey,
      targetResourceKey: input.targetResourceKey,
      capabilityKeys: [...requirementKeys],
      sourceBaseInstructionsDigest: digest(sourceRevision?.instructions ?? ''),
      sourceResourceInstructionsDigest: digest(sourceResource?.content ?? ''),
      targetInstructionsPreserved: true,
      businessRulePlacement: input.businessRulesConfirmed
        ? 'APPEND_SOURCE_RULES_TO_TARGET_SCENARIO'
        : 'REQUIRES_REVIEW_OF_BASE_AND_RESOURCE_INSTRUCTIONS',
    },
    distributions: input.distributions ?? [],
    mappings: mappings.slice().sort((a, b) => a.id.localeCompare(b.id)),
    references: references.slice().sort((a, b) => a.id.localeCompare(b.id)),
    blockers: [...new Set(blockers)].sort(),
    steps: [
      'REVALIDATE_SNAPSHOTS_AND_LIVE_CONTRACTS',
      'CONFIRM_MAPPING_CONTRACTS',
      'CREATE_TARGET_DRAFT_WITH_SCENARIO_RULES',
      'PUBLISH_NEW_TARGET_REVISION',
      'REPLACE_ALLOWLISTED_UNPINNED_BINDINGS_THROUGH_SERVICES',
      'RECHECK_ALL_REFERENCES_BEFORE_SOURCE_DISABLE',
    ],
    rollback: [
      'RESTORE_SAVED_BINDINGS_THROUGH_AUTHORIZED_SERVICE',
      'REPUBLISH_ORIGINAL_TARGET_REVISION_CONTENT_AS_NEW_REVISION_THROUGH_AUTHORIZED_SERVICE',
      'DO_NOT_REENABLE_DRIFTED_CONTRACTS',
    ],
  };
  return { ...plan, planDigest: digest(plan) };
}

export type SkillMigrationCheckpoint = {
  planDigest: string;
  completed: Array<{ step: SkillMigrationStep; receipt: string }>;
};
export type SkillMigrationAdapters = {
  revalidate: (plan: SkillMigrationPlan, checkpoint: SkillMigrationCheckpoint) => Promise<boolean>;
  applyStep: (
    step: SkillMigrationStep,
    plan: SkillMigrationPlan,
    checkpoint: SkillMigrationCheckpoint,
  ) => Promise<string>;
  hasSourceReferences: (sourceSkillId: string) => Promise<boolean>;
  saveCheckpoint: (checkpoint: SkillMigrationCheckpoint) => Promise<void>;
};

/** Executes only a reviewed plan through authorized service adapters; never edits database documents. */
export async function executeUnifiedSkillMigration(
  plan: SkillMigrationPlan,
  adapters: SkillMigrationAdapters,
  checkpoint: SkillMigrationCheckpoint = { planDigest: plan.planDigest, completed: [] },
): Promise<SkillMigrationCheckpoint> {
  if (plan.blockers.length) throw new Error(`Migration blocked: ${plan.blockers.join(', ')}`);
  if (checkpoint.planDigest !== plan.planDigest)
    throw new Error('Migration checkpoint belongs to a different plan');
  let current = checkpoint;
  for (const step of plan.steps) {
    if (current.completed.some((entry) => entry.step === step)) continue;
    if (!(await adapters.revalidate(plan, current)))
      throw new Error('Migration stopped: optimistic concurrency or contract verification failed');
    if (
      step === 'RECHECK_ALL_REFERENCES_BEFORE_SOURCE_DISABLE' &&
      (await adapters.hasSourceReferences(plan.allowlists.skillIds[0]))
    )
      throw new Error('Source skill still has references; disable is blocked');
    const receipt = await adapters.applyStep(step, plan, current);
    current = { ...current, completed: [...current.completed, { step, receipt }] };
    await adapters.saveCheckpoint(current);
  }
  return current;
}

export function describeUnifiedSkillMigrationInventory(input: {
  skills: SkillMigrationSnapshot[];
  revisions: SkillMigrationRevision[];
  references: SkillMigrationReference[];
  dimensions?: SkillMigrationDimension[];
}): SkillMigrationInventory {
  return {
    status: 'MIGRATION_TARGET_REQUIRED',
    dimensions: input.dimensions ?? [],
    skills: input.skills.map((skill) => {
      const revision = input.revisions.find((entry) => entry.id === skill.publishedRevisionId);
      return {
        ...skill,
        revisionDigest: revision ? digest(revision) : undefined,
        instructionDigest: digest(revision?.instructions ?? ''),
        capabilityKeys: revision?.requiredCapabilities.map((requirement) => requirement.key) ?? [],
        resources:
          revision?.resources.map((resource) => ({
            key: resource.resourceKey,
            name: resource.name,
            status: resource.status,
            conditions: resource.conditions,
            capabilityKeys:
              resource.requiredCapabilities?.map((requirement) => requirement.key) ?? [],
            instructionDigest: digest(resource.content),
          })) ?? [],
      };
    }),
    references: input.references,
    nextAction:
      'Confirm explicit source-to-business-skill resource mappings and ordinary-query coverage; do not merge provinces or guess by name.',
  };
}

export function describeUnifiedSkillContractEvidence(input: {
  mappings: Array<
    SkillMigrationMapping & {
      providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER';
      providerId: string;
      toolName: string;
      contractSnapshot: MCPToolContractSnapshot;
    }
  >;
  providers: Array<{
    id: string;
    kind: 'CATALOG' | 'MATERIALIZED';
    providerId: string;
    tools: Array<Omit<MCPToolContractSnapshot, 'capturedAt'>>;
  }>;
}): SkillMigrationContractEvidence[] {
  return input.mappings.map((mapping) => {
    const identity = { providerKind: mapping.providerKind, providerId: mapping.providerId };
    const snapshots = input.providers
      .filter((provider) => provider.providerId === mapping.providerId)
      .map((provider) => {
        const tool = provider.tools.find((contract) => contract.toolName === mapping.toolName);
        const fingerprint = tool ? fingerprintMCPToolContract(tool, identity) : undefined;
        return {
          providerId: provider.id,
          kind: provider.kind,
          toolFound: Boolean(tool),
          outputSchemaPresent: Boolean(tool?.outputSchema),
          fingerprint,
          matchesMapping: fingerprint === mapping.contractFingerprint,
        };
      });
    return {
      mappingId: mapping.id,
      toolName: mapping.toolName,
      storedFingerprint: mapping.contractFingerprint,
      snapshotFingerprint: fingerprintMCPToolContract(mapping.contractSnapshot, identity),
      snapshotOutputSchemaPresent: Boolean(mapping.contractSnapshot.outputSchema),
      providers: snapshots,
      status:
        snapshots.length && snapshots.every((snapshot) => snapshot.matchesMapping)
          ? 'CONSISTENT_STORED_EVIDENCE'
          : 'CONTRACT_REFRESH_REQUIRES_CONFIRMATION',
    };
  });
}
