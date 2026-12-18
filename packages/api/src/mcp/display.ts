import { Types } from 'mongoose';

export type MCPDisplayNameSource = {
  sourceType?: 'PLATFORM_MANAGED' | 'TENANT_MANAGED' | 'PERSONAL';
  catalogId?: string | Types.ObjectId | null;
  title?: unknown;
  config?: { title?: unknown } | null;
};

export type MCPDisplayNameCatalog = {
  _id: string | Types.ObjectId;
  name?: string | null;
};

export type FindMCPDisplayNameCatalogs = (
  catalogIds: Types.ObjectId[],
) => Promise<MCPDisplayNameCatalog[]>;

function nonEmptyName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name || undefined;
}

function catalogIdOf(source: MCPDisplayNameSource): string | undefined {
  if (source.catalogId == null) return undefined;
  const catalogId = String(source.catalogId);
  return catalogId || undefined;
}

export async function resolveMCPDisplayNames(
  sources: readonly MCPDisplayNameSource[],
  findCatalogs?: FindMCPDisplayNameCatalogs,
): Promise<Array<string | undefined>> {
  const catalogIds = new Map<string, Types.ObjectId>();
  for (const source of sources) {
    const catalogId = catalogIdOf(source);
    if (!catalogId || catalogIds.has(catalogId) || !Types.ObjectId.isValid(catalogId)) continue;
    catalogIds.set(catalogId, new Types.ObjectId(catalogId));
  }

  const catalogs =
    findCatalogs && catalogIds.size > 0
      ? await findCatalogs([...catalogIds.values()]).catch(() => [])
      : [];
  const namesByCatalogId = new Map(
    catalogs.flatMap((catalog) => {
      const name = nonEmptyName(catalog.name);
      return name ? [[String(catalog._id), name] as const] : [];
    }),
  );

  return sources.map((source) => {
    const catalogId = catalogIdOf(source);
    if (catalogId) return namesByCatalogId.get(catalogId);
    if (source.sourceType === 'PLATFORM_MANAGED') return undefined;
    return nonEmptyName(source.config?.title) ?? nonEmptyName(source.title);
  });
}
