import { logger } from '@lorehelm/data-schemas';
import type {
  CreateEmbeddingProfileInput,
  EmbeddingProfileMethods,
  EmbeddingProfileScope,
  UpdateEmbeddingProfileInput,
} from '@lorehelm/data-schemas';
import type { Request, Response } from 'express';
import { resolveRequestTenantId } from '~/middleware/tenant';
import type {
  DiscoverEmbeddingModelsInput,
  EmbeddingModelDiscoveryOutcome,
} from './modelDiscovery';
import type { EmbeddingProfileTestOutcome, EmbeddingProfileTestPrincipal } from './testService';
import {
  createEmbeddingProfileSchema,
  discoverEmbeddingModelsSchema,
  testEmbeddingProfileSchema,
  updateEmbeddingProfileSchema,
} from './validation';

const PROFILE_NOT_FOUND = 'Embedding profile not found';
const CONTEXT_REQUIRED = 'Tenant and user context required';

type EmbeddingProfileUser = {
  id?: string;
  _id?: { toString(): string };
  tenantId?: string;
  role?: string;
};

type EmbeddingProfileRequest = Request & {
  tenantId?: string;
  user?: EmbeddingProfileUser;
};

type EmbeddingProfileHandlerDependencies = Pick<
  EmbeddingProfileMethods,
  | 'createEmbeddingProfile'
  | 'listEmbeddingProfiles'
  | 'getEmbeddingProfile'
  | 'updateEmbeddingProfile'
  | 'deleteEmbeddingProfile'
> & {
  testEmbeddingProfileConnection: (
    principal: EmbeddingProfileTestPrincipal,
    profileId: string,
  ) => Promise<EmbeddingProfileTestOutcome | null>;
  discoverEmbeddingModels: (
    principal: EmbeddingProfileTestPrincipal,
    input: DiscoverEmbeddingModelsInput,
  ) => Promise<EmbeddingModelDiscoveryOutcome | null>;
  isEmbeddingProfileReferenced?: (tenantId: string, profileId: string) => Promise<boolean>;
};

export type EmbeddingProfileHandlers = {
  listProfiles: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
  getProfile: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
  createProfile: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
  updateProfile: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
  deleteProfile: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
  testProfile: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
  discoverModels: (req: EmbeddingProfileRequest, res: Response) => Promise<Response>;
};

function resolveOwnerScope(req: EmbeddingProfileRequest): EmbeddingProfileTestPrincipal | null {
  const requestTenantId = req.tenantId?.trim();
  const userTenantId = req.user?.tenantId?.trim();
  const tenantId = resolveRequestTenantId(req)?.trim();
  const ownerUserId = (req.user?.id ?? req.user?._id?.toString())?.trim();

  if (!tenantId || !userTenantId || !ownerUserId) {
    return null;
  }
  if (requestTenantId && requestTenantId !== userTenantId) {
    return null;
  }
  if (tenantId !== userTenantId) {
    return null;
  }

  return { tenantId, ownerUserId, role: req.user?.role };
}

function validationError(
  res: Response,
  issues: Array<{ path: PropertyKey[]; message: string }>,
): Response {
  return res.status(400).json({
    error: 'Invalid request',
    issues: issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  });
}

