import type mongoose from 'mongoose';
import type { Model } from 'mongoose';
import { z } from 'zod';
import { workflowDomainConfigSchema } from '@lorehelm/data-provider';
import type {
  WorkflowDomainConfig,
  WorkflowDomainDetail,
  WorkflowDomainSummary,
  WorkflowIdentity,
  WorkflowObject,
  WorkflowValue,
} from '@lorehelm/data-provider';
import type {
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityCatalog,
  ICapabilityToolMapping,
} from '@lorehelm/data-schemas';
import { fingerprintMCPToolContract } from '../businessSkills/fingerprint';
import { assertSafeValue, workflowDigest, WorkflowError } from './validation';

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
export { workflowDomainConfigSchema };
export type { WorkflowDomainConfig };
/** Scope and authorize are server-owned; neither is accepted from a workflow definition. */
export type WorkflowDomainAccess = {
  identity: WorkflowIdentity;
  scope: { ownershipScope: 'TENANT'; tenantId: string } | { ownershipScope: 'PLATFORM' };
  authorize: () => Promise<void>;
  signal?: AbortSignal;
  ownPlansOnly?: boolean;
};

function parseConfig(value: unknown): WorkflowDomainConfig {
  assertSafeValue(value as WorkflowValue, 192000);
  const result = workflowDomainConfigSchema.safeParse(value);
  if (!result.success) throw new WorkflowError('WORKFLOW_DOMAIN_CONFIG_INVALID');
  const config = result.data;
  config.skillId = config.skillId.toLowerCase();
  config.revisionId = config.revisionId.toLowerCase();
  config.mappingIds = config.mappingIds.map((id) => id.toLowerCase());
  for (const values of [config.resourceKeys, config.capabilityKeys, config.mappingIds]) {
    if (new Set(values).size !== values.length)
      throw new WorkflowError('WORKFLOW_DOMAIN_DUPLICATE_SELECTION');
  }
  if (
    /"(?:authorization|password|secret|token|api[_]?key|private[_]?key|credential)"\s*:/i.test(
      JSON.stringify(config.parameters),
    )
  )
    throw new WorkflowError('WORKFLOW_SECRET_LITERAL');
  return config;
}

function scopeFilter(access: WorkflowDomainAccess) {
  if (
    !access.identity?.userId ||
    !access.identity.tenantId ||
    typeof access.authorize !== 'function'
  )
    throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  if (access.scope.ownershipScope === 'PLATFORM')
    return { ownershipScope: 'PLATFORM', tenantId: { $exists: false } };
  if (!access.scope.tenantId || access.scope.tenantId !== access.identity.tenantId)
    throw new WorkflowError('WORKFLOW_DOMAIN_NOT_ALLOWED', 403);
  return { ownershipScope: 'TENANT', tenantId: access.identity.tenantId };
}

async function guard(access: WorkflowDomainAccess): Promise<void> {
  scopeFilter(access);
  access.signal?.throwIfAborted();
  await access.authorize();
  access.signal?.throwIfAborted();
}

function planFilter(access: WorkflowDomainAccess) {
  const scope = scopeFilter(access);
  if (!access.ownPlansOnly || access.scope.ownershipScope === 'PLATFORM') return scope;
  if (!objectId.safeParse(access.identity.userId).success)
    throw new WorkflowError('WORKFLOW_DOMAIN_NOT_ALLOWED', 403);
  return { ...scope, createdBy: access.identity.userId };
}

function jsonValue(value: unknown): WorkflowValue {
  const converted = JSON.parse(JSON.stringify(value)) as WorkflowValue;
  assertSafeValue(converted, 192000);
  return converted;
}

