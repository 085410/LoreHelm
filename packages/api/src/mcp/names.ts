import {
  MCPServiceIdentifierSchema,
  normalizeMCPServiceComparisonName,
} from '@lorehelm/data-provider';
import type { Types } from 'mongoose';
import type { IMCPServiceCatalog, MCPServerDocument } from '@lorehelm/data-schemas';

type CatalogNameRecord = Pick<IMCPServiceCatalog, '_id' | 'name' | 'nameKey'>;
type ServerNameRecord = Pick<
  MCPServerDocument,
  '_id' | 'sourceType' | 'catalogId' | 'displayNameKey'
> & { config?: { title?: string } };

export type MCPServiceNameRepository = {
  listMCPServiceCatalogNameRecords: () => Promise<CatalogNameRecord[]>;
  listMCPServerNameRecords: () => Promise<ServerNameRecord[]>;
  findMCPServiceCatalogNamesByIds: (
    catalogIds: Types.ObjectId[],
  ) => Promise<Array<Pick<IMCPServiceCatalog, '_id' | 'name'>>>;
};

export const MCPServiceNameConflictCodes = {
  CATALOG: 'CATALOG_MCP_NAME_CONFLICT',
  TENANT: 'TENANT_MCP_NAME_CONFLICT',
} as const;

export class MCPServiceNameConflictError extends Error {
  readonly statusCode = 409;

  constructor(
    readonly code: (typeof MCPServiceNameConflictCodes)[keyof typeof MCPServiceNameConflictCodes],
  ) {
    super('An MCP service with the same name already exists');
    this.name = 'MCPServiceNameConflictError';
    Object.setPrototypeOf(this, MCPServiceNameConflictError.prototype);
  }
}

function objectId(value: { toString(): string } | string | undefined): string {
  return value?.toString() ?? '';
}

export class MCPCatalogKeyError extends Error {
  readonly statusCode = 400;
  readonly code = 'INVALID_CATALOG_KEY';

  constructor() {
    super('A valid custom MCP service identifier is required');
    this.name = 'MCPCatalogKeyError';
  }
}

export function parseMCPServiceCatalogKey(value: unknown): string {
  const parsed = MCPServiceIdentifierSchema.safeParse(value);
  if (!parsed.success) throw new MCPCatalogKeyError();
  return parsed.data;
}

export async function assertMCPServiceCatalogNameAvailable(
  repository: Pick<MCPServiceNameRepository, 'listMCPServiceCatalogNameRecords'>,
  name: string,
  excludeCatalogId?: string,
): Promise<void> {
  const comparisonName = normalizeMCPServiceComparisonName(name);
  const records = await repository.listMCPServiceCatalogNameRecords();
  const conflict = records.some(
    (record) =>
      objectId(record._id) !== excludeCatalogId &&
      normalizeMCPServiceComparisonName(record.name) === comparisonName,
  );
  if (conflict) {
    throw new MCPServiceNameConflictError(MCPServiceNameConflictCodes.CATALOG);
  }
}

export async function assertTenantMCPServiceNameAvailable(
  repository: Pick<
    MCPServiceNameRepository,
    'listMCPServerNameRecords' | 'findMCPServiceCatalogNamesByIds'
  >,
  name: string,
  excludeServerId?: string,
): Promise<void> {
  const records = (await repository.listMCPServerNameRecords()).filter(
    (record) => record.sourceType !== 'PERSONAL',
  );
  const catalogIds = Array.from(
    new Map(
      records
        .filter((record) => record.sourceType === 'PLATFORM_MANAGED' && record.catalogId)
        .map((record) => [objectId(record.catalogId), record.catalogId as Types.ObjectId]),
    ).values(),
  );
  const catalogs = await repository.findMCPServiceCatalogNamesByIds(catalogIds);
  const catalogNames = new Map(catalogs.map((catalog) => [objectId(catalog._id), catalog.name]));
  const comparisonName = normalizeMCPServiceComparisonName(name);
  const conflict = records.some((record) => {
    if (objectId(record._id) === excludeServerId) return false;
    const displayName =
      record.sourceType === 'PLATFORM_MANAGED'
        ? catalogNames.get(objectId(record.catalogId))
        : record.config?.title;
    return Boolean(
      displayName && normalizeMCPServiceComparisonName(displayName) === comparisonName,
    );
  });
  if (conflict) {
    throw new MCPServiceNameConflictError(MCPServiceNameConflictCodes.TENANT);
  }
}

export function isMCPNameKeyDuplicateError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const duplicate = error as {
    code?: number;
    keyPattern?: Record<string, number>;
    message?: string;
  };
  if (duplicate.code !== 11000) return false;
  return (
    duplicate.keyPattern?.nameKey === 1 ||
    duplicate.keyPattern?.displayNameKey === 1 ||
    duplicate.message?.includes('mcp_catalog_name_key_unique') === true ||
    duplicate.message?.includes('mcp_tenant_name_key_unique') === true
  );
}
