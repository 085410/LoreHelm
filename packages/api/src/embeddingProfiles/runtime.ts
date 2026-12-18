import { z } from 'zod';
import jwt from 'jsonwebtoken';
import { isObjectIdOrHexString } from 'mongoose';
import { decryptV2, logger, SYSTEM_TENANT_ID, tenantStorage } from '@lorehelm/data-schemas';
import type {
  IEmbeddingProfileDocument,
  IKnowledgeBaseAccessGrantDocument,
  IKnowledgeBaseDocument,
  ITenantPlatformKnowledgeEntitlementDocument,
} from '@lorehelm/data-schemas';
import type { Request, Response } from 'express';
import type { Model } from 'mongoose';
import { evaluateOutboundTarget } from '~/network/outboundPolicy';
import { deriveRagOwnerId } from '~/files/ragContext';
import type { EmbeddingProfileOutboundPolicy } from './testService';
import {
  embedProviderInputs,
  EmbeddingProviderTestError,
  getEmbeddingProviderEndpoint,
  isHardEmbeddingProviderError,
} from './provider';

const claimString = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());
const claimsSchema = z
  .object({
    id: claimString,
    sub: claimString,
    tenant_id: claimString.refine((value) => value !== SYSTEM_TENANT_ID),
    purpose: z.literal('lorehelm-rag'),
    aud: z.literal('lorehelm-rag'),
    iat: z.number().int(),
    exp: z.number().int(),
    embedding_profile_id: claimString,
    embedding_fingerprint: claimString,
    knowledge_base_id: claimString.optional(),
    knowledge_base_operation: z.enum(['INDEX', 'QUERY']).optional(),
  })
  .refine(
    (claims) =>
      (claims.knowledge_base_id === undefined) === (claims.knowledge_base_operation === undefined),
  );

const requestSchema = z
  .object({
    inputs: z
      .array(z.string().refine((input) => input.trim().length > 0))
      .min(1)
      .max(64),
  })
  .strict();

type RuntimeDependencies = {
  getProfileModel: () => Model<IEmbeddingProfileDocument>;
  getKnowledgeBaseModel: () => Model<IKnowledgeBaseDocument>;
  getAccessGrantModel: () => Model<IKnowledgeBaseAccessGrantDocument>;
  getPlatformKnowledgeEntitlementModel: () => Model<ITenantPlatformKnowledgeEntitlementDocument>;
  hasKnowledgeBaseManagement: (principal: { tenantId: string; userId: string }) => Promise<boolean>;
  hasPlatformKnowledgeManagement: (principal: {
    tenantId: string;
    userId: string;
  }) => Promise<boolean>;
  resolveOutboundPolicy: (principal: {
    tenantId: string;
    ownerUserId: string;
  }) => Promise<EmbeddingProfileOutboundPolicy>;
  evaluateTarget?: typeof evaluateOutboundTarget;
  decryptCredential?: typeof decryptV2;
  embedProvider?: typeof embedProviderInputs;
};

function providerErrorHttpStatus(code: string): number {
  if (code === 'EMBEDDING_PROVIDER_TIMEOUT') return 504;
  if (code === 'EMBEDDING_RATE_LIMITED') return 429;
  if (
    code === 'EMBEDDING_AUTH_FAILED' ||
    code === 'EMBEDDING_QUOTA_EXHAUSTED' ||
    code === 'NETWORK_POLICY_BLOCKED'
  ) {
    return 403;
  }
  if (code === 'EMBEDDING_MODEL_UNAVAILABLE') return 404;
  if (code === 'EMBEDDING_CONFIGURATION_INVALID' || code === 'EMBEDDING_DIMENSION_MISMATCH') {
    return 422;
  }
  return 502;
}

/** Only signed RAG execution claims establish authority; browser request user/body are ignored. */
function verifyRagEmbeddingJwt(authorization?: string): z.infer<typeof claimsSchema> {
  if (!authorization?.startsWith('Bearer ') || !process.env.JWT_SECRET) {
    throw new Error('Invalid RAG authorization');
  }
  const claims = claimsSchema.parse(
    jwt.verify(authorization.slice(7), process.env.JWT_SECRET, {
      algorithms: ['HS256'],
      audience: 'lorehelm-rag',
    }),
  );
  return claims;
}

