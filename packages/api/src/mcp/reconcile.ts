import mongoose from 'mongoose';
import { runAsSystem, tenantStorage } from '@lorehelm/data-schemas';
import type { ICapabilityToolMapping, MCPServerDocument } from '@lorehelm/data-schemas';
import type { MCPToolContract } from './types';
import type { Model } from 'mongoose';
import { fingerprintMCPToolContract } from '~/businessSkills/catalog';
import { publishMCPStateChanged, MCPStateAudiences, MCPStateScopes } from './stateEvents';

/** Invalidations carry no tool data; distributed tenant views refresh their own authorized lists. */
export async function publishMCPInventoryChange(
  kind: 'PLATFORM_CATALOG' | 'MCP_SERVER',
  tenantId?: string,
  providerId?: string,
  db: typeof mongoose = mongoose,
): Promise<void> {
  if (kind === 'MCP_SERVER') {
    if (!tenantId) throw new Error('TENANT_REQUIRED');
    const server = providerId
      ? await (db.models.MCPServer as Model<MCPServerDocument>)
          .findOne({ _id: providerId, tenantId })
          .select('sourceType author')
          .lean<MCPServerDocument>()
      : null;
    if (server?.sourceType === 'PERSONAL' && !server.author) return;
    await publishMCPStateChanged({
      scope: MCPStateScopes.SERVER,
      audience:
        server?.sourceType === 'PERSONAL' ? MCPStateAudiences.USER : MCPStateAudiences.TENANT,
      tenantId,
      ...(server?.sourceType === 'PERSONAL' && { userId: server.author!.toString() }),
    });
    return;
  }
  await publishMCPStateChanged({
    scope: MCPStateScopes.CATALOG,
    audience: MCPStateAudiences.PLATFORM,
  });
  if (!providerId) return;
  const tenants = await runAsSystem(async () =>
    (db.models.MCPServer as Model<MCPServerDocument>)
      .distinct('tenantId', {
        sourceType: 'PLATFORM_MANAGED',
        catalogId: providerId,
      })
      .maxTimeMS(5000),
  );
  await Promise.all(
    tenants
      .filter((id) => typeof id === 'string' && id.length > 0)
      .map((id) =>
        publishMCPStateChanged({
          scope: MCPStateScopes.CATALOG,
          audience: MCPStateAudiences.TENANT,
          tenantId: id,
        }),
      ),
  );
}

/** Called only with a successfully completed tools/list observation. */
export async function reconcileMCPInventory(
  providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER',
  providerId: string,
  tools: MCPToolContract[],
  tenantId?: string,
  db: typeof mongoose = mongoose,
): Promise<number> {
  if (providerKind === 'MCP_SERVER' && !tenantId) throw new Error('TENANT_REQUIRED');
  const reconcile = async () => {
    const model = db.models.CapabilityToolMapping as Model<ICapabilityToolMapping>;
    const ownership =
      providerKind === 'PLATFORM_CATALOG'
        ? { ownershipScope: 'PLATFORM', tenantId: { $exists: false } }
        : { ownershipScope: 'TENANT', tenantId };
    const records = await model
      .find({ ...ownership, providerKind, providerId, status: 'ACTIVE' })
      .maxTimeMS(5000)
      .lean<ICapabilityToolMapping[]>();
    const current = new Map(tools.map((tool) => [tool.name, tool]));
    let changed = 0;
    for (const record of records) {
      const tool = current.get(record.toolName);
      if (
        tool &&
        fingerprintMCPToolContract(
          {
            ...record.contractSnapshot,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema,
            outputSchema: tool.outputSchema,
          },
          { providerKind, providerId },
        ) === record.contractFingerprint
      )
        continue;
      const result = await model.updateOne(
        { _id: record._id, ...ownership, version: record.version, status: 'ACTIVE' },
        { $set: { status: 'STALE' }, $inc: { version: 1 } },
      );
      changed += result.modifiedCount;
    }
    return changed;
  };
  let changed =
    providerKind === 'PLATFORM_CATALOG'
      ? await runAsSystem(reconcile)
      : await tenantStorage.run({ tenantId }, reconcile);
  if (providerKind === 'PLATFORM_CATALOG') {
    const servers = await runAsSystem(async () =>
      (db.models.MCPServer as Model<MCPServerDocument>)
        .find({ sourceType: 'PLATFORM_MANAGED', catalogId: providerId })
        .select('_id tenantId')
        .maxTimeMS(5000)
        .lean<MCPServerDocument[]>(),
    );
    for (const server of servers) {
      if (!server.tenantId) continue;
      changed += await reconcileMCPInventory(
        'MCP_SERVER',
        String(server._id),
        tools,
        server.tenantId,
        db,
      );
    }
  }
  return changed;
}