export function createEmbeddingProfileHandlers(
  deps: EmbeddingProfileHandlerDependencies,
  options: { scope?: EmbeddingProfileScope } = {},
): EmbeddingProfileHandlers {
  const resourceScope = options.scope ?? 'PERSONAL';
  const scopedPrincipal = (req: EmbeddingProfileRequest) => {
    const principal = resolveOwnerScope(req);
    return principal ? { ...principal, scope: resourceScope } : null;
  };
  async function listProfiles(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    try {
      return res.status(200).json(await deps.listEmbeddingProfiles(scope));
    } catch (error) {
      logger.error('[embedding-profiles] Error listing profiles', error);
      return res.status(500).json({ error: 'Error listing embedding profiles' });
    }
  }

  async function getProfile(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    try {
      const profile = await deps.getEmbeddingProfile(scope, req.params.id);
      return profile
        ? res.status(200).json(profile)
        : res.status(404).json({ error: PROFILE_NOT_FOUND });
    } catch (error) {
      logger.error('[embedding-profiles] Error getting profile', error);
      return res.status(500).json({ error: 'Error getting embedding profile' });
    }
  }

  async function createProfile(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    const parsed = createEmbeddingProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return validationError(res, parsed.error.issues);
    }
    const { scope: _requestedScope, ...input } = parsed.data;
    try {
      return res
        .status(201)
        .json(await deps.createEmbeddingProfile(scope, input as CreateEmbeddingProfileInput));
    } catch (error) {
      logger.error('[embedding-profiles] Error creating profile', error);
      return res.status(500).json({ error: 'Error creating embedding profile' });
    }
  }

  async function updateProfile(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    const parsed = updateEmbeddingProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return validationError(res, parsed.error.issues);
    }
    try {
      const profile = await deps.updateEmbeddingProfile(
        scope,
        req.params.id,
        parsed.data as UpdateEmbeddingProfileInput,
      );
      return profile
        ? res.status(200).json(profile)
        : res.status(404).json({ error: PROFILE_NOT_FOUND });
    } catch (error) {
      logger.error('[embedding-profiles] Error updating profile', error);
      return res.status(500).json({ error: 'Error updating embedding profile' });
    }
  }

  async function deleteProfile(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    try {
      const profile = await deps.getEmbeddingProfile(scope, req.params.id);
      if (!profile) {
        return res.status(404).json({ error: PROFILE_NOT_FOUND });
      }
      if (
        deps.isEmbeddingProfileReferenced &&
        (await deps.isEmbeddingProfileReferenced(scope.tenantId, req.params.id))
      ) {
        return res.status(409).json({
          code: 'EMBEDDING_PROFILE_IN_USE',
          error: 'Embedding profile is used by a knowledge base',
        });
      }
      const deleted = await deps.deleteEmbeddingProfile(scope, req.params.id);
      return deleted ? res.status(204).send() : res.status(404).json({ error: PROFILE_NOT_FOUND });
    } catch (error) {
      logger.error('[embedding-profiles] Error deleting profile', error);
      return res.status(500).json({ error: 'Error deleting embedding profile' });
    }
  }

  async function testProfile(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    const parsed = testEmbeddingProfileSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return validationError(res, parsed.error.issues);
    }
    try {
      const outcome = await deps.testEmbeddingProfileConnection(scope, req.params.id);
      return outcome
        ? res.status(outcome.httpStatus).json(outcome.result)
        : res.status(404).json({ error: PROFILE_NOT_FOUND });
    } catch (error) {
      logger.error('[embedding-profiles] Error testing profile', error);
      return res.status(500).json({ error: 'Error testing embedding profile' });
    }
  }

  async function discoverModels(req: EmbeddingProfileRequest, res: Response): Promise<Response> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const scope = scopedPrincipal(req);
    if (!scope) {
      return res.status(403).json({ error: CONTEXT_REQUIRED });
    }
    const parsed = discoverEmbeddingModelsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return validationError(res, parsed.error.issues);
    }
    try {
      const outcome = await deps.discoverEmbeddingModels(scope, parsed.data);
      return outcome
        ? res.status(outcome.httpStatus).json(outcome.result)
        : res.status(404).json({ error: PROFILE_NOT_FOUND });
    } catch (error) {
      logger.error('[embedding-profiles] Error discovering models', error);
      return res.status(500).json({ error: 'Error discovering embedding models' });
    }
  }

  return {
    listProfiles,
    getProfile,
    createProfile,
    updateProfile,
    deleteProfile,
    testProfile,
    discoverModels,
  };
}
