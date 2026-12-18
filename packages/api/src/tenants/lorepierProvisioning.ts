import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { logger, tenantStorage } from '@lorehelm/data-schemas';
import type { Response } from 'express';
import type { FilterQuery } from 'mongoose';
import type { IUser, LorePierBinding, TenantMethods } from '@lorehelm/data-schemas';
import type { TListTenantsResponse, TLorePierBinding } from '@lorehelm/data-provider';
import type { ServerRequest } from '~/types/http';
import type { TenantRepository } from './repository';
import { accountAccessCode } from '~/auth/account';
import {
  ontologyCredentialKey,
  openOntologyCredential,
  sealOntologyCredential,
} from '~/remoteKnowledge/credentials';
import { provisionLorePierWorkspace, LorePierOperatorConfig, LorePierProvisionError } from './lorepier';

const ownerSelection = z.object({ memberId: z.string().regex(/^[a-f\d]{24}$/i) }).strict();
const memberFields = '_id name email username tenantId role accountExpiresAt suspendedAt';
type Member = Pick<
  IUser,
  '_id' | 'name' | 'email' | 'username' | 'tenantId' | 'role' | 'accountExpiresAt' | 'suspendedAt'
>;
type TenantLorePierRequest = ServerRequest<unknown, { tenantId: string }>;
interface LorePierTenantHandlers {
  listState: (
    tenantIds: string[],
  ) => Promise<Pick<TListTenantsResponse, 'LorePierBindings' | 'LorePierProvisioningAvailable'>>;
  listMembers: (req: TenantLorePierRequest, res: Response) => Promise<Response>;
  open: (req: TenantLorePierRequest, res: Response) => Promise<Response>;
}

interface LorePierHandlersDeps
  extends Pick<
    TenantMethods,
    'findLorePierBindings' | 'claimLorePierBinding' | 'updateLorePierBinding'
  > {
  repository: Pick<TenantRepository, 'findByCanonicalId' | 'findActiveByCanonicalId'>;
  findUsers: (
    filter: FilterQuery<IUser>,
    fields: string,
    options: { limit: number; sort?: { name: 1; _id: 1 } },
  ) => Promise<Member[]>;
  operatorConfig?: typeof LorePierOperatorConfig;
  provision?: typeof provisionLorePierWorkspace;
}

function credentialsAvailable(binding: LorePierBinding): boolean {
  return (
    !!binding.ownerPassword &&
    !!binding.ownerAccount &&
    (binding.ownerPasswordExpiresAt?.getTime() ?? 0) > Date.now()
  );
}

function bindingSummary(binding: LorePierBinding): TLorePierBinding {
  return {
    status: binding.openedAt ? 'active' : 'pending',
    workspaceId: binding.workspaceId,
    workspaceName: binding.workspaceName,
    memberId: binding.memberId,
    ownerAccount: binding.ownerAccount,
    credentialsAvailable: credentialsAvailable(binding),
    openedAt: binding.openedAt?.toISOString(),
    url: binding.openedAt ? (binding.publicOrigin ?? binding.origin) : undefined,
  };
}

function respondError(res: Response, error: unknown) {
  if (error instanceof LorePierProvisionError) {
    return res.status(error.status).json({ code: error.code });
  }
  if ((error as { code?: number } | null)?.code === 11000) {
    return res.status(409).json({ code: 'workspace_already_linked' });
  }
  logger.warn('[LorePierProvisioning] operation failed', {
    type: error instanceof Error ? error.name : 'Unknown',
  });
  return res.status(502).json({ code: 'upstream_unavailable' });
}

function initialCredentials(tenantId: string, binding: LorePierBinding) {
  if (!credentialsAvailable(binding) || !binding.ownerPassword || !binding.ownerAccount) return;
  return {
    account: binding.ownerAccount,
    password: openOntologyCredential(binding.ownerPassword, tenantId, binding.operationId, 'owner'),
  };
}

