import { z } from 'zod';
import { getTenantId, logger } from '@lorehelm/data-schemas';
import type { Response } from 'express';
import type { LorePierBinding, TenantMethods, TenantOntologyEntry } from '@lorehelm/data-schemas';
import type { OntologyGrant, RemoteKnowledgeConnection } from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types/http';
import type {
  OntologyRegisteredSource,
  OntologyRegistryDependencies,
  OntologyTenant,
} from './registry';
import { registeredSources, resolveRegisteredSources } from './registry';
import { RemoteKnowledgeError, remoteKnowledgeSourceId } from './config';
import { connectOntologyOwner } from './owner';
import { RemoteKnowledgeService } from './service';
import { ontologyCredentialKey, sealOntologyCredential } from './credentials';

const credentials = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});
const revision = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER - 1);
const attachSchema = credentials.extend({ knowledgeBaseId: z.string().uuid(), revision }).strict();
const enabledSchema = z.object({ revision, enabled: z.boolean() }).strict();
const grantSchema = z
  .object({
    type: z.enum(['user', 'group', 'role']),
    id: z.string().min(1).max(80),
    level: z.enum(['browse', 'enhance']),
  })
  .strict();
const grantInput = z
  .object({ revision, grants: z.array(grantSchema).max(200).nullable() })
  .strict();
type ManagementRequest = ServerRequest<unknown, { sourceId: string }>;
type Handler = (req: ManagementRequest, res: Response) => Promise<Response>;
type Action = (
  tenant: OntologyTenant,
  req: ManagementRequest,
  res: Response,
) => Promise<Response> | Response;

interface ManagementDependencies extends OntologyRegistryDependencies {
  save: TenantMethods['saveTenantOntology'];
  principalName: (tenantId: string, type: 'user' | 'group', id: string) => Promise<string | null>;
  connect?: typeof connectOntologyOwner;
  validateWiki?: (
    workspace: LorePierBinding,
    knowledgeBaseId: string,
    apiKey: string,
  ) => Promise<void>;
}

interface ManagementHandlers {
  read: Handler;
  discover: Handler;
  attach: Handler;
  enable: Handler;
  permissions: Handler;
}

async function validateWiki(workspace: LorePierBinding, knowledgeBaseId: string, apiKey: string) {
  const service = new RemoteKnowledgeService({
    baseUrl: workspace.origin,
    publicUrl: workspace.publicOrigin ?? workspace.origin,
    name: workspace.workspaceName ?? '',
    tenantId: '',
    knowledgeBaseId,
    apiKey,
    timeoutMs: 12_000,
    serviceIdentifier: '',
    mcpEndpointId: '',
    serverId: '',
  });
  await Promise.all([service.wiki('stats', {}), service.wiki('graph', { limit: '1' })]);
}

