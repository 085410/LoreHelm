import crypto from 'node:crypto';
import {
  Constants,
  EToolResources,
  ResourceType,
  actionDelimiter,
  isActionTool,
} from '@lorehelm/data-provider';
import type { AgentToolResources } from '@lorehelm/data-provider';
import type { FilterQuery, Model, Types } from 'mongoose';
import type { IAgent, IAclEntry, IMongoFile } from '~/types';
import { isPlatformManagedAgent, PlatformManagedAgentImmutableError } from './agentProduct';
import { filterExistingSkillIds } from './skill';
import logger from '~/config/winston';
import { configurationVersionFilter, ConfigurationConflictError } from '~/utils/concurrency';

const { mcp_delimiter } = Constants;

/**
 * Mirrors `TOOL_RESOURCE_KEYS` in `@lorehelm/api` — the subset of
 * `EToolResources` that actually carries `file_ids` on an agent document.
 * `code_interpreter` is excluded (it belongs to the Assistants API, not
 * `AgentToolResources`) to avoid emitting dead MongoDB clauses.
 */
const TOOL_RESOURCE_KEYS: ReadonlyArray<keyof AgentToolResources> = [
  EToolResources.execute_code,
  EToolResources.file_search,
  EToolResources.image_edit,
  EToolResources.context,
  EToolResources.ocr,
];

export interface AgentDeps {
  /** Removes all ACL permissions for a resource. Injected from PermissionService. */
  removeAllPermissions: (params: { resourceType: string; resourceId: unknown }) => Promise<void>;
  /** Gets actions. Created by createActionMethods. */
  getActions: (
    searchParams: FilterQuery<unknown>,
    includeSensitive?: boolean,
  ) => Promise<unknown[]>;
  /** Returns resource IDs solely owned by the given user. From createAclEntryMethods. */
  getSoleOwnedResourceIds: (
    userObjectId: Types.ObjectId,
    resourceTypes: string | string[],
  ) => Promise<Types.ObjectId[]>;
}

/**
 * Extracts unique MCP server names from tools array.
 * Tools format: "toolName_mcp_serverName" or "sys__server__sys_mcp_serverName"
 */
function extractMCPServerNames(tools: string[] | undefined | null): string[] {
  if (!tools || !Array.isArray(tools)) {
    return [];
  }
  const serverNames = new Set<string>();
  for (const tool of tools) {
    if (!tool || !tool.includes(mcp_delimiter) || isActionTool(tool)) {
      continue;
    }
    const parts = tool.split(mcp_delimiter);
    if (parts.length >= 2) {
      serverNames.add(parts[parts.length - 1]);
    }
  }
  return Array.from(serverNames);
}

/**
 * Check if a version already exists in the versions array, excluding timestamp and author fields.
 */
function isDuplicateVersion(
  updateData: Record<string, unknown>,
  currentData: Record<string, unknown>,
  versions: Record<string, unknown>[],
  actionsHash: string | null = null,
): Record<string, unknown> | null {
  if (!versions || versions.length === 0) {
    return null;
  }

  const excludeFields = [
    '_id',
    'id',
    'createdAt',
    'updatedAt',
    'author',
    'updatedBy',
    'created_at',
    'updated_at',
    '__v',
    'versions',
    'configVersion',
    'actionsHash',
  ];

  const { $push: _$push, $pull: _$pull, $addToSet: _$addToSet, ...directUpdates } = updateData;

  if (Object.keys(directUpdates).length === 0 && !actionsHash) {
    return null;
  }

  const wouldBeVersion = { ...currentData, ...directUpdates } as Record<string, unknown>;
  const lastVersion = versions[versions.length - 1] as Record<string, unknown>;

  if (actionsHash && lastVersion.actionsHash !== actionsHash) {
    return null;
  }

  const allFields = new Set([...Object.keys(wouldBeVersion), ...Object.keys(lastVersion)]);
  const importantFields = Array.from(allFields).filter((field) => !excludeFields.includes(field));

  let isMatch = true;
  for (const field of importantFields) {
    const wouldBeValue = wouldBeVersion[field];
    const lastVersionValue = lastVersion[field];

    if (!wouldBeValue && !lastVersionValue) {
      continue;
    }

    // Handle arrays
    if (Array.isArray(wouldBeValue) || Array.isArray(lastVersionValue)) {
      let wouldBeArr: unknown[];
      if (Array.isArray(wouldBeValue)) {
        wouldBeArr = wouldBeValue;
      } else if (wouldBeValue == null) {
        wouldBeArr = [];
      } else {
        wouldBeArr = [wouldBeValue];
      }

      let lastVersionArr: unknown[];
      if (Array.isArray(lastVersionValue)) {
        lastVersionArr = lastVersionValue;
      } else if (lastVersionValue == null) {
        lastVersionArr = [];
      } else {
        lastVersionArr = [lastVersionValue];
      }

      if (wouldBeArr.length !== lastVersionArr.length) {
        isMatch = false;
        break;
      }

      if (wouldBeArr.length > 0 && typeof wouldBeArr[0] === 'object' && wouldBeArr[0] !== null) {
        const sortedWouldBe = [...wouldBeArr].map((item) => JSON.stringify(item)).sort();
        const sortedVersion = [...lastVersionArr].map((item) => JSON.stringify(item)).sort();

        if (!sortedWouldBe.every((item, i) => item === sortedVersion[i])) {
          isMatch = false;
          break;
        }
      } else {
        const sortedWouldBe = [...wouldBeArr].sort() as string[];
        const sortedVersion = [...lastVersionArr].sort() as string[];

        if (!sortedWouldBe.every((item, i) => item === sortedVersion[i])) {
          isMatch = false;
          break;
        }
      }
    }
    // Handle objects
    else if (typeof wouldBeValue === 'object' && wouldBeValue !== null) {
      const lastVersionObj =
        typeof lastVersionValue === 'object' && lastVersionValue !== null ? lastVersionValue : {};

      const wouldBeKeys = Object.keys(wouldBeValue as Record<string, unknown>);
      const lastVersionKeys = Object.keys(lastVersionObj as Record<string, unknown>);

      if (wouldBeKeys.length === 0 && lastVersionKeys.length === 0) {
        continue;
      }

      if (JSON.stringify(wouldBeValue) !== JSON.stringify(lastVersionObj)) {
        isMatch = false;
        break;
      }
    }
    // Handle primitive values
    else {
      if (wouldBeValue !== lastVersionValue) {
        if (
          typeof wouldBeValue === 'boolean' &&
          wouldBeValue === false &&
          lastVersionValue === undefined
        ) {
          continue;
        }
        if (
          typeof wouldBeValue === 'string' &&
          wouldBeValue === '' &&
          lastVersionValue === undefined
        ) {
          continue;
        }
        isMatch = false;
        break;
      }
    }
  }

  return isMatch ? lastVersion : null;
}