export function createRagEmbeddingHandler(
  deps: RuntimeDependencies,
): (req: Request, res: Response) => Promise<Response> {
  const evaluateTarget = deps.evaluateTarget ?? evaluateOutboundTarget;
  const decryptCredential = deps.decryptCredential ?? decryptV2;
  const embedProvider = deps.embedProvider ?? embedProviderInputs;

  return async function ragEmbeddings(req: Request, res: Response): Promise<Response> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    let claims: z.infer<typeof claimsSchema>;
    try {
      claims = verifyRagEmbeddingJwt(req.headers.authorization);
    } catch {
      return res.status(401).json({ code: 'INVALID_RAG_AUTHORIZATION' });
    }
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ code: 'INVALID_EMBEDDING_INPUTS' });
    }
    if (!isObjectIdOrHexString(claims.embedding_profile_id) || !isObjectIdOrHexString(claims.sub)) {
      return res.status(404).json({ code: 'EMBEDDING_PROFILE_NOT_AUTHORIZED' });
    }
    const principal = { tenantId: claims.tenant_id, ownerUserId: claims.sub };
    return tenantStorage.run(
      { tenantId: principal.tenantId, userId: principal.ownerUserId },
      async () => {
        try {
          const isKnowledgeBaseRequest = claims.knowledge_base_id !== undefined;
          let scopedKnowledgeBase: IKnowledgeBaseDocument | null = null;
          let knowledgeScope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED' | null = null;
          if (isKnowledgeBaseRequest) {
            if (!isObjectIdOrHexString(claims.knowledge_base_id!)) {
              return res.status(404).json({ code: 'KNOWLEDGE_BASE_NOT_AUTHORIZED' });
            }
            scopedKnowledgeBase = await deps
              .getKnowledgeBaseModel()
              .findOne({
                _id: claims.knowledge_base_id,
                tenantId: claims.tenant_id,
                scope: { $in: ['PERSONAL', 'TENANT_SHARED', 'PLATFORM_MANAGED'] },
              })
              .lean<IKnowledgeBaseDocument>();
            knowledgeScope = scopedKnowledgeBase?.scope ?? null;
            if (
              !scopedKnowledgeBase ||
              scopedKnowledgeBase.embeddingProfileId.toString() !== claims.embedding_profile_id ||
              scopedKnowledgeBase.embeddingFingerprint !== claims.embedding_fingerprint ||
              claims.id !==
                deriveRagOwnerId({
                  tenantId: claims.tenant_id,
                  principalType: 'USER',
                  principalId: scopedKnowledgeBase.ownerUserId.toString(),
                })
            ) {
              return res.status(404).json({ code: 'KNOWLEDGE_BASE_NOT_AUTHORIZED' });
            }
            if (knowledgeScope === 'PERSONAL') {
              if (
                claims.sub !== scopedKnowledgeBase.ownerUserId.toString() ||
                claims.knowledge_base_operation !== 'INDEX'
              ) {
                return res.status(403).json({ code: 'KNOWLEDGE_BASE_ACCESS_REQUIRED' });
              }
            } else if (
              knowledgeScope === 'TENANT_SHARED' &&
              claims.knowledge_base_operation === 'INDEX'
            ) {
              if (
                !(await deps.hasKnowledgeBaseManagement({
                  tenantId: claims.tenant_id,
                  userId: claims.sub,
                }))
              ) {
                return res.status(403).json({ code: 'KNOWLEDGE_BASE_INDEX_NOT_AUTHORIZED' });
              }
            } else if (knowledgeScope === 'TENANT_SHARED') {
              const grant = await deps.getAccessGrantModel().exists({
                tenantId: claims.tenant_id,
                knowledgeBaseId: scopedKnowledgeBase._id,
                userId: claims.sub,
              });
              if (!grant) {
                return res.status(403).json({ code: 'KNOWLEDGE_BASE_ACCESS_REQUIRED' });
              }
            } else if (knowledgeScope === 'PLATFORM_MANAGED') {
              const platformManager = await deps.hasPlatformKnowledgeManagement({
                tenantId: claims.tenant_id,
                userId: claims.sub,
              });
              const entitlement = scopedKnowledgeBase.platformCatalogId
                ? await deps.getPlatformKnowledgeEntitlementModel().exists({
                    tenantId: claims.tenant_id,
                    catalogId: scopedKnowledgeBase.platformCatalogId,
                    provisionedKnowledgeBaseId: scopedKnowledgeBase._id,
                    status: 'ACTIVE',
                  })
                : null;
              if (claims.knowledge_base_operation === 'INDEX') {
                if (!platformManager) {
                  return res.status(403).json({ code: 'PLATFORM_KNOWLEDGE_INDEX_NOT_AUTHORIZED' });
                }
              } else if (!entitlement && !platformManager) {
                return res.status(403).json({ code: 'PLATFORM_KNOWLEDGE_ENTITLEMENT_REQUIRED' });
              }
            }
          } else if (
            claims.id !==
            deriveRagOwnerId({
              tenantId: claims.tenant_id,
              principalType: 'USER',
              principalId: claims.sub,
            })
          ) {
            return res.status(401).json({ code: 'INVALID_RAG_AUTHORIZATION' });
          }
          const findProfile = async () =>
            await deps
              .getProfileModel()
              .findOne({
                _id: claims.embedding_profile_id,
                ...(knowledgeScope === 'PLATFORM_MANAGED'
                  ? { scope: 'PLATFORM_MANAGED' }
                  : {
                      tenantId: principal.tenantId,
                      ...(knowledgeScope === 'TENANT_SHARED'
                        ? {}
                        : { ownerUserId: principal.ownerUserId }),
                      scope: knowledgeScope === 'TENANT_SHARED' ? 'TENANT_SHARED' : 'PERSONAL',
                    }),
              })
              .select('+credentialEncrypted')
              .lean();
          const profile = await (knowledgeScope === 'PLATFORM_MANAGED'
            ? tenantStorage.run(
                { tenantId: SYSTEM_TENANT_ID, userId: principal.ownerUserId },
                findProfile,
              )
            : findProfile());
          if (!profile) {
            return res.status(404).json({ code: 'EMBEDDING_PROFILE_NOT_AUTHORIZED' });
          }
          if (profile.embeddingFingerprint !== claims.embedding_fingerprint) {
            return res.status(409).json({ code: 'STALE_PROFILE_CONFIGURATION' });
          }
          if (profile.status !== 'READY') {
            return res.status(409).json({ code: 'EMBEDDING_PROFILE_NOT_READY' });
          }
          const endpoint = getEmbeddingProviderEndpoint(profile.provider, profile.baseUrl);
          let allowedAddresses: string[];
          try {
            const policy = await deps.resolveOutboundPolicy({
              tenantId: profile.tenantId,
              ownerUserId: profile.ownerUserId.toString(),
            });
            allowedAddresses = policy.allowedAddresses ?? [];
            await evaluateTarget({
              url: endpoint,
              endpointName: 'Embedding runtime',
              allowedDomains: policy.allowedDomains,
              dynamicAllowedAddresses: allowedAddresses,
            });
          } catch {
            return res.status(403).json({ code: 'NETWORK_POLICY_BLOCKED' });
          }
          const credential = profile.credentialEncrypted
            ? await decryptCredential(profile.credentialEncrypted)
            : undefined;
          const updateRuntimeHealth = async (
            health: 'HEALTHY' | 'DEGRADED' | 'ERROR',
            code: string | null,
          ) => {
            const now = new Date();
            const update = () =>
              deps.getProfileModel().updateOne(
                {
                  _id: profile._id,
                  configVersion: profile.configVersion,
                  embeddingFingerprint: profile.embeddingFingerprint,
                },
                {
                  $set: {
                    runtimeHealth: health,
                    lastRuntimeErrorCode: code,
                    ...(health === 'HEALTHY'
                      ? { lastRuntimeSucceededAt: now, lastRuntimeFailedAt: null }
                      : { lastRuntimeFailedAt: now }),
                  },
                },
              );
            await (knowledgeScope === 'PLATFORM_MANAGED'
              ? tenantStorage.run(
                  { tenantId: SYSTEM_TENANT_ID, userId: principal.ownerUserId },
                  update,
                )
              : update());
          };
          let result;
          try {
            result = await embedProvider({
              provider: profile.provider,
              endpoint,
              model: profile.model,
              dimensions: profile.dimensions,
              credential,
              allowedAddresses,
              inputs: parsed.data.inputs,
            });
            if (profile.dimensions != null && result.dimensions !== profile.dimensions) {
              throw new EmbeddingProviderTestError('EMBEDDING_DIMENSION_MISMATCH');
            }
            await updateRuntimeHealth('HEALTHY', null).catch(() =>
              logger.warn('[embedding-profiles] Runtime health update deferred', {
                profileId: profile._id.toString(),
                operation: 'embedding_runtime_health_success',
              }),
            );
          } catch (error) {
            const providerError =
              error instanceof EmbeddingProviderTestError
                ? error
                : new EmbeddingProviderTestError('EMBEDDING_PROVIDER_TEMPORARY_FAILURE');
            const health = isHardEmbeddingProviderError(providerError.code) ? 'ERROR' : 'DEGRADED';
            await updateRuntimeHealth(health, providerError.code).catch(() =>
              logger.warn('[embedding-profiles] Runtime health update deferred', {
                profileId: profile._id.toString(),
                operation: 'embedding_runtime_health_failure',
                stableErrorCode: providerError.code,
              }),
            );
            logger.error('[embedding-profiles] Embedding provider request failed', {
              operation: claims.knowledge_base_operation ?? 'RAG_EMBED',
              knowledgeBaseId: claims.knowledge_base_id,
              profileId: profile._id.toString(),
              embeddingProvider: profile.provider,
              embeddingModel: profile.model,
              downstream: 'embedding_provider',
              stableErrorCode: providerError.code,
              ...(providerError.providerCode && { providerCode: providerError.providerCode }),
              ...(providerError.httpStatus && {
                downstreamHttpStatus: providerError.httpStatus,
              }),
            });
            throw providerError;
          }
          return res.status(200).json({
            profileId: claims.embedding_profile_id,
            embeddingFingerprint: profile.embeddingFingerprint,
            dimensions: result.dimensions,
            vectors: result.vectors,
          });
        } catch (error) {
          const code =
            error instanceof EmbeddingProviderTestError
              ? error.code
              : 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE';
          const status = providerErrorHttpStatus(code);
          if (
            error instanceof EmbeddingProviderTestError &&
            code === 'EMBEDDING_RATE_LIMITED' &&
            error.retryAfterSeconds !== undefined &&
            Number.isFinite(error.retryAfterSeconds) &&
            error.retryAfterSeconds >= 0
          ) {
            res.setHeader('Retry-After', String(Math.min(300, Math.ceil(error.retryAfterSeconds))));
          }
          return res.status(status).json({ code });
        }
      },
    );
  };
}