export function createOntologyManagement(deps: ManagementDependencies): ManagementHandlers {
  const connect = deps.connect ?? connectOntologyOwner;
  const requireWorkspace = (tenant: OntologyTenant) => {
    const workspace = tenant.LorePier;
    if (!workspace?.openedAt || !workspace.workspaceId || workspace.wikiCredential) {
      throw new RemoteKnowledgeError(409, 'ONTOLOGY_WORKSPACE_REQUIRED');
    }
    return { ...workspace, workspaceId: workspace.workspaceId };
  };

  const state = (
    tenant: OntologyTenant,
    sources: OntologyRegisteredSource[],
  ): RemoteKnowledgeConnection => {
    const workspace = tenant.LorePier;
    return {
      revision: tenant.ontology?.revision ?? 0,
      sources: sources.map((entry) => entry.summary),
      ...(workspace?.openedAt && workspace.workspaceId && workspace.workspaceName
        ? {
            workspace: {
              id: workspace.workspaceId,
              name: workspace.workspaceName,
              originUrl: workspace.publicOrigin ?? workspace.origin,
              autoDiscover: Boolean(workspace.wikiCredential),
            },
          }
        : {}),
    };
  };
  const checkRevision = (tenant: OntologyTenant, version: number) => {
    if ((tenant.ontology?.revision ?? 0) !== version) {
      throw new RemoteKnowledgeError(409, 'ONTOLOGY_SETTINGS_CHANGED');
    }
  };
  const save = async (
    tenant: OntologyTenant,
    version: number,
    entry: TenantOntologyEntry,
    catalog?: OntologyRegisteredSource[],
  ) => {
    const previous = tenant.ontology?.entries ?? [];
    const entries = previous.filter((item) => item.id !== entry.id);
    if (entries.length >= 64) throw new RemoteKnowledgeError(409, 'ONTOLOGY_SOURCE_LIMIT');
    entries.push(entry);
    if (!(await deps.save(tenant._id, version, entries))) {
      throw new RemoteKnowledgeError(409, 'ONTOLOGY_SETTINGS_CHANGED');
    }
    const next = { ...tenant, ontology: { revision: version + 1, entries } };
    const sources = catalog
      ? catalog.map((source) => {
          if (source.summary.id !== entry.id) return source;
          const connection = entry.connection;
          const workspace = tenant.LorePier;
          const matchesWorkspace =
            !connection ||
            (Boolean(workspace?.openedAt) &&
              workspace?.workspaceId === connection.workspaceId &&
              workspace.origin === connection.origin);
          return {
            ...source,
            entry,
            summary: {
              ...source.summary,
              enabled: matchesWorkspace && !entry.disabled,
              grants: source.summary.managed ? (entry.grants ?? []) : entry.grants,
            },
          };
        })
      : await resolveRegisteredSources(next, deps);
    return state(next, sources);
  };
  const parse = <T extends z.ZodType>(schema: T, body: unknown): z.infer<T> => {
    const result = schema.safeParse(body);
    if (!result.success) throw new RemoteKnowledgeError(400, 'ONTOLOGY_INVALID_INPUT');
    return result.data;
  };
  const handle =
    (action: Action): Handler =>
    async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      const tenantId = req.user?.tenantId;
      if (!tenantId || tenantId !== getTenantId()) {
        return res.status(403).json({ error: 'REMOTE_KNOWLEDGE_ACCESS_DENIED' });
      }
      try {
        const tenant = await deps.findTenant(tenantId);
        if (!tenant || tenant._id !== tenantId) {
          return res.status(403).json({ error: 'REMOTE_KNOWLEDGE_ACCESS_DENIED' });
        }
        if (tenant.LorePier?.wikiCredential && req.user?.role !== 'ADMIN') {
          return res.status(403).json({ error: 'REMOTE_KNOWLEDGE_ACCESS_DENIED' });
        }
        return await action(tenant, req, res);
      } catch (error) {
        if (error instanceof RemoteKnowledgeError) {
          return res.status(error.statusCode).json({ error: error.code });
        }
        logger.warn('[remoteKnowledge] Unable to update tenant ontology settings');
        return res.status(503).json({ error: 'REMOTE_KNOWLEDGE_CONFIG_UNAVAILABLE' });
      }
    };
  const getSource = (sources: OntologyRegisteredSource[], id: string) => {
    const source = sources.find((item) => item.summary.id === remoteKnowledgeSourceId(id));
    if (!source) throw new RemoteKnowledgeError(404, 'REMOTE_KNOWLEDGE_SOURCE_NOT_FOUND');
    return source;
  };
  const read = handle(async (tenant, _req, res) =>
    res.json(state(tenant, await resolveRegisteredSources(tenant, deps))),
  );
  const discover = handle(async (tenant, req, res) => {
    const owner = await connect(requireWorkspace(tenant), parse(credentials.strict(), req.body));
    return res.json({ knowledgeBases: await owner.list() });
  });
  const attach = handle(async (tenant, req, res) => {
    const input = parse(attachSchema, req.body);
    checkRevision(tenant, input.revision);
    const workspace = requireWorkspace(tenant);
    const encryptionKey = ontologyCredentialKey();
    const existing = registeredSources(tenant, deps).find(
      (source) => source.summary.knowledgeBaseId === input.knowledgeBaseId,
    );
    if (existing && !existing.summary.managed) {
      throw new RemoteKnowledgeError(409, 'ONTOLOGY_SOURCE_ALREADY_CONFIGURED');
    }
    const previous = existing?.entry?.connection;
    const owner = await connect(workspace, { email: input.email, password: input.password });
    const kb = await owner.get(input.knowledgeBaseId);
    if (!kb.wikiEnabled) throw new RemoteKnowledgeError(400, 'ONTOLOGY_WIKI_REQUIRED');
    const id = existing?.summary.id ?? `lorepier-${kb.id}`;
    const key = await owner.issue(kb.id, `LoreHelm Wiki · ${kb.id}`);
    const sameWorkspace =
      previous?.origin === workspace.origin && previous.workspaceId === workspace.workspaceId;
    let bridge: { id: string; token: string } | undefined;
    let updated: RemoteKnowledgeConnection;
    try {
      await (deps.validateWiki ?? validateWiki)(workspace, kb.id, key.token);
      const savedBridge = sameWorkspace ? previous.assetBridge : undefined;
      if (!savedBridge) bridge = await owner.issueAssetBridge(kb.id);
      updated = await save(tenant, input.revision, {
        id,
        disabled: existing?.entry?.disabled,
        grants: existing?.entry?.grants ?? [{ type: 'role', id: 'ADMIN', level: 'enhance' }],
        connection: {
          workspaceId: workspace.workspaceId,
          origin: workspace.origin,
          knowledgeBaseId: kb.id,
          name: kb.name,
          encryptedKey: sealOntologyCredential(encryptionKey, key.token, tenant._id, id, 'api'),
          keyId: key.id,
          assetBridge: bridge
            ? {
                endpointId: bridge.id,
                encryptedToken: sealOntologyCredential(
                  encryptionKey,
                  bridge.token,
                  tenant._id,
                  id,
                  'assets',
                ),
              }
            : savedBridge,
        },
      });
    } catch (error) {
      // A storage error can arrive after the write committed. Never revoke a live key.
      const current = await deps.findTenant(tenant._id).catch(() => undefined);
      if (
        current &&
        !current.ontology?.entries.some((entry) => entry.connection?.keyId === key.id)
      ) {
        await Promise.allSettled([
          owner.revoke(key.id),
          ...(bridge ? [owner.revokeAssetBridge(bridge.id)] : []),
        ]);
      }
      throw error;
    }
    let warning: string | undefined;
    if (previous && previous.keyId !== key.id && sameWorkspace) {
      try {
        await owner.revoke(previous.keyId);
      } catch {
        warning = 'ONTOLOGY_PREVIOUS_KEY_NOT_REVOKED';
      }
    }
    return res.status(existing ? 200 : 201).json({ ...updated, warning });
  });
  const enable = handle(async (tenant, req, res) => {
    const input = parse(enabledSchema, req.body);
    checkRevision(tenant, input.revision);
    const catalog = await resolveRegisteredSources(tenant, deps);
    const source = getSource(catalog, req.params.sourceId);
    return res.json(
      await save(
        tenant,
        input.revision,
        {
          ...source.entry,
          id: source.summary.id,
          disabled: !input.enabled,
        },
        catalog,
      ),
    );
  });
  const permissions = handle(async (tenant, req, res) => {
    const input = parse(grantInput, req.body);
    checkRevision(tenant, input.revision);
    const catalog = await resolveRegisteredSources(tenant, deps);
    const source = getSource(catalog, req.params.sourceId);
    if (input.grants === null && source.summary.managed) {
      throw new RemoteKnowledgeError(400, 'ONTOLOGY_INVALID_INPUT');
    }
    const seen = new Set<string>();
    const grants: OntologyGrant[] | undefined = input.grants
      ? await Promise.all(
          input.grants.map(async (grant) => {
            const level = source.summary.workspaceDiscovered ? 'enhance' : grant.level;
            const key = `${grant.type}:${grant.id}`;
            if (seen.has(key)) throw new RemoteKnowledgeError(400, 'ONTOLOGY_INVALID_INPUT');
            seen.add(key);
            if (grant.type === 'role') {
              if (!['ADMIN', 'USER'].includes(grant.id)) {
                throw new RemoteKnowledgeError(400, 'ONTOLOGY_INVALID_PRINCIPAL');
              }
              return { ...grant, level };
            }
            if (!/^[a-f\d]{24}$/.test(grant.id)) {
              throw new RemoteKnowledgeError(400, 'ONTOLOGY_INVALID_PRINCIPAL');
            }
            const name = await deps.principalName(tenant._id, grant.type, grant.id);
            if (!name) throw new RemoteKnowledgeError(400, 'ONTOLOGY_INVALID_PRINCIPAL');
            return { ...grant, level, name };
          }),
        )
      : undefined;
    return res.json(
      await save(
        tenant,
        input.revision,
        {
          ...source.entry,
          id: source.summary.id,
          grants,
        },
        catalog,
      ),
    );
  });
  return { read, discover, attach, enable, permissions };
}