/**
 * Generates a hash of action metadata for version comparison.
 */
async function generateActionMetadataHash(
  actionIds: string[] | null | undefined,
  actions: Array<{ action_id: string; metadata: Record<string, unknown> | null }>,
): Promise<string> {
  if (!actionIds || actionIds.length === 0) {
    return '';
  }

  const actionMap = new Map<string, Record<string, unknown> | null>();
  actions.forEach((action) => {
    actionMap.set(action.action_id, action.metadata);
  });

  const sortedActionIds = [...actionIds].sort();

  const metadataString = sortedActionIds
    .map((actionFullId) => {
      const parts = actionFullId.split(actionDelimiter);
      const actionId = parts[1];

      const metadata = actionMap.get(actionId);
      if (!metadata) {
        return `${actionId}:null`;
      }

      const sortedKeys = Object.keys(metadata).sort();
      const metadataStr = sortedKeys
        .map((key) => `${key}:${JSON.stringify(metadata[key])}`)
        .join(',');
      return `${actionId}:{${metadataStr}}`;
    })
    .join(';');

  const encoder = new TextEncoder();
  const data = encoder.encode(metadataString);
  const hashBuffer = await crypto.webcrypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');

  return hashHex;
}

export function createAgentMethods(
  mongoose: typeof import('mongoose'),
  deps: AgentDeps,
): {
  getAgent: (searchParameter: FilterQuery<IAgent>) => Promise<IAgent | null>;
  getAgents: (searchParameter: FilterQuery<IAgent>) => Promise<IAgent[]>;
  createAgent: (agentData: Record<string, unknown>) => Promise<IAgent>;
  hasAgentWithMCPServerName: ({
    agentIds,
    serverName,
  }: {
    agentIds: Types.ObjectId[];
    serverName: string;
  }) => Promise<boolean>;
  getMCPServerNamesByAgentIds: (agentIds: Types.ObjectId[]) => Promise<string[]>;
  updateAgent: (
    searchParameter: FilterQuery<IAgent>,
    updateData: Record<string, unknown>,
    options?: {
      expectedConfigVersion?: number;
      updatingUserId?: string | null;
      forceVersion?: boolean;
      skipVersioning?: boolean;
      allowPlatformManagedMutation?: boolean;
    },
  ) => Promise<IAgent | null>;
  deleteAgent: (
    searchParameter: FilterQuery<IAgent>,
    options?: { allowPlatformManagedMutation?: boolean },
  ) => Promise<IAgent | null>;
  deleteUserAgents: (userId: string) => Promise<void>;
  revertAgentVersion: (
    searchParameter: FilterQuery<IAgent>,
    versionIndex: number,
    expectedConfigVersion?: number,
  ) => Promise<IAgent>;
  countPromotedAgents: () => Promise<number>;
  addAgentResourceFile: ({
    agent_id,
    tool_resource,
    file_id,
    updatingUserId,
  }: {
    agent_id: string;
    tool_resource: string;
    file_id: string;
    updatingUserId?: string;
  }) => Promise<IAgent>;
  addAgentResourceFileForTenant: ({
    agent_id,
    tool_resource,
    file_id,
    tenantId,
    updatingUserId,
  }: {
    agent_id: string;
    tool_resource: string;
    file_id: string;
    tenantId: string;
    updatingUserId?: string;
  }) => Promise<IAgent>;
  getListAgentsByAccess: ({
    accessibleIds,
    otherParams,
    limit,
    after,
    includeSkillConfig,
  }: {
    accessibleIds?: Types.ObjectId[];
    otherParams?: Record<string, unknown>;
    limit?: number | null;
    after?: string | null;
    includeSkillConfig?: boolean;
    includeOfficialCatalogId?: boolean;
  }) => Promise<{
    object: string;
    data: Array<Record<string, unknown>>;
    first_id: string | null;
    last_id: string | null;
    has_more: boolean;
    after: string | null;
  }>;
  listTenantAgents: () => Promise<
    Array<{
      _id: Types.ObjectId;
      id: string;
      name?: string | null;
      description?: string | null;
      avatar?: IAgent['avatar'] | null;
      workflowRequired?: boolean;
      model: string;
      tools?: string[];
      author?: Types.ObjectId | string | null;
      authorName?: string | null;
      sourceType?: IAgent['sourceType'];
      category?: string | null;
      updatedAt?: Date;
    }>
  >;
  removeAgentResourceFiles: ({
    agent_id,
    files,
  }: {
    agent_id: string;
    files: Array<{ tool_resource: string; file_id: string }>;
  }) => Promise<IAgent>;
  removeAgentResourceFilesForTenant: ({
    agent_id,
    files,
    tenantId,
  }: {
    agent_id: string;
    files: Array<{ tool_resource: string; file_id: string }>;
    tenantId: string;
  }) => Promise<IAgent>;
  generateActionMetadataHash: typeof generateActionMetadataHash;
  removeAgentFromUserFavorites: (resourceId: string, userIds: string[]) => Promise<void>;
  removeAgentResourceFilesFromAllAgents: ({
    file_ids,
  }: {
    file_ids: string[];
  }) => Promise<{ matchedCount: number; modifiedCount: number }>;
  removeAgentResourceFilesFromAllAgentsForTenant: ({
    file_ids,
    tenantId,
  }: {
    file_ids: string[];
    tenantId: string;
  }) => Promise<{ matchedCount: number; modifiedCount: number }>;
} {
  const { removeAllPermissions, getActions, getSoleOwnedResourceIds } = deps;

  /**
   * Create an agent with the provided data.
   */
  async function createAgent(agentData: Record<string, unknown>): Promise<IAgent> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    if (Array.isArray(agentData.skills) && agentData.skills.length > 0) {
      const prunedSkills = await filterExistingSkillIds(mongoose, agentData.skills as string[]);
      agentData.skills = prunedSkills;
      /** Fail closed when pruning empties a non-empty allowlist — empty +
       *  enabled means the full catalog, and hygiene must never widen scope. */
      if (prunedSkills.length === 0) {
        agentData.skills_enabled = false;
      }
    }
    const { author: _author, ...versionData } = agentData;
    const timestamp = new Date();
    const initialAgentData = {
      ...agentData,
      versions: [
        {
          ...versionData,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
      category: (agentData.category as string) || 'general',
      mcpServerNames: extractMCPServerNames(agentData.tools as string[] | undefined),
    };

    return (await Agent.create(initialAgentData)).toObject() as IAgent;
  }

  /**
   * Get an agent document based on the provided search parameter.
   */
  async function getAgent(searchParameter: FilterQuery<IAgent>): Promise<IAgent | null> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    return await Agent.findOne(searchParameter).lean<IAgent>();
  }

  /**
   * Get multiple agent documents based on the provided search parameters.
   */
  async function getAgents(searchParameter: FilterQuery<IAgent>): Promise<IAgent[]> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    return await Agent.find(searchParameter).lean<IAgent[]>();
  }

  async function hasAgentWithMCPServerName({
    agentIds,
    serverName,
  }: {
    agentIds: Types.ObjectId[];
    serverName: string;
  }): Promise<boolean> {
    if (agentIds.length === 0) {
      return false;
    }

    const Agent = mongoose.models.Agent as Model<IAgent>;
    const agent = await Agent.exists({
      _id: { $in: agentIds },
      mcpServerNames: serverName,
    });

    return agent !== null;
  }

  async function getMCPServerNamesByAgentIds(agentIds: Types.ObjectId[]): Promise<string[]> {
    if (agentIds.length === 0) {
      return [];
    }

    const Agent = mongoose.models.Agent as Model<IAgent>;
    const agents = await Agent.find(
      {
        _id: { $in: agentIds },
        mcpServerNames: { $exists: true, $not: { $size: 0 } },
      },
      { mcpServerNames: 1 },
    ).lean<Array<Pick<IAgent, 'mcpServerNames'>>>();

    const serverNames = new Set<string>();
    for (const agent of agents) {
      for (const serverName of agent.mcpServerNames ?? []) {
        serverNames.add(serverName);
      }
    }

    return Array.from(serverNames);
  }

  /**
   * Update an agent with new data without overwriting existing properties,
   * or create a new agent if it doesn't exist.
   * When an agent is updated, a copy of the current state will be saved to the versions array.
   */
  async function updateAgent(
    searchParameter: FilterQuery<IAgent>,
    updateData: Record<string, unknown>,
    options: {
      expectedConfigVersion?: number;
      updatingUserId?: string | null;
      forceVersion?: boolean;
      skipVersioning?: boolean;
      allowPlatformManagedMutation?: boolean;
    } = {},
  ): Promise<IAgent | null> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const {
      updatingUserId = null,
      forceVersion = false,
      skipVersioning = false,
      allowPlatformManagedMutation = false,
    } = options;
    const mongoOptions = { new: true, upsert: false };

    const currentAgent = await Agent.findOne(searchParameter);
    const version = options.expectedConfigVersion ?? currentAgent?.configVersion ?? 0;
    if (currentAgent && version !== (currentAgent.configVersion ?? 0))
      throw new ConfigurationConflictError();
    if (currentAgent && isPlatformManagedAgent(currentAgent) && !allowPlatformManagedMutation) {
      throw new PlatformManagedAgentImmutableError();
    }
    if (currentAgent) {
      const {
        __v,
        _id,
        id: __id,
        versions,
        author: _author,
        ...versionData
      } = currentAgent.toObject() as unknown as Record<string, unknown>;
      const { $push, $pull, $addToSet, ...directUpdates } = updateData;

      /** Self-heal: drop allowlist ids whose skill doc no longer exists.
       *  A dangling id keeps the allowlist non-empty while scoping the
       *  runtime catalog to an empty intersection — silently disabling
       *  skills for the agent. When pruning empties a non-empty allowlist,
       *  fail closed and disable skills: empty + enabled means the full
       *  catalog, and hygiene must never widen scope. (An explicit user
       *  `skills: []` submission skips this branch and keeps the
       *  full-catalog semantics.) */
      if (Array.isArray(directUpdates.skills) && directUpdates.skills.length > 0) {
        const prunedSkills = await filterExistingSkillIds(
          mongoose,
          directUpdates.skills as string[],
        );
        directUpdates.skills = prunedSkills;
        updateData.skills = prunedSkills;
        if (prunedSkills.length === 0) {
          directUpdates.skills_enabled = false;
          updateData.skills_enabled = false;
        }
      }

      // Sync mcpServerNames when tools are updated
      if ((directUpdates as Record<string, unknown>).tools !== undefined) {
        const mcpServerNames = extractMCPServerNames(
          (directUpdates as Record<string, unknown>).tools as string[],
        );
        (directUpdates as Record<string, unknown>).mcpServerNames = mcpServerNames;
        updateData.mcpServerNames = mcpServerNames;
      }

      let actionsHash: string | null = null;

      // Generate actions hash if agent has actions
      if (currentAgent.actions && currentAgent.actions.length > 0) {
        const actionIds = currentAgent.actions
          .map((action: string) => {
            const parts = action.split(actionDelimiter);
            return parts[1];
          })
          .filter(Boolean);

        if (actionIds.length > 0) {
          try {
            const actions = await getActions({ action_id: { $in: actionIds } }, true);

            actionsHash = await generateActionMetadataHash(
              currentAgent.actions,
              actions as Array<{ action_id: string; metadata: Record<string, unknown> | null }>,
            );
          } catch (error) {
            logger.error('Error fetching actions for hash generation:', error);
          }
        }
      }

      const shouldCreateVersion =
        !skipVersioning &&
        (forceVersion || Object.keys(directUpdates).length > 0 || $push || $pull || $addToSet);

      if (shouldCreateVersion) {
        const duplicateVersion = isDuplicateVersion(
          updateData,
          versionData,
          versions as Record<string, unknown>[],
          actionsHash,
        );
        if (duplicateVersion && !forceVersion) {
          const agentObj = currentAgent.toObject() as IAgent & {
            version?: number;
            versions?: unknown[];
          };
          agentObj.version = (versions as unknown[]).length;
          return agentObj;
        }
      }

      const versionEntry: Record<string, unknown> = {
        ...versionData,
        ...directUpdates,
        updatedAt: new Date(),
      };

      if (actionsHash) {
        versionEntry.actionsHash = actionsHash;
      }

      if (updatingUserId) {
        versionEntry.updatedBy = new mongoose.Types.ObjectId(updatingUserId);
      }

      if (shouldCreateVersion) {
        updateData.$push = {
          ...(($push as Record<string, unknown>) || {}),
          versions: versionEntry,
        };
      }
    }

    const updated = await Agent.findOneAndUpdate(
      { $and: [searchParameter, configurationVersionFilter(version)] },
      {
        ...updateData,
        $inc: { ...((updateData.$inc as Record<string, number>) ?? {}), configVersion: 1 },
      },
      mongoOptions,
    ).lean<IAgent>();
    if (!updated && currentAgent) throw new ConfigurationConflictError();
    return updated;
  }

  /**
   * Modifies an agent with the resource file id.
   */
  async function addAgentResourceFile({
    agent_id,
    tool_resource,
    file_id,
    updatingUserId,
  }: {
    agent_id: string;
    tool_resource: string;
    file_id: string;
    updatingUserId?: string;
  }): Promise<IAgent> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const searchParameter = { id: agent_id };
    const agent = await getAgent(searchParameter);
    if (!agent) {
      throw new Error('Agent not found for adding resource file');
    }
    const fileIdsPath = `tool_resources.${tool_resource}.file_ids`;
    await Agent.updateOne(
      {
        id: agent_id,
        [`${fileIdsPath}`]: { $exists: false },
      },
      {
        $set: {
          [`${fileIdsPath}`]: [],
        },
      },
    );

    const updateDataObj: Record<string, unknown> = {
      $addToSet: {
        tools: tool_resource,
        [fileIdsPath]: file_id,
      },
    };

    const updatedAgent = await updateAgent(searchParameter, updateDataObj, {
      updatingUserId,
    });
    if (updatedAgent) {
      return updatedAgent;
    } else {
      throw new Error('Agent not found for adding resource file');
    }
  }

  /** User-runtime Agent/File binding with explicit Agent + File tenant checks. */
  async function addAgentResourceFileForTenant({
    agent_id,
    tool_resource,
    file_id,
    tenantId,
    updatingUserId,
  }: {
    agent_id: string;
    tool_resource: string;
    file_id: string;
    tenantId: string;
    updatingUserId?: string;
  }): Promise<IAgent> {
    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId) {
      throw new Error('Tenant context required for adding Agent resource file');
    }

    const Agent = mongoose.models.Agent as Model<IAgent>;
    const File = mongoose.models.File as Model<IMongoFile>;
    const searchParameter = { id: agent_id, tenantId: normalizedTenantId };
    const agent = await Agent.findOne(searchParameter).lean<IAgent>();
    if (!agent || !agent.author) {
      throw new Error('Agent not found for adding resource file');
    }

    const file = await File.findOne({
      file_id,
      tenantId: normalizedTenantId,
      user: agent.author,
    }).lean();
    if (!file) {
      throw new Error('File not found for adding Agent resource file');
    }

    const fileIdsPath = `tool_resources.${tool_resource}.file_ids`;
    await Agent.updateOne(
      { ...searchParameter, [fileIdsPath]: { $exists: false } },
      { $set: { [fileIdsPath]: [] } },
    );

    const updatedAgent = await updateAgent(
      searchParameter,
      {
        $addToSet: {
          tools: tool_resource,
          [fileIdsPath]: file_id,
        },
      },
      { updatingUserId },
    );
    if (!updatedAgent) {
      throw new Error('Agent not found for adding resource file');
    }
    return updatedAgent;
  }

  /**
   * Removes multiple resource files from an agent using atomic operations.
   */
  async function removeAgentResourceFiles({
    agent_id,
    files,
  }: {
    agent_id: string;
    files: Array<{ tool_resource: string; file_id: string }>;
  }): Promise<IAgent> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const searchParameter = { id: agent_id };
    const existing = await getAgent(searchParameter);
    if (existing && isPlatformManagedAgent(existing)) {
      throw new PlatformManagedAgentImmutableError();
    }

    const filesByResource = files.reduce(
      (acc: Record<string, string[]>, { tool_resource, file_id }) => {
        if (!acc[tool_resource]) {
          acc[tool_resource] = [];
        }
        acc[tool_resource].push(file_id);
        return acc;
      },
      {},
    );

    const pullAllOps: Record<string, string[]> = {};
    for (const [resource, fileIds] of Object.entries(filesByResource)) {
      const fileIdsPath = `tool_resources.${resource}.file_ids`;
      pullAllOps[fileIdsPath] = fileIds;
    }

    const updatePullData = { $pullAll: pullAllOps, $inc: { configVersion: 1 } };
    const agentAfterPull = (await Agent.findOneAndUpdate(searchParameter, updatePullData, {
      new: true,
    }).lean()) as IAgent | null;

    if (!agentAfterPull) {
      const agentExists = await getAgent(searchParameter);
      if (!agentExists) {
        throw new Error('Agent not found for removing resource files');
      }
      throw new Error('Failed to update agent during file removal (pull step)');
    }

    return agentAfterPull;
  }

  /** User-runtime Agent/File unlink with an explicit Agent tenant predicate. */
  async function removeAgentResourceFilesForTenant({
    agent_id,
    files,
    tenantId,
  }: {
    agent_id: string;
    files: Array<{ tool_resource: string; file_id: string }>;
    tenantId: string;
  }): Promise<IAgent> {
    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId) {
      throw new Error('Tenant context required for removing Agent resource files');
    }
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const searchParameter = { id: agent_id, tenantId: normalizedTenantId };
    const existing = await Agent.findOne(searchParameter).lean<IAgent>();
    if (!existing) {
      throw new Error('Agent not found for removing resource files');
    }
    if (isPlatformManagedAgent(existing)) {
      throw new PlatformManagedAgentImmutableError();
    }

    const pullAllOps = files.reduce<Record<string, string[]>>((acc, { tool_resource, file_id }) => {
      const fileIdsPath = `tool_resources.${tool_resource}.file_ids`;
      (acc[fileIdsPath] ??= []).push(file_id);
      return acc;
    }, {});
    const updatedAgent = (await Agent.findOneAndUpdate(
      searchParameter,
      { $pullAll: pullAllOps, $inc: { configVersion: 1 } },
      { new: true },
    ).lean()) as IAgent | null;
    if (!updatedAgent) {
      throw new Error('Failed to update agent during file removal');
    }
    return updatedAgent;
  }

  /**
   * Removes the given file_ids from every agent's `tool_resources.*.file_ids`
   * so file deletion cannot leave orphaned stubs behind (see issue #12776).
   */
  async function removeAgentResourceFilesFromAllAgents({
    file_ids,
  }: {
    file_ids: string[];
  }): Promise<{ matchedCount: number; modifiedCount: number }> {
    if (!file_ids || file_ids.length === 0) {
      return { matchedCount: 0, modifiedCount: 0 };
    }

    const Agent = mongoose.models.Agent as Model<IAgent>;

    const orQuery = TOOL_RESOURCE_KEYS.map((key) => ({
      [`tool_resources.${key}.file_ids`]: { $in: file_ids },
    }));

    const pullAllOps = TOOL_RESOURCE_KEYS.reduce<Record<string, string[]>>((acc, key) => {
      acc[`tool_resources.${key}.file_ids`] = file_ids;
      return acc;
    }, {});

    const result = await Agent.updateMany(
      { sourceType: { $ne: 'PLATFORM_MANAGED' }, $or: orQuery },
      { $pullAll: pullAllOps },
    );
    return {
      matchedCount: result.matchedCount ?? 0,
      modifiedCount: result.modifiedCount ?? 0,
    };
  }

  /** Tenant-scoped cleanup used after a user-runtime File delete. */
  async function removeAgentResourceFilesFromAllAgentsForTenant({
    file_ids,
    tenantId,
  }: {
    file_ids: string[];
    tenantId: string;
  }): Promise<{ matchedCount: number; modifiedCount: number }> {
    if (!file_ids || file_ids.length === 0) {
      return { matchedCount: 0, modifiedCount: 0 };
    }
    const normalizedTenantId = tenantId?.trim();
    if (!normalizedTenantId) {
      throw new Error('Tenant context required for Agent file-reference cleanup');
    }

    const Agent = mongoose.models.Agent as Model<IAgent>;
    const orQuery = TOOL_RESOURCE_KEYS.map((key) => ({
      [`tool_resources.${String(key)}.file_ids`]: { $in: file_ids },
    }));
    const pullAllOps = TOOL_RESOURCE_KEYS.reduce<Record<string, string[]>>((acc, key) => {
      acc[`tool_resources.${String(key)}.file_ids`] = file_ids;
      return acc;
    }, {});
    const result = await Agent.updateMany(
      { tenantId: normalizedTenantId, sourceType: { $ne: 'PLATFORM_MANAGED' }, $or: orQuery },
      { $pullAll: pullAllOps },
    );
    return {
      matchedCount: result.matchedCount ?? 0,
      modifiedCount: result.modifiedCount ?? 0,
    };
  }

  /**
   * Deletes an agent based on the provided search parameter.
   */
  async function deleteAgent(
    searchParameter: FilterQuery<IAgent>,
    options: { allowPlatformManagedMutation?: boolean } = {},
  ): Promise<IAgent | null> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const User = mongoose.models.User as Model<unknown>;
    const existing = await Agent.findOne(searchParameter);
    if (existing && isPlatformManagedAgent(existing) && !options.allowPlatformManagedMutation) {
      throw new PlatformManagedAgentImmutableError();
    }
    const agent = await Agent.findOneAndDelete(searchParameter);
    if (agent) {
      await Promise.all([
        removeAllPermissions({
          resourceType: ResourceType.AGENT,
          resourceId: agent._id,
        }),
        removeAllPermissions({
          resourceType: ResourceType.REMOTE_AGENT,
          resourceId: agent._id,
        }),
      ]);
      try {
        await Agent.updateMany(
          { 'edges.to': (agent as unknown as { id: string }).id },
          { $pull: { edges: { to: (agent as unknown as { id: string }).id } } },
        );
      } catch (error) {
        logger.error('[deleteAgent] Error removing agent from handoff edges', error);
      }
      try {
        await User.updateMany(
          { 'favorites.agentId': (agent as unknown as { id: string }).id },
          { $pull: { favorites: { agentId: (agent as unknown as { id: string }).id } } },
        );
      } catch (error) {
        logger.error('[deleteAgent] Error removing agent from user favorites', error);
      }
    }
    return agent ? (agent.toObject() as IAgent) : null;
  }

  /**
   * Deletes agents solely owned by the user and cleans up their ACLs.
   * Agents with other owners are left intact; the caller is responsible for
   * removing the user's own ACL principal entries separately.
   *
   * Also handles legacy (pre-ACL) agents that only have the author field set,
   * ensuring they are not orphaned if no permission migration has been run.
   */
  async function deleteUserAgents(userId: string): Promise<void> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const AclEntry = mongoose.models.AclEntry as Model<IAclEntry>;
    const User = mongoose.models.User as Model<unknown>;

    try {
      const userObjectId = new mongoose.Types.ObjectId(userId);
      const soleOwnedObjectIds = await getSoleOwnedResourceIds(userObjectId, [
        ResourceType.AGENT,
        ResourceType.REMOTE_AGENT,
      ]);

      const authoredAgents = await Agent.find({ author: userObjectId }).select('id _id').lean();

      const migratedEntries =
        authoredAgents.length > 0
          ? await AclEntry.find({
              resourceType: { $in: [ResourceType.AGENT, ResourceType.REMOTE_AGENT] },
              resourceId: { $in: authoredAgents.map((a) => a._id) },
            })
              .select('resourceId')
              .lean()
          : [];
      const migratedIds = new Set(migratedEntries.map((e) => e.resourceId.toString()));
      const legacyAgents = authoredAgents.filter((a) => !migratedIds.has(a._id.toString()));

      const soleOwnedAgents =
        soleOwnedObjectIds.length > 0
          ? await Agent.find({ _id: { $in: soleOwnedObjectIds } })
              .select('id _id')
              .lean()
          : [];

      const allAgents = [...soleOwnedAgents, ...legacyAgents];

      if (allAgents.length === 0) {
        return;
      }

      const agentIds = allAgents.map((agent) => agent.id);
      const agentObjectIds = allAgents.map((agent) => agent._id);

      await AclEntry.deleteMany({
        resourceType: { $in: [ResourceType.AGENT, ResourceType.REMOTE_AGENT] },
        resourceId: { $in: agentObjectIds },
      });

      try {
        await Agent.updateMany(
          { 'edges.to': { $in: agentIds } },
          { $pull: { edges: { to: { $in: agentIds } } } },
        );
      } catch (error) {
        logger.error('[deleteUserAgents] Error removing agents from handoff edges', error);
      }

      try {
        await User.updateMany(
          { 'favorites.agentId': { $in: agentIds } },
          { $pull: { favorites: { agentId: { $in: agentIds } } } },
        );
      } catch (error) {
        logger.error('[deleteUserAgents] Error removing agents from user favorites', error);
      }

      await Agent.deleteMany({ _id: { $in: agentObjectIds } });
    } catch (error) {
      logger.error('[deleteUserAgents] General error:', error);
    }
  }

  /**
   * Get agents by accessible IDs with cursor pagination. Defaults to a 100-page
   * limit (max 1000); pass `limit: null` to opt out entirely.
   */
  async function getListAgentsByAccess({
    accessibleIds = [],
    otherParams = {},
    limit = 100,
    after = null,
    includeSkillConfig = false,
    includeOfficialCatalogId = false,
  }: {
    accessibleIds?: Types.ObjectId[];
    otherParams?: Record<string, unknown>;
    limit?: number | null;
    after?: string | null;
    includeSkillConfig?: boolean;
    includeOfficialCatalogId?: boolean;
  }): Promise<{
    object: string;
    data: Array<Record<string, unknown>>;
    first_id: string | null;
    last_id: string | null;
    has_more: boolean;
    after: string | null;
  }> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const isPaginated = limit !== null && limit !== undefined;
    const normalizedLimit = isPaginated
      ? Math.min(Math.max(1, parseInt(String(limit)) || 20), 1000)
      : null;

    const baseQuery: Record<string, unknown> = {
      ...otherParams,
      _id: { $in: accessibleIds },
    };

    if (after) {
      try {
        const cursor = JSON.parse(Buffer.from(after, 'base64').toString('utf8'));
        const { updatedAt, _id } = cursor;

        const cursorCondition = {
          $or: [
            { updatedAt: { $lt: new Date(updatedAt) } },
            {
              updatedAt: new Date(updatedAt),
              _id: { $gt: new mongoose.Types.ObjectId(_id) },
            },
          ],
        };

        if (Object.keys(baseQuery).length > 0) {
          baseQuery.$and = [{ ...baseQuery }, cursorCondition];
          Object.keys(baseQuery).forEach((key) => {
            if (key !== '$and') delete baseQuery[key];
          });
        } else {
          Object.assign(baseQuery, cursorCondition);
        }
      } catch (error) {
        logger.warn('Invalid cursor:', (error as Error).message);
      }
    }

    const projection: Record<string, 1> = {
      id: 1,
      _id: 1,
      name: 1,
      avatar: 1,
      author: 1,
      authorName: 1,
      description: 1,
      greeting: 1,
      conversation_starters: 1,
      workflowRequired: 1,
      updatedAt: 1,
      category: 1,
      support_contact: 1,
      is_promoted: 1,
      sourceType: 1,
    };

    if (includeSkillConfig) {
      projection.skills = 1;
      projection.skills_enabled = 1;
    }
    if (includeOfficialCatalogId) projection.catalogId = 1;

    let query = Agent.find(baseQuery, projection).sort({ updatedAt: -1, _id: 1 });

    if (isPaginated && normalizedLimit) {
      query = query.limit(normalizedLimit + 1);
    }

    const agents = (await query.lean()) as Array<Record<string, unknown>>;

    const hasMore = isPaginated && normalizedLimit ? agents.length > normalizedLimit : false;
    const data = (isPaginated && normalizedLimit ? agents.slice(0, normalizedLimit) : agents).map(
      (agent) => {
        if (agent.author) {
          agent.author = (agent.author as Types.ObjectId).toString();
        }
        return agent;
      },
    );

    let nextCursor: string | null = null;
    if (isPaginated && hasMore && data.length > 0 && normalizedLimit) {
      const lastAgent = agents[normalizedLimit - 1];
      nextCursor = Buffer.from(
        JSON.stringify({
          updatedAt: (lastAgent.updatedAt as Date).toISOString(),
          _id: (lastAgent._id as Types.ObjectId).toString(),
        }),
      ).toString('base64');
    }

    return {
      object: 'list',
      data,
      first_id: data.length > 0 ? (data[0].id as string) : null,
      last_id: data.length > 0 ? (data[data.length - 1].id as string) : null,
      has_more: hasMore,
      after: nextCursor,
    };
  }

  /**
   * Tenant-wide inventory for organization management.
   * Isolated by tenant plugin; not filtered by the requester's AGENT VIEW ACL.
   */
  async function listTenantAgents() {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    return Agent.find(
      {},
      {
        id: 1,
        _id: 1,
        name: 1,
        description: 1,
        greeting: 1,
        conversation_starters: 1,
        avatar: 1,
        model: 1,
        tools: 1,
        requestedMcpDependencies: 1,
        toolExecutionMode: 1,
        workflowRequired: 1,
        skillBindings: 1,
        author: 1,
        authorName: 1,
        sourceType: 1,
        category: 1,
        updatedAt: 1,
      },
    )
      .sort({ createdAt: -1, _id: 1 })
      .lean();
  }

  /**
   * Reverts an agent to a specific version in its version history.
   */
  async function revertAgentVersion(
    searchParameter: FilterQuery<IAgent>,
    versionIndex: number,
    expectedConfigVersion?: number,
  ): Promise<IAgent> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const agent = await Agent.findOne(searchParameter);
    if (!agent) {
      throw new Error('Agent not found');
    }
    if (isPlatformManagedAgent(agent)) {
      throw new PlatformManagedAgentImmutableError();
    }

    if (!agent.versions || !agent.versions[versionIndex]) {
      throw new Error(`Version ${versionIndex} not found`);
    }

    const revertToVersion = { ...(agent.versions[versionIndex] as Record<string, unknown>) };
    const version = expectedConfigVersion ?? agent.configVersion ?? 0;
    if (version !== (agent.configVersion ?? 0)) throw new ConfigurationConflictError();
    delete revertToVersion.configVersion;
    delete revertToVersion._id;
    delete revertToVersion.id;
    delete revertToVersion.versions;
    delete revertToVersion.author;
    delete revertToVersion.updatedBy;

    /** Version snapshots can predate skill deletions; restoring one verbatim
     *  would resurrect dangling allowlist ids that scope the catalog to
     *  nothing. Same self-heal (and fail-closed-on-empty rule) as
     *  `createAgent`/`updateAgent`. */
    if (Array.isArray(revertToVersion.skills) && revertToVersion.skills.length > 0) {
      const prunedSkills = await filterExistingSkillIds(
        mongoose,
        revertToVersion.skills as string[],
      );
      revertToVersion.skills = prunedSkills;
      if (prunedSkills.length === 0) {
        revertToVersion.skills_enabled = false;
      }
    }

    const revertedAgent = await Agent.findOneAndUpdate(
      { $and: [searchParameter, configurationVersionFilter(version)] },
      { ...revertToVersion, $inc: { configVersion: 1 } },
      {
        new: true,
      },
    ).lean<IAgent>();
    if (!revertedAgent) {
      throw new ConfigurationConflictError();
    }
    return revertedAgent;
  }

  /**
   * Counts the number of promoted agents.
   */
  async function countPromotedAgents(): Promise<number> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    return await Agent.countDocuments({ is_promoted: true });
  }

  /** Removes an agent from the favorites of specified users. */
  async function removeAgentFromUserFavorites(
    resourceId: string,
    userIds: string[],
  ): Promise<void> {
    const Agent = mongoose.models.Agent as Model<IAgent>;
    const User = mongoose.models.User as Model<unknown>;

    const agent = await Agent.findOne({ _id: resourceId }, { id: 1 }).lean();
    if (!agent) {
      return;
    }

    await User.updateMany(
      { _id: { $in: userIds }, 'favorites.agentId': agent.id },
      { $pull: { favorites: { agentId: agent.id } } },
    );
  }

  return {
    getAgent,
    getAgents,
    createAgent,
    hasAgentWithMCPServerName,
    getMCPServerNamesByAgentIds,
    updateAgent,
    deleteAgent,
    deleteUserAgents,
    revertAgentVersion,
    countPromotedAgents,
    addAgentResourceFile,
    addAgentResourceFileForTenant,
    getListAgentsByAccess,
    listTenantAgents,
    removeAgentResourceFiles,
    removeAgentResourceFilesForTenant,
    generateActionMetadataHash,
    removeAgentFromUserFavorites,
    removeAgentResourceFilesFromAllAgents,
    removeAgentResourceFilesFromAllAgentsForTenant,
  };
}

export type AgentMethods = ReturnType<typeof createAgentMethods>;
