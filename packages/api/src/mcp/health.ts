import type { IMCPServiceCatalog, MCPServerDocument } from '@lorehelm/data-schemas';
import type { Types } from 'mongoose';

export type FindMCPHealthCatalog = (id: Types.ObjectId) => Promise<IMCPServiceCatalog | null>;

export async function readMCPInspectionSnapshot(
  server: MCPServerDocument,
  findCatalog?: FindMCPHealthCatalog,
): Promise<Pick<MCPServerDocument, 'health' | 'inspection'>> {
  if (server.sourceType !== 'PLATFORM_MANAGED' || !server.catalogId || !findCatalog)
    return { health: server.health, inspection: server.inspection };
  const catalog = await findCatalog(server.catalogId).catch(() => null);
  return { health: catalog?.health, inspection: catalog?.inspection };
}
