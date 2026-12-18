import type { ITenant, TenantMethods, TenantOntologyEntry } from '@lorehelm/data-schemas';
import type { RemoteKnowledgeManagedSource } from '@lorehelm/data-provider';
import type { RemoteKnowledgeConfig } from './config';
import { RemoteKnowledgeError, remoteKnowledgeConfigs } from './config';
import { openOntologyCredential } from './credentials';
import { discoverWorkspaceWiki } from './workspace';

export type OntologyTenant = Pick<ITenant, '_id' | 'LorePier' | 'ontology'>;
export interface OntologyRegistryDependencies {
  findTenant: TenantMethods['findTenantOntology'];
  configs?: typeof remoteKnowledgeConfigs;
  discover?: typeof discoverWorkspaceWiki;
}

export interface OntologyRegisteredSource {
  summary: RemoteKnowledgeManagedSource;
  legacy?: RemoteKnowledgeConfig;
  workspaceConfig?: RemoteKnowledgeConfig;
  entry?: TenantOntologyEntry;
}

export function registeredSources(
  tenant: OntologyTenant,
  deps: OntologyRegistryDependencies,
): OntologyRegisteredSource[] {
  let legacy: RemoteKnowledgeConfig[] = [];
  try {
    legacy = (deps.configs ?? remoteKnowledgeConfigs)().filter(
      (entry) => entry.tenantId === tenant._id,
    );
  } catch (error) {
    if (
      !(error instanceof RemoteKnowledgeError) ||
      error.code !== 'REMOTE_KNOWLEDGE_NOT_CONFIGURED'
    ) {
      throw error;
    }
  }
  const entries = tenant.ontology?.entries ?? [];
  const workspace = tenant.LorePier;
  const existing = legacy.map((binding) => {
    const id = binding.id ?? 'lorepier-default';
    const entry = entries.find((item) => item.id === id && !item.connection);
    return {
      legacy: binding,
      entry,
      summary: {
        id,
        name: binding.name,
        knowledgeBaseId: binding.knowledgeBaseId,
        originUrl: binding.publicUrl,
        credentialConfigured: Boolean(binding.apiKey),
        managed: false,
        enabled: !entry?.disabled,
        grants: entry?.grants,
      },
    };
  });
  const managed = entries.flatMap((entry) => {
    const connection = entry.connection;
    if (!connection || existing.some((source) => source.summary.id === entry.id)) return [];
    const matchesWorkspace =
      workspace?.openedAt &&
      workspace.workspaceId === connection.workspaceId &&
      workspace.origin === connection.origin;
    return [
      {
        entry,
        summary: {
          id: entry.id,
          name: connection.name,
          knowledgeBaseId: connection.knowledgeBaseId,
          originUrl: workspace?.publicOrigin ?? connection.origin,
          credentialConfigured: Boolean(matchesWorkspace && connection.encryptedKey),
          managed: true,
          enabled: Boolean(matchesWorkspace && !entry.disabled),
          grants: entry.grants ?? [],
        },
      },
    ];
  });
  return [...existing, ...managed];
}

export async function resolveRegisteredSources(
  tenant: OntologyTenant,
  deps: OntologyRegistryDependencies,
): Promise<OntologyRegisteredSource[]> {
  const sources = registeredSources(tenant, deps);
  const workspace = tenant.LorePier;
  const credentials = workspace?.wikiCredential;
  if (!workspace?.openedAt || !workspace.workspaceId || !credentials) return sources;

  const apiKey = openOntologyCredential(
    credentials.encryptedKey,
    tenant._id,
    workspace.operationId,
    'api',
  );
  const assetToken = openOntologyCredential(
    credentials.encryptedAssetToken,
    tenant._id,
    workspace.operationId,
    'assets',
  );
  const catalog = await (deps.discover ?? discoverWorkspaceWiki)(
    workspace.origin,
    workspace.workspaceId,
    apiKey,
  );
  const existingIds = new Set(sources.map(({ summary }) => summary.id));
  const existingKBs = new Set(sources.map(({ summary }) => summary.knowledgeBaseId));
  const entries = new Map(tenant.ontology?.entries.map((entry) => [entry.id, entry]));
  for (const kb of catalog) {
    const id = `lorepier-${kb.id}`;
    if (existingIds.has(id) || existingKBs.has(kb.id)) continue;
    const entry = entries.get(id);
    const publicUrl = workspace.publicOrigin ?? workspace.origin;
    const grants = entry?.grants ?? [];
    existingIds.add(id);
    existingKBs.add(kb.id);
    sources.push({
      entry,
      summary: {
        id,
        name: kb.name,
        knowledgeBaseId: kb.id,
        originUrl: publicUrl,
        credentialConfigured: true,
        managed: true,
        workspaceDiscovered: true,
        enabled: !entry?.disabled,
        grants,
      },
      workspaceConfig: {
        id,
        name: kb.name,
        knowledgeBaseId: kb.id,
        baseUrl: workspace.origin,
        publicUrl,
        tenantId: tenant._id,
        apiKey,
        timeoutMs: 20_000,
        serverId: '',
        serviceIdentifier: '',
        mcpEndpointId: '',
        access: { mode: 'roles', roles: [], userIds: [] },
        ontologyGrants: grants,
        workspaceDiscovered: true,
        assetBridge: { endpointId: credentials.assetEndpointId, token: assetToken },
      },
    });
  }
  return sources;
}

export async function loadOntologyConfigs(
  tenantId: string,
  deps: OntologyRegistryDependencies,
): Promise<RemoteKnowledgeConfig[]> {
  const tenant = await deps.findTenant(tenantId);
  if (!tenant || tenant._id !== tenantId) return [];
  const sources = (await resolveRegisteredSources(tenant, deps)).filter(
    (source) => source.summary.enabled,
  );
  return sources.map(({ summary, legacy, workspaceConfig, entry }): RemoteKnowledgeConfig => {
    if (workspaceConfig) return workspaceConfig;
    if (legacy) return { ...legacy, ontologyGrants: summary.grants };
    const connection = entry?.connection;
    if (!connection) throw new RemoteKnowledgeError(503, 'REMOTE_KNOWLEDGE_CONFIG_INVALID');
    let apiKey = '';
    let assetBridge: RemoteKnowledgeConfig['assetBridge'];
    try {
      apiKey = openOntologyCredential(connection.encryptedKey, tenantId, summary.id, 'api');
    } catch {
      // A stale credential must not take other sources in the catalog offline.
    }
    if (connection.assetBridge) {
      try {
        assetBridge = {
          endpointId: connection.assetBridge.endpointId,
          token: openOntologyCredential(
            connection.assetBridge.encryptedToken,
            tenantId,
            summary.id,
            'assets',
          ),
        };
      } catch {
        // Wiki pages remain readable when a resource token cannot be recovered.
      }
    }
    return {
      id: summary.id,
      name: summary.name,
      tenantId,
      baseUrl: connection.origin,
      publicUrl: summary.originUrl,
      knowledgeBaseId: connection.knowledgeBaseId,
      apiKey,
      timeoutMs: 20_000,
      serverId: '',
      serviceIdentifier: '',
      mcpEndpointId: '',
      access: { mode: 'roles', roles: [], userIds: [] },
      ontologyGrants: summary.grants,
      assetBridge,
    };
  });
}