export function createLorePierTenantHandlers(deps: LorePierHandlersDeps): LorePierTenantHandlers {
  const getConfig = deps.operatorConfig ?? LorePierOperatorConfig;
  const provision = deps.provision ?? provisionLorePierWorkspace;

  async function listState(
    tenantIds: string[],
  ): Promise<Pick<TListTenantsResponse, 'LorePierBindings' | 'LorePierProvisioningAvailable'>> {
    const rows = tenantIds.length ? await deps.findLorePierBindings(tenantIds) : [];
    return {
      LorePierProvisioningAvailable: getConfig() !== null,
      LorePierBindings: Object.fromEntries(
        rows.flatMap(({ _id, LorePier }) => (LorePier ? [[_id, bindingSummary(LorePier)]] : [])),
      ),
    };
  }

  async function listMembers(req: TenantLorePierRequest, res: Response) {
    res.set('Cache-Control', 'no-store');
    try {
      const tenant = await deps.repository.findActiveByCanonicalId(req.params.tenantId);
      if (!tenant) return res.status(404).json({ code: 'tenant_unavailable' });
      const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
      const escaped = query.replace(/[^a-zA-Z0-9\p{L}\p{N} _-]/gu, (value) => '\\' + value);
      const regex = new RegExp('^' + escaped, 'i');
      const filter: FilterQuery<IUser> = {
        tenantId: tenant._id,
        role: 'ADMIN',
        ...(query ? { $or: [{ name: regex }, { email: regex }, { username: regex }] } : {}),
      };
      const users = await tenantStorage.run({ tenantId: tenant._id }, () =>
        deps.findUsers(filter, memberFields, { limit: 25, sort: { name: 1, _id: 1 } }),
      );
      return res.json({
        members: users
          .filter(
            (user) =>
              user.tenantId === tenant._id &&
              user._id &&
              user.role === 'ADMIN' &&
              !accountAccessCode(user),
          )
          .map((user) => ({
            id: String(user._id),
            name: user.name,
            username: user.username,
            email: user.email,
          })),
      });
    } catch (error) {
      return respondError(res, error);
    }
  }

  async function open(req: TenantLorePierRequest, res: Response) {
    res.set('Cache-Control', 'no-store');
    try {
      const operatorId = req.user?.id;
      if (!operatorId) return res.status(401).json({ code: 'unauthorized' });
      const parsed = ownerSelection.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ code: 'invalid_input' });
      const tenant = await deps.repository.findByCanonicalId(req.params.tenantId);
      if (tenant?.status !== 'ACTIVE') {
        return res.status(404).json({ code: 'tenant_unavailable' });
      }
      const tenantId = tenant._id;
      const { memberId } = parsed.data;
      const [{ LorePier: current } = {}] = await deps.findLorePierBindings([tenantId]);
      if (current?.openedAt) {
        if (current.memberId !== memberId)
          return res.status(409).json({ code: 'operation_mismatch' });
        return res.json({
          binding: bindingSummary(current),
          credentials: initialCredentials(tenantId, current),
        });
      }

      const config = getConfig();
      if (!config) return res.status(503).json({ code: 'operator_missing' });
      const [member] = await tenantStorage.run({ tenantId }, () =>
        deps.findUsers({ tenantId, _id: memberId, role: 'ADMIN' }, memberFields, { limit: 1 }),
      );
      if (
        !member ||
        member.role !== 'ADMIN' ||
        member.tenantId !== tenantId ||
        String(member._id) !== memberId ||
        accountAccessCode(member)
      ) {
        return res.status(400).json({ code: 'member_invalid' });
      }
      if (
        current &&
        (current.memberId !== memberId ||
          current.origin !== config.origin ||
          !current.ownerPassword)
      ) {
        return res.status(409).json({ code: 'operation_mismatch' });
      }

      const key = ontologyCredentialKey();
      const operationId = current?.operationId ?? randomUUID();
      const password = current?.ownerPassword
        ? openOntologyCredential(current.ownerPassword, tenantId, operationId, 'owner')
        : 'Aa1!' + randomBytes(21).toString('base64url');
      const leaseId = randomUUID();
      const binding: LorePierBinding = {
        ...(current ?? {
          operationId,
          origin: config.origin,
          publicOrigin: config.publicOrigin,
          memberId,
          ownerPassword: sealOntologyCredential(key, password, tenantId, operationId, 'owner'),
          openedBy: operatorId,
        }),
        leaseId,
        leaseUntil: new Date(Date.now() + 120_000),
      };
      if (!(await deps.claimLorePierBinding(tenantId, binding, current != null))) {
        return res.status(409).json({ code: 'operation_busy' });
      }

      const persist = async (value: LorePierBinding) => {
        if (!(await deps.updateLorePierBinding(tenantId, leaseId, value))) {
          throw new LorePierProvisionError(409, 'operation_busy');
        }
      };
      try {
        const remote = await provision(config, {
          chat_tenant_id: tenantId,
          operation_id: operationId,
          slug: tenant.slug,
          name: Array.from(tenant.name.trim()).slice(0, 128).join(''),
          password,
        });
        const opened: LorePierBinding = {
          ...binding,
          workspaceId: remote.workspace_id,
          workspaceName: remote.workspace_name,
          ownerId: remote.owner_id,
          ownerAccount: remote.owner_account,
          ownerPasswordExpiresAt: new Date(Date.now() + 24 * 60 * 60_000),
          wikiCredential: {
            keyId: remote.key_id,
            encryptedKey: sealOntologyCredential(key, remote.api_key, tenantId, operationId, 'api'),
            assetEndpointId: remote.asset_id,
            encryptedAssetToken: sealOntologyCredential(
              key,
              remote.asset_token,
              tenantId,
              operationId,
              'assets',
            ),
          },
          openedAt: new Date(),
          openedBy: operatorId,
          leaseId: undefined,
          leaseUntil: undefined,
        };
        await persist(opened);
        logger.info('[LorePierProvisioning] tenant opened', {
          tenantId,
          workspaceId: opened.workspaceId,
          operatorId,
        });
        return res.status(201).json({
          binding: bindingSummary(opened),
          credentials: { account: remote.owner_account, password },
        });
      } catch (error) {
        await persist({ ...binding, leaseId: undefined, leaseUntil: undefined });
        throw error;
      }
    } catch (error) {
      return respondError(res, error);
    }
  }

  return { listState, listMembers, open };
}