/** Expands manually chosen immutable resources; it never classifies, discovers or executes tools. */
export function createWorkflowDomainService(database: typeof mongoose) {
  const skills = database.models.BusinessSkill as Model<IBusinessSkill>;
  const revisions = database.models.BusinessSkillRevision as Model<IBusinessSkillRevision>;
  const capabilities = database.models.CapabilityCatalog as Model<ICapabilityCatalog>;
  const mappings = database.models.CapabilityToolMapping as Model<ICapabilityToolMapping>;

  async function loadRevision(
    skillId: string,
    revisionId: string | undefined,
    access: WorkflowDomainAccess,
  ) {
    await guard(access);
    if (
      !objectId.safeParse(skillId).success ||
      (revisionId && !objectId.safeParse(revisionId).success)
    )
      throw new WorkflowError('WORKFLOW_DOMAIN_CONFIG_INVALID');
    const skill = await skills
      .findOne({ _id: skillId, ...planFilter(access), deletedAt: { $exists: false } })
      .select('name status publishedRevisionId')
      .maxTimeMS(5000)
      .lean<IBusinessSkill>();
    if (!skill) throw new WorkflowError('WORKFLOW_DOMAIN_NOT_ALLOWED', 403);
    if (skill.status !== 'ACTIVE') throw new WorkflowError('WORKFLOW_DOMAIN_DISABLED', 403);
    const revision = await revisions
      .findOne({
        _id: revisionId ?? skill.publishedRevisionId,
        skillId: skill._id,
        state: { $in: ['PUBLISHED', 'RETIRED'] },
      })
      .select('skillId revision state instructions resources requiredCapabilities toolMembers')
      .maxTimeMS(5000)
      .lean<IBusinessSkillRevision>();
    if (!revision) throw new WorkflowError('WORKFLOW_DOMAIN_REVISION_NOT_PUBLISHED', 409);
    await guard(access);
    return { skill, revision };
  }

  function toolRef(mapping: ICapabilityToolMapping) {
    const reference = {
      providerKind: mapping.providerKind,
      providerId: String(mapping.providerId),
    };
    if (
      mapping.status !== 'ACTIVE' ||
      mapping.toolName !== mapping.contractSnapshot.toolName ||
      fingerprintMCPToolContract(mapping.contractSnapshot, reference) !==
        mapping.contractFingerprint
    )
      throw new WorkflowError('WORKFLOW_DOMAIN_MAPPING_CHANGED', 409);
    return {
      mappingId: String(mapping._id),
      capabilityKey: mapping.capabilityKey,
      ...reference,
      toolName: mapping.toolName,
      contractFingerprint: mapping.contractFingerprint,
      qualifiers: jsonValue(mapping.qualifiers ?? {}),
      inputSchema: jsonValue(mapping.contractSnapshot.inputSchema),
      ...(mapping.contractSnapshot.outputSchema === undefined
        ? {}
        : { outputSchema: jsonValue(mapping.contractSnapshot.outputSchema) }),
    };
  }

  async function expand(config: WorkflowDomainConfig, access: WorkflowDomainAccess) {
    const { revision } = await loadRevision(config.skillId, config.revisionId, access);
    const resources = config.resourceKeys.map((key) => {
      const resource = revision.resources.find((item) => item.resourceKey === key);
      if (!resource || resource.status !== 'ACTIVE')
        throw new WorkflowError('WORKFLOW_DOMAIN_RESOURCE_NOT_ALLOWED', 403);
      return resource;
    });
    const availableRequirements = [
      ...revision.requiredCapabilities,
      ...resources.flatMap((resource) => resource.requiredCapabilities ?? []),
    ];
    if (
      config.capabilityKeys.some((key) => !availableRequirements.some((item) => item.key === key))
    )
      throw new WorkflowError('WORKFLOW_DOMAIN_CAPABILITY_NOT_ALLOWED', 403);
    const catalog = await capabilities
      .find({ key: { $in: config.capabilityKeys }, ...scopeFilter(access), status: 'ACTIVE' })
      .select('key')
      .maxTimeMS(5000)
      .lean<ICapabilityCatalog[]>();
    if (catalog.length !== config.capabilityKeys.length)
      throw new WorkflowError('WORKFLOW_DOMAIN_CAPABILITY_DISABLED', 403);
    const selectedMappings = await mappings
      .find({ _id: { $in: config.mappingIds }, ...scopeFilter(access) })
      .maxTimeMS(5000)
      .lean<ICapabilityToolMapping[]>();
    if (selectedMappings.length !== config.mappingIds.length)
      throw new WorkflowError('WORKFLOW_DOMAIN_MAPPING_NOT_ALLOWED', 403);
    const toolRefs = config.mappingIds.map((id) => {
      const mapping = selectedMappings.find((item) => String(item._id) === id)!;
      const member = revision.toolMembers?.find((item) => item.mappingId === id);
      if (!config.capabilityKeys.includes(mapping.capabilityKey) || !member)
        throw new WorkflowError('WORKFLOW_DOMAIN_MAPPING_NOT_ALLOWED', 403);
      if (member.contractFingerprint !== mapping.contractFingerprint)
        throw new WorkflowError('WORKFLOW_DOMAIN_MAPPING_CHANGED', 409);
      return toolRef(mapping);
    });
    const selectedResources = resources.map((resource) => ({
      resourceKey: resource.resourceKey,
      name: resource.name,
      content: resource.content,
      conditions: jsonValue(
        resource.conditions ??
          (resource.selectorType === 'REGION'
            ? [{ dimensionKey: 'geo.region', values: resource.selectorValues ?? [] }]
            : []),
      ),
    }));
    const output: WorkflowObject = {
      prompt: [
        ...(config.includeInstructions ? [revision.instructions] : []),
        ...resources.map((resource) => resource.content),
      ].join('\n\n'),
      resources: selectedResources,
      rules: selectedResources.map(({ resourceKey, conditions }) => ({ resourceKey, conditions })),
      parameters: config.parameters,
      capabilities: config.capabilityKeys.map((key) => ({
        key,
        requirements: jsonValue(availableRequirements.filter((item) => item.key === key)),
      })),
      toolRefs,
    };
    assertSafeValue(output, 192000);
    const snapshotDigest = workflowDigest({
      skillId: config.skillId,
      revisionId: config.revisionId,
      revision: revision.revision,
      ...output,
    });
    if (config.snapshotDigest && config.snapshotDigest !== snapshotDigest)
      throw new WorkflowError('WORKFLOW_DOMAIN_SNAPSHOT_CHANGED', 409);
    await guard(access);
    return {
      ...output,
      source: {
        skillId: config.skillId,
        revisionId: config.revisionId,
        revision: revision.revision,
        snapshotDigest,
      },
    };
  }

  return {
    async list(access: WorkflowDomainAccess): Promise<WorkflowDomainSummary[]> {
      await guard(access);
      const rows = await skills
        .find({
          ...planFilter(access),
          status: 'ACTIVE',
          deletedAt: { $exists: false },
          publishedRevisionId: { $exists: true, $ne: null },
        })
        .select('name description publishedRevisionId')
        .sort({ name: 1, _id: 1 })
        .limit(100)
        .maxTimeMS(5000)
        .lean<IBusinessSkill[]>();
      await guard(access);
      return rows.map((row) => ({
        skillId: String(row._id),
        name: row.name,
        description: row.description ?? '',
        revisionId: String(row.publishedRevisionId),
      }));
    },
    async inspect(skillId: string, access: WorkflowDomainAccess): Promise<WorkflowDomainDetail> {
      const { skill, revision } = await loadRevision(skillId, undefined, access);
      const members = await mappings
        .find({
          _id: { $in: (revision.toolMembers ?? []).map((member) => member.mappingId) },
          ...scopeFilter(access),
          status: 'ACTIVE',
        })
        .maxTimeMS(5000)
        .lean<ICapabilityToolMapping[]>();
      const toolRefs = members.flatMap((mapping) => {
        try {
          if (
            !revision.toolMembers?.some(
              (member) =>
                member.mappingId === String(mapping._id) &&
                member.contractFingerprint === mapping.contractFingerprint,
            )
          )
            return [];
          return [toolRef(mapping)];
        } catch {
          return [];
        }
      });
      await guard(access);
      return {
        skillId,
        name: skill.name,
        revisionId: String(revision._id),
        revision: revision.revision,
        instructions: revision.instructions,
        resources: jsonValue(revision.resources),
        capabilities: jsonValue(revision.requiredCapabilities),
        toolRefs,
      };
    },
    async prepare(value: unknown, access: WorkflowDomainAccess): Promise<WorkflowDomainConfig> {
      const config = parseConfig(value);
      const expanded = await expand(config, access);
      return { ...config, snapshotDigest: expanded.source.snapshotDigest };
    },
    async execute(value: unknown, access: WorkflowDomainAccess): Promise<WorkflowObject> {
      const config = parseConfig(value);
      if (!config.snapshotDigest) throw new WorkflowError('WORKFLOW_DOMAIN_SNAPSHOT_REQUIRED', 409);
      return expand(config, access);
    },
  };
}
