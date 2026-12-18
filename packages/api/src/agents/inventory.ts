import { Types } from 'mongoose';
import { getRoleLabelExcludedIds } from '@lorehelm/data-schemas';
import type { AgentCatalogMcpDependency, IAgentCatalog, IUser } from '@lorehelm/data-schemas';
import type { Model } from 'mongoose';

type AuthorFields = {
  author?: { toString(): string } | string | null;
  authorName?: string | null;
  sourceType?: string | null;
};

function displayName(value?: string | null): string | null {
  const name = value?.trim();
  return name && !name.includes('@') && !Types.ObjectId.isValid(name) ? name : null;
}

export async function findAuthoredAgentCatalogIds(
  mongoose: typeof import('mongoose'),
  userId: string,
  catalogIds?: Types.ObjectId[],
): Promise<Types.ObjectId[]> {
  const Catalog = mongoose.models.AgentCatalog as Model<IAgentCatalog>;
  return await Catalog.distinct('_id', {
    createdBy: userId,
    ...(catalogIds && { _id: { $in: catalogIds } }),
  });
}

export async function withOfficialAgentEditors<T extends Record<string, unknown>>(
  mongoose: typeof import('mongoose'),
  agents: T[],
  editorId?: string,
): Promise<
  Array<Omit<T, 'catalogId'> & { officialEditorCatalogId?: string; platformAuthor?: true }>
> {
  const catalogIds = agents.flatMap((agent) =>
    agent.sourceType === 'PLATFORM_MANAGED' && Types.ObjectId.isValid(String(agent.catalogId))
      ? [new Types.ObjectId(String(agent.catalogId))]
      : [],
  );
  const [editable, platformAuthors] = await Promise.all([
    editorId && catalogIds.length
      ? findAuthoredAgentCatalogIds(mongoose, editorId, catalogIds)
      : [],
    agents.some((agent) => agent.sourceType !== 'PLATFORM_MANAGED' && agent.author)
      ? getRoleLabelExcludedIds(mongoose)
      : [],
  ]);
  const editableIds = new Set(editable.map(String));
  const platformAuthorIds = new Set(platformAuthors.map(String));
  return agents.map(({ catalogId, ...agent }) => ({
    ...agent,
    ...(platformAuthorIds.has(String(agent.author)) && { platformAuthor: true }),
    ...(agent.sourceType === 'PLATFORM_MANAGED' &&
      editableIds.has(String(catalogId)) && { officialEditorCatalogId: String(catalogId) }),
  }));
}

export async function withAgentAuthors<T>(
  agents: T[],
  tenantId: string | undefined,
  findUsers: (
    filter: { _id: { $in: string[] }; tenantId: string },
    fields: string,
  ) => Promise<IUser[]>,
): Promise<Array<T & { authorName: string | null }>> {
  const items = agents.map((agent) => ({ agent, fields: agent as AuthorFields }));
  const ids = [
    ...new Set(
      items.flatMap(({ fields }) => {
        const id = fields.author?.toString();
        return fields.sourceType !== 'PLATFORM_MANAGED' && id && Types.ObjectId.isValid(id)
          ? [id]
          : [];
      }),
    ),
  ];
  const users =
    tenantId && ids.length
      ? await findUsers({ _id: { $in: ids }, tenantId }, '_id name tenantId')
      : [];
  const names = new Map(
    users
      .filter((user) => user.tenantId === tenantId)
      .map((user) => [String(user._id), displayName(user.name)]),
  );
  return items.map(({ agent, fields }) => ({
    ...agent,
    authorName:
      fields.sourceType === 'PLATFORM_MANAGED'
        ? displayName(fields.authorName)
        : (names.get(String(fields.author)) ?? null),
  }));
}

export type AgentInventorySourceType = 'PLATFORM_MANAGED' | 'TENANT_MANAGED';

export type TenantInventoryAgentRecord = {
  _id: { toString(): string } | string;
  id: string;
  name?: string | null;
  description?: string | null;
  avatar?: { filepath: string; source: string } | null;
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  workflowRequired?: boolean;
  model?: string | null;
  tools?: string[];
  requestedMcpDependencies?: AgentCatalogMcpDependency[];
  skillBindings?: Array<{ skillId: { toString(): string } | string }>;
  author?: { toString(): string } | string | null;
  authorName?: string | null;
  sourceType?: string | null;
  category?: string | null;
  updatedAt?: Date | string;
};

export type AgentInventorySkillSummary = {
  name: string | null;
  status: 'ACTIVE' | 'DISABLED' | 'UNAVAILABLE';
};

export type TenantAgentInventoryItem = {
  _id: string;
  id: string;
  name: string | null;
  description: string | null;
  avatar?: { filepath: string; source: string } | null;
  toolExecutionMode: 'DIRECT_MCP' | 'SKILL_DERIVED';
  workflowRequired: boolean;
  model: string | null;
  tools?: string[];
  requestedMcpDependencies?: AgentCatalogMcpDependency[];
  skills: AgentInventorySkillSummary[];
  author: string | null;
  authorName?: string | null;
  sourceType: AgentInventorySourceType;
  category?: string | null;
  updatedAt?: Date | string;
  isMine: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

export function serializeTenantInventoryAgent(
  agent: TenantInventoryAgentRecord,
  requesterId: string,
  skills: AgentInventorySkillSummary[] = [],
): TenantAgentInventoryItem {
  const sourceType: AgentInventorySourceType =
    agent.sourceType === 'PLATFORM_MANAGED' ? 'PLATFORM_MANAGED' : 'TENANT_MANAGED';
  const platformManaged = sourceType === 'PLATFORM_MANAGED';
  const author = agent.author != null ? String(agent.author) : null;

  return {
    _id: typeof agent._id === 'string' ? agent._id : agent._id.toString(),
    id: agent.id,
    name: agent.name ?? null,
    description: agent.description ?? null,
    avatar: agent.avatar ?? null,
    model: agent.model ?? null,
    toolExecutionMode: agent.toolExecutionMode ?? 'DIRECT_MCP',
    workflowRequired: agent.workflowRequired === true,
    tools: agent.tools ? [...agent.tools] : undefined,
    requestedMcpDependencies: platformManaged
      ? agent.requestedMcpDependencies?.map((dependency) => ({
          catalogKey: dependency.catalogKey,
          tools: [...dependency.tools],
        }))
      : undefined,
    skills,
    author,
    authorName: agent.authorName ?? null,
    sourceType,
    category: agent.category ?? null,
    updatedAt: agent.updatedAt,
    isMine: author != null && author === requesterId,
    canEdit: !platformManaged && author === requesterId,
    canDelete: !platformManaged && author === requesterId,
  };
}
