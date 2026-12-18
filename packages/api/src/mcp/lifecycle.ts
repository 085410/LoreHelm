import mongoose from 'mongoose';
import type { ParsedServerConfig } from './types';

export type MCPNetworkMode = 'AUTOMATIC' | 'MANUAL';
export type MCPLifecycleIdentity = Pick<
  ParsedServerConfig,
  'dbId' | 'catalogId' | 'source' | 'sourceType' | 'lifecycleStatus'
>;

/** A persisted source is authoritative even when a registry snapshot is stale.
 * Manual intent is supplied only by authenticated management operations. */
export async function resolveMcpLifecycleState(
  config: MCPLifecycleIdentity,
  tenantId?: string,
): Promise<{ status: 'ACTIVE' | 'DISABLED'; identity: string }> {
  const identity = config.dbId ?? config.catalogId ?? config.source ?? 'config';
  const disabled = { status: 'DISABLED' as const, identity };
  if (config.lifecycleStatus === 'DISABLED') return disabled;
  let catalogId = config.catalogId;
  if (config.dbId) {
    if (!tenantId || !mongoose.Types.ObjectId.isValid(config.dbId)) return disabled;
    const server = await mongoose.connection
      .collection('mcpservers')
      .findOne(
        { _id: new mongoose.Types.ObjectId(config.dbId), tenantId },
        { projection: { status: 1, sourceType: 1, catalogId: 1, entitlementId: 1 } },
      );
    if (!server || server.status === 'DISABLED') return disabled;
    if (server.sourceType === 'PLATFORM_MANAGED') {
      if (!server.catalogId || !server.entitlementId) return disabled;
      catalogId = String(server.catalogId);
      const entitlement = await mongoose.connection.collection('tenantmcpentitlements').findOne({
        _id: server.entitlementId,
        tenantId,
        catalogId: server.catalogId,
        provisionedServerId: server._id,
        status: 'ACTIVE',
      });
      if (!entitlement) return disabled;
    }
  }
  if (catalogId) {
    if (!mongoose.Types.ObjectId.isValid(catalogId)) return disabled;
    const catalog = await mongoose.connection.collection('mcpservicecatalogs').findOne(
      {
        _id: new mongoose.Types.ObjectId(catalogId),
        status: 'ACTIVE',
      },
      { projection: { _id: 1 } },
    );
    if (!catalog) return disabled;
  }
  return { status: 'ACTIVE', identity };
}

export async function assertMcpNetworkAccess(
  config: MCPLifecycleIdentity,
  tenantId?: string,
  mode: MCPNetworkMode = 'AUTOMATIC',
): Promise<void> {
  if (mode === 'MANUAL') return;
  const lifecycle = await resolveMcpLifecycleState(config, tenantId);
  if (lifecycle.status === 'DISABLED') {
    throw Object.assign(new Error('MCP service is disabled'), { code: 'MCP_SERVER_DISABLED' });
  }
}
