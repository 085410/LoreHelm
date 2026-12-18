import type {
  CloudMarketPage,
  CloudListingDetail,
  CloudConnection,
  CloudInstall,
  CloudChange,
  CloudApproval,
} from './cloud';
import type { AxiosResponse } from 'axios';
import type {
  AgentWorkbench,
  AgentWorkbenchConfig,
  AgentWorkbenchDebugInput,
  AgentWorkbenchDebugResult,
  WorkflowPromptTarget,
} from './workbench';
import type { WorkflowToolDescriptor } from './workflowTools';
import type {
  WorkflowBinding,
  WorkflowDetail,
  WorkflowDomainDetail,
  WorkflowValue,
  WorkflowDomainSummary,
  WorkflowEventPage,
  WorkflowNode,
  WorkflowPublishInput,
  WorkflowRun,
  WorkflowSaveInput,
  WorkflowSummary,
  WorkflowValidation,
  WorkflowVersion,
} from './workflows';
import type {
  PluginSearch,
  PluginMarketPage,
  PluginCategory,
  PluginMarketDetail,
  PluginManifest,
  PluginInventory,
  PluginInstallationView,
  PluginInstallationSummary,
} from './plugins';
import type { TContextProjectionRequest, TContextUsageEvent } from './types/runs';
import type { TFileConfig } from './file-config';
import type * as t from './types';
import * as permissions from './accessPermissions';
import * as endpoints from './api-endpoints';
import * as mcp from './types/mcpServers';
import * as a from './types/assistants';
import * as m from './types/mutations';
import * as ag from './types/agents';
import * as q from './types/queries';
import * as sk from './types/skills';
import * as f from './types/files';
import * as config from './config';
import request from './request';
import type {
  OntologyGrant,
  RemoteKnowledgeCandidate,
  RemoteKnowledgeConnection,
  RemoteKnowledgeSource,
  RemoteWikiPage,
  RemoteWikiPageList,
  RemoteWikiPageQuery,
  RemoteWikiFolderList,
  RemoteWikiGraph,
  RemoteWikiGraphQuery,
  RemoteWikiStats,
  RemoteWikiIndex,
  RemoteWikiSearch,
  RemoteKnowledgeDocument,
} from './remoteKnowledge';
import * as s from './schemas';
import * as r from './roles';

function remoteKnowledgeParams(values: {
  [key: string]: string | number | undefined;
}): URLSearchParams {
  return new URLSearchParams(
    Object.entries(values).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, String(value)]],
    ),
  );
}

export const getRemoteKnowledgeSources = (
  purpose: 'browse' | 'enhance' = 'browse',
): Promise<RemoteKnowledgeSource[]> =>
  request.get(endpoints.remoteKnowledge('sources', remoteKnowledgeParams({ purpose })));
export const getRemoteKnowledgeConnection = (): Promise<RemoteKnowledgeConnection> =>
  request.get(endpoints.remoteKnowledge('connection'));
type LorePierOwnerInput = { email: string; password: string };
export const discoverRemoteKnowledge = (
  credentials: LorePierOwnerInput,
): Promise<{ knowledgeBases: RemoteKnowledgeCandidate[] }> =>
  request.post(endpoints.remoteKnowledge('connection/discover'), credentials);
export const attachRemoteKnowledge = (
  input: LorePierOwnerInput & { knowledgeBaseId: string; revision: number },
): Promise<RemoteKnowledgeConnection & { warning?: string }> =>
  request.post(endpoints.remoteKnowledge('connection/sources'), input);
export const setRemoteKnowledgeEnabled = (
  id: string,
  enabled: boolean,
  revision: number,
): Promise<RemoteKnowledgeConnection> =>
  request.patch(endpoints.remoteKnowledge(`connection/sources/${encodeURIComponent(id)}`), {
    enabled,
    revision,
  });
export const setOntologyPermissions = (
  id: string,
  grants: Omit<OntologyGrant, 'name'>[] | null,
  revision: number,
): Promise<RemoteKnowledgeConnection> =>
  request.put(endpoints.remoteKnowledge(`permissions/${encodeURIComponent(id)}`), {
    grants,
    revision,
  });
export const getRemoteKnowledgeSource = (source?: string): Promise<RemoteKnowledgeSource> =>
  request.get(endpoints.remoteKnowledge('', remoteKnowledgeParams({ source })));
export const getRemoteWikiStats = (source?: string): Promise<RemoteWikiStats> =>
  request.get(endpoints.remoteKnowledge('stats', remoteKnowledgeParams({ source })));
export const getRemoteWikiIndex = (
  types?: string,
  cursor?: string,
  source?: string,
): Promise<RemoteWikiIndex> =>
  request.get(
    endpoints.remoteKnowledge(
      'index',
      remoteKnowledgeParams({ types, cursor, limit: 100, source }),
    ),
  );
export const getRemoteWikiPages = (
  query: RemoteWikiPageQuery,
  source?: string,
): Promise<RemoteWikiPageList> =>
  request.get(endpoints.remoteKnowledge('pages', remoteKnowledgeParams({ ...query, source })));
export const getRemoteWikiFolders = (
  parent_id = '',
  page_types?: string,
  source?: string,
): Promise<RemoteWikiFolderList> =>
  request.get(
    endpoints.remoteKnowledge('folders', remoteKnowledgeParams({ parent_id, page_types, source })),
  );
export const getRemoteWikiPage = (slug: string, source?: string): Promise<RemoteWikiPage> =>
  request.get(endpoints.remoteKnowledge('page', remoteKnowledgeParams({ slug, source })));
export const getRemoteWikiGraph = (
  query: RemoteWikiGraphQuery = {},
  source?: string,
): Promise<RemoteWikiGraph> =>
  request.get(endpoints.remoteKnowledge('graph', remoteKnowledgeParams({ ...query, source })));
export const searchRemoteWiki = (q: string, source?: string): Promise<RemoteWikiSearch> =>
  request.get(endpoints.remoteKnowledge('search', remoteKnowledgeParams({ q, source })));
export const getRemoteKnowledgeDocument = (
  id: string,
  source?: string,
): Promise<RemoteKnowledgeDocument> =>
  request.get(
    endpoints.remoteKnowledge(
      `documents/${encodeURIComponent(id)}`,
      remoteKnowledgeParams({ source }),
    ),
  );
export const getRemoteKnowledgeDocumentFile = (id: string, source?: string): Promise<Blob> =>
  request.get(
    endpoints.remoteKnowledge(
      `documents/${encodeURIComponent(id)}/file`,
      remoteKnowledgeParams({ source }),
    ),
    { responseType: 'blob' },
  );
export const getRemoteKnowledgeAsset = (
  path: string,
  slug?: string,
  source?: string,
): Promise<Blob> =>
  request.get(endpoints.remoteKnowledge('asset', remoteKnowledgeParams({ path, slug, source })), {
    responseType: 'blob',
  });

export function getMCPSemantics(
  scope: 'PLATFORM' | 'TENANT',
  id: string,
): Promise<t.TMCPSemanticDetail> {
  return request.get(endpoints.mcpSemantics(scope, id));
}
export function updateMCPSemantics(
  scope: 'PLATFORM' | 'TENANT',
  id: string,
  patch: t.TMCPSemanticEdit,
): Promise<t.TMCPSemanticDetail> {
  return request.patch(endpoints.mcpSemantics(scope, id), patch);
}

export function revokeUserKey(name: string): Promise<unknown> {
  return request.delete(endpoints.revokeUserKey(name));
}

export function revokeAllUserKeys(): Promise<unknown> {
  return request.delete(endpoints.revokeAllUserKeys());
}

export function deleteUser(payload?: t.TDeleteUserRequest): Promise<unknown> {
  return request.deleteWithOptions(endpoints.deleteUser(), { data: payload });
}

export function getFavorites(): Promise<q.TUserFavorite[]> {
  return request.get(`${endpoints.apiBaseUrl()}/api/user/settings/favorites`);
}

export function updateFavorites(favorites: q.TUserFavorite[]): Promise<q.TUserFavorite[]> {
  return request.post(`${endpoints.apiBaseUrl()}/api/user/settings/favorites`, { favorites });
}

/**
 * Skill favorites (star-a-skill). The backend route is phase 2 — see the
 * original UI PR for the client surface. Until then, these resolve with
 * an empty list so the UI hooks compile and the Star button is a no-op.
 */
export function getSkillFavorites(): Promise<string[]> {
  return Promise.resolve([] as string[]);
}

export function updateSkillFavorites(skillFavorites: string[]): Promise<string[]> {
  return Promise.resolve(skillFavorites);
}

/** Per-user skill active/inactive overrides. */
export function getSkillStates(): Promise<sk.TSkillStatesResponse> {
  return request.get(endpoints.skillStates());
}

export function updateSkillStates(
  skillStates: sk.TSkillStatesResponse,
): Promise<sk.TSkillStatesResponse> {
  return request.post(endpoints.skillStates(), { skillStates });
}

export function getSharedMessages(shareId: string): Promise<t.TSharedMessagesResponse> {
  return request.get(endpoints.shareMessages(shareId));
}

export function getSharedStartupConfig(shareId: string): Promise<config.TSharedLinkStartupConfig> {
  return request.get(endpoints.sharedStartupConfig(shareId));
}

export const listSharedLinks = async (
  params: q.SharedLinksListParams,
): Promise<q.SharedLinksResponse> => {
  const { pageSize, sortBy, sortDirection, search, cursor } = params;

  return request.get(endpoints.getSharedLinks(pageSize, sortBy, sortDirection, search, cursor));
};

export function getSharedLink(conversationId: string): Promise<t.TSharedLinkGetResponse> {
  return request.get(endpoints.getSharedLink(conversationId));
}

export function createSharedLink(
  conversationId: string,
  targetMessageId?: string,
  snapshotFiles?: boolean,
): Promise<t.TSharedLinkResponse> {
  return request.post(endpoints.createSharedLink(conversationId), {
    targetMessageId,
    snapshotFiles,
  });
}

export function updateSharedLink(
  shareId: string,
  targetMessageId?: string,
  snapshotFiles?: boolean,
): Promise<t.TSharedLinkResponse> {
  return request.patch(endpoints.updateSharedLink(shareId), { targetMessageId, snapshotFiles });
}

export function deleteSharedLink(shareId: string): Promise<m.TDeleteSharedLinkResponse> {
  return request.delete(endpoints.shareMessages(shareId));
}

export function updateUserKey(payload: t.TUpdateUserKeyRequest) {
  const { value } = payload;
  if (!value) {
    throw new Error('value is required');
  }

  return request.put(endpoints.keys(), payload);
}

export function getAgentApiKeys(): Promise<t.TAgentApiKeyListResponse> {
  return request.get(endpoints.apiKeys());
}

export function createAgentApiKey(
  payload: t.TAgentApiKeyCreateRequest,
): Promise<t.TAgentApiKeyCreateResponse> {
  return request.post(endpoints.apiKeys(), payload);
}

export function deleteAgentApiKey(id: string): Promise<void> {
  return request.delete(endpoints.apiKeyById(id));
}

export function getPresets(): Promise<s.TPreset[]> {
  return request.get(endpoints.presets());
}

export function createPreset(payload: s.TPreset): Promise<s.TPreset> {
  return request.post(endpoints.presets(), payload);
}

export function updatePreset(payload: s.TPreset): Promise<s.TPreset> {
  return request.post(endpoints.presets(), payload);
}

export function deletePreset(arg: s.TPreset | undefined): Promise<m.PresetDeleteResponse> {
  return request.post(endpoints.deletePreset(), arg);
}

export function getSearchEnabled(): Promise<boolean> {
  return request.get(endpoints.searchEnabled());
}

export function getUser(): Promise<t.TUser> {
  return request.get(endpoints.user());
}

export function listEmbeddingProfiles(): Promise<t.TEmbeddingProfile[]> {
  return request.get(endpoints.embeddingProfiles());
}

export function discoverEmbeddingModels(
  payload: t.TDiscoverEmbeddingModelsRequest,
): Promise<t.TDiscoverEmbeddingModelsResponse> {
  return request.post(endpoints.embeddingProfileDiscoverModels(), payload);
}

export function getEmbeddingProfile(profileId: string): Promise<t.TEmbeddingProfile> {
  return request.get(endpoints.embeddingProfile(profileId));
}

export function createEmbeddingProfile(
  payload: t.TCreateEmbeddingProfileRequest,
): Promise<t.TEmbeddingProfile> {
  return request.post(endpoints.embeddingProfiles(), payload);
}

export function updateEmbeddingProfile(
  profileId: string,
  payload: t.TUpdateEmbeddingProfileRequest,
): Promise<t.TEmbeddingProfile> {
  return request.patch(endpoints.embeddingProfile(profileId), payload);
}

export function deleteEmbeddingProfile(profileId: string): Promise<void> {
  return request.delete(endpoints.embeddingProfile(profileId));
}

export function testEmbeddingProfile(profileId: string): Promise<t.TEmbeddingProfileTestResult> {
  return request.post(endpoints.embeddingProfileTest(profileId), {});
}

export function listSharedEmbeddingProfiles(): Promise<t.TEmbeddingProfile[]> {
  return request.get(endpoints.sharedEmbeddingProfiles());
}

export function discoverSharedEmbeddingModels(
  payload: t.TDiscoverEmbeddingModelsRequest,
): Promise<t.TDiscoverEmbeddingModelsResponse> {
  return request.post(endpoints.sharedEmbeddingProfileDiscoverModels(), payload);
}

export function createSharedEmbeddingProfile(
  payload: t.TCreateEmbeddingProfileRequest,
): Promise<t.TEmbeddingProfile> {
  return request.post(endpoints.sharedEmbeddingProfiles(), payload);
}

export function updateSharedEmbeddingProfile(
  profileId: string,
  payload: t.TUpdateEmbeddingProfileRequest,
): Promise<t.TEmbeddingProfile> {
  return request.patch(endpoints.sharedEmbeddingProfile(profileId), payload);
}

export function deleteSharedEmbeddingProfile(profileId: string): Promise<void> {
  return request.delete(endpoints.sharedEmbeddingProfile(profileId));
}

export function testSharedEmbeddingProfile(
  profileId: string,
): Promise<t.TEmbeddingProfileTestResult> {
  return request.post(endpoints.sharedEmbeddingProfileTest(profileId), {});
}

export function listPlatformEmbeddingProfiles(): Promise<t.TEmbeddingProfile[]> {
  return request.get(endpoints.platformEmbeddingProfiles());
}

export function discoverPlatformEmbeddingModels(
  payload: t.TDiscoverEmbeddingModelsRequest,
): Promise<t.TDiscoverEmbeddingModelsResponse> {
  return request.post(endpoints.platformEmbeddingProfileDiscoverModels(), payload);
}

export function createPlatformEmbeddingProfile(
  payload: t.TCreateEmbeddingProfileRequest,
): Promise<t.TEmbeddingProfile> {
  return request.post(endpoints.platformEmbeddingProfiles(), payload);
}

export function updatePlatformEmbeddingProfile(
  profileId: string,
  payload: t.TUpdateEmbeddingProfileRequest,
): Promise<t.TEmbeddingProfile> {
  return request.patch(endpoints.platformEmbeddingProfile(profileId), payload);
}

export function deletePlatformEmbeddingProfile(profileId: string): Promise<void> {
  return request.delete(endpoints.platformEmbeddingProfile(profileId));
}

export function testPlatformEmbeddingProfile(
  profileId: string,
): Promise<t.TEmbeddingProfileTestResult> {
  return request.post(endpoints.platformEmbeddingProfileTest(profileId), {});
}

export function listKnowledgeBases(): Promise<t.TKnowledgeBase[]> {
  return request.get(endpoints.knowledgeBases());
}

export function getKnowledgeBase(knowledgeBaseId: string): Promise<t.TKnowledgeBase> {
  return request.get(endpoints.knowledgeBase(knowledgeBaseId));
}

export function createKnowledgeBase(
  payload: t.TCreateKnowledgeBaseRequest,
): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.knowledgeBases(), payload);
}

export function updateKnowledgeBase(
  knowledgeBaseId: string,
  payload: t.TUpdateKnowledgeBaseRequest,
): Promise<t.TKnowledgeBase> {
  return request.patch(endpoints.knowledgeBase(knowledgeBaseId), payload);
}

export function updateKnowledgeProcessingSettings(
  scope: t.TKnowledgeBase['scope'],
  id: string,
  processingSettings: t.TKnowledgeProcessingSettings,
): Promise<t.TKnowledgeBase> {
  return request.patch(endpoints.knowledgeProcessingBase(scope, id), { processingSettings });
}

export function updateKnowledgeBaseConfiguration(
  scope: t.TKnowledgeBase['scope'],
  id: string,
  payload: t.TUpdateKnowledgeBaseRequest,
): Promise<t.TKnowledgeBase> {
  return request.patch(endpoints.knowledgeProcessingBase(scope, id), payload);
}

export function changeKnowledgeBaseEmbeddingProfile(
  scope: t.TKnowledgeBase['scope'],
  id: string,
  payload: t.TChangeKnowledgeBaseEmbeddingProfileRequest,
): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.knowledgeBaseEmbeddingProfile(scope, id), payload);
}

export function deleteKnowledgeBase(knowledgeBaseId: string): Promise<void> {
  return request.delete(endpoints.knowledgeBase(knowledgeBaseId));
}

export function listKnowledgeBaseDocuments(
  knowledgeBaseId: string,
): Promise<t.TKnowledgeBaseDocument[]> {
  return request.get(endpoints.knowledgeBaseDocuments(knowledgeBaseId));
}

export function previewKnowledgeBaseDocument(
  scope: t.TKnowledgeBase['scope'],
  knowledgeBaseId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return request.get(endpoints.knowledgeBaseDocumentPreview(scope, knowledgeBaseId, documentId), {
    responseType: 'blob',
    signal,
  });
}

export function uploadKnowledgeBaseDocument(
  knowledgeBaseId: string,
  formData: FormData,
): Promise<t.TKnowledgeBaseDocument> {
  return request.postMultiPart(endpoints.knowledgeBaseDocuments(knowledgeBaseId), formData);
}

export function deleteKnowledgeBaseDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<void> {
  return request.delete(endpoints.knowledgeBaseDocument(knowledgeBaseId, documentId));
}

export function reindexKnowledgeBaseDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<t.TKnowledgeBaseDocument> {
  return request.post(endpoints.knowledgeBaseDocumentReindex(knowledgeBaseId, documentId), {});
}

export function cancelKnowledgeBaseDocumentIndex(
  scope: t.TKnowledgeBase['scope'],
  knowledgeBaseId: string,
  documentId: string,
  runId: string,
): Promise<t.TKnowledgeBaseDocument> {
  return request.post(
    endpoints.knowledgeBaseDocumentCancel(scope, knowledgeBaseId, documentId, runId),
    {},
  );
}

export function reindexKnowledgeBase(knowledgeBaseId: string): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.knowledgeBaseReindex(knowledgeBaseId), {});
}

export function searchKnowledgeBase(
  knowledgeBaseId: string,
  payload: t.TKnowledgeBaseSearchRequest,
): Promise<t.TKnowledgeBaseSearchResponse> {
  return request.post(endpoints.knowledgeBaseSearch(knowledgeBaseId), payload);
}

export function getKnowledgeBaseManagement(): Promise<t.TKnowledgeBaseManagement> {
  return request.get(endpoints.knowledgeBaseManagement());
}

export function listSharedKnowledgeBases(): Promise<t.TKnowledgeBase[]> {
  return request.get(endpoints.sharedKnowledgeBases());
}

export function getSharedKnowledgeBase(knowledgeBaseId: string): Promise<t.TKnowledgeBase> {
  return request.get(endpoints.sharedKnowledgeBase(knowledgeBaseId));
}

export function createSharedKnowledgeBase(
  payload: t.TCreateKnowledgeBaseRequest,
): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.sharedKnowledgeBases(), payload);
}

export function updateSharedKnowledgeBase(
  knowledgeBaseId: string,
  payload: t.TUpdateKnowledgeBaseRequest,
): Promise<t.TKnowledgeBase> {
  return request.patch(endpoints.sharedKnowledgeBase(knowledgeBaseId), payload);
}

export function deleteSharedKnowledgeBase(knowledgeBaseId: string): Promise<void> {
  return request.delete(endpoints.sharedKnowledgeBase(knowledgeBaseId));
}

export function listSharedKnowledgeBaseDocuments(
  knowledgeBaseId: string,
): Promise<t.TKnowledgeBaseDocument[]> {
  return request.get(endpoints.sharedKnowledgeBaseDocuments(knowledgeBaseId));
}

export function uploadSharedKnowledgeBaseDocument(
  knowledgeBaseId: string,
  formData: FormData,
): Promise<t.TKnowledgeBaseDocument> {
  return request.postMultiPart(endpoints.sharedKnowledgeBaseDocuments(knowledgeBaseId), formData);
}

export function deleteSharedKnowledgeBaseDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<void> {
  return request.delete(endpoints.sharedKnowledgeBaseDocument(knowledgeBaseId, documentId));
}

export function reindexSharedKnowledgeBaseDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<t.TKnowledgeBaseDocument> {
  return request.post(
    endpoints.sharedKnowledgeBaseDocumentReindex(knowledgeBaseId, documentId),
    {},
  );
}

export function reindexSharedKnowledgeBase(knowledgeBaseId: string): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.sharedKnowledgeBaseReindex(knowledgeBaseId), {});
}

export function searchSharedKnowledgeBase(
  knowledgeBaseId: string,
  payload: t.TKnowledgeBaseSearchRequest,
): Promise<t.TKnowledgeBaseSearchResponse> {
  return request.post(endpoints.sharedKnowledgeBaseSearch(knowledgeBaseId), payload);
}

export function listKnowledgeBaseAccessGrants(
  knowledgeBaseId: string,
): Promise<t.TKnowledgeBaseAccessGrant[]> {
  return request.get(endpoints.sharedKnowledgeBaseAccess(knowledgeBaseId));
}

export function grantKnowledgeBaseAccess(
  knowledgeBaseId: string,
  userIds: string[],
): Promise<void> {
  return request.post(endpoints.sharedKnowledgeBaseAccess(knowledgeBaseId), { userIds });
}

export function revokeKnowledgeBaseAccess(knowledgeBaseId: string, userId: string): Promise<void> {
  return request.delete(endpoints.sharedKnowledgeBaseAccess(knowledgeBaseId, userId));
}

export function listPlatformKnowledgeBases(): Promise<t.TKnowledgeBase[]> {
  return request.get(endpoints.platformKnowledgeBases());
}

export function getPlatformKnowledgeBase(knowledgeBaseId: string): Promise<t.TKnowledgeBase> {
  return request.get(endpoints.platformKnowledgeBase(knowledgeBaseId));
}

export function createPlatformKnowledgeBase(
  payload: t.TCreateKnowledgeBaseRequest,
): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.platformKnowledgeBases(), payload);
}

export function deletePlatformKnowledgeBase(knowledgeBaseId: string): Promise<void> {
  return request.delete(endpoints.platformKnowledgeBase(knowledgeBaseId));
}

export function listPlatformKnowledgeBaseDocuments(
  knowledgeBaseId: string,
): Promise<t.TKnowledgeBaseDocument[]> {
  return request.get(endpoints.platformKnowledgeBaseDocuments(knowledgeBaseId));
}

export function uploadPlatformKnowledgeBaseDocument(
  knowledgeBaseId: string,
  formData: FormData,
): Promise<t.TKnowledgeBaseDocument> {
  return request.postMultiPart(endpoints.platformKnowledgeBaseDocuments(knowledgeBaseId), formData);
}

export function deletePlatformKnowledgeBaseDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<void> {
  return request.delete(endpoints.platformKnowledgeBaseDocument(knowledgeBaseId, documentId));
}

export function reindexPlatformKnowledgeBaseDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<t.TKnowledgeBaseDocument> {
  return request.post(
    endpoints.platformKnowledgeBaseDocumentReindex(knowledgeBaseId, documentId),
    {},
  );
}

export function reindexPlatformKnowledgeBase(knowledgeBaseId: string): Promise<t.TKnowledgeBase> {
  return request.post(endpoints.platformKnowledgeBaseReindex(knowledgeBaseId), {});
}

export function searchPlatformKnowledgeBase(
  knowledgeBaseId: string,
  payload: t.TKnowledgeBaseSearchRequest,
): Promise<t.TKnowledgeBaseSearchResponse> {
  return request.post(endpoints.platformKnowledgeBaseSearch(knowledgeBaseId), payload);
}

export function listKnowledgeCatalogs(): Promise<t.TKnowledgeCatalog[]> {
  return request.get(endpoints.adminKnowledgeCatalogs());
}

export function retryPlatformKnowledgeMaterialization(
  catalogId: string,
): Promise<{ status: 'SYNCING'; catalogId: string }> {
  return request.post(endpoints.retryAdminKnowledgeCatalog(catalogId), {});
}

export function syncPlatformKnowledgeMaterialization(
  catalogId: string,
  tenantId: string,
): Promise<{
  status: 'SYNCING' | 'ALREADY_SYNCED';
  catalogId: string;
  tenantId: string;
}> {
  return request.post(endpoints.syncAdminKnowledgeCatalogTenant(catalogId, tenantId), {});
}

export function listAgentKnowledgeBases(agentId: string): Promise<t.TAgentKnowledgeBaseSummary[]> {
  return request.get(endpoints.agentKnowledgeBases(agentId));
}

export function updateAgentKnowledgeBases(
  agentId: string,
  knowledgeBaseIds: string[],
  expectedConfigVersion?: number,
): Promise<t.TAgentKnowledgeBaseSummary[]> {
  return request.put(endpoints.agentKnowledgeBases(agentId), {
    knowledgeBaseIds,
    expectedConfigVersion,
  });
}

export function getCurrentTenant(): Promise<t.TCurrentTenantResponse> {
  return request.get(endpoints.currentTenant());
}

export function getBusinessSkillManagement(): Promise<{ platform: boolean; tenant: boolean }> {
  return request.get(endpoints.businessSkillManagement());
}

export function listBusinessSkills(
  bindableOnly = false,
  scope?: 'PLATFORM' | 'TENANT',
  role?: 'DATA_ACCESS' | 'ANALYSIS',
): Promise<{ skills: t.TBusinessSkill[] }> {
  const params = new URLSearchParams({ bindable: String(bindableOnly) });
  if (scope) params.set('scope', scope);
  if (role) params.set('role', role);
  return request.get(`${endpoints.businessSkills()}?${params.toString()}`);
}

export function listBusinessSkillBindingSummaries(
  ids: string[],
  scope?: 'PLATFORM' | 'TENANT',
): Promise<{ skills: t.TBusinessSkillBindingSummary[] }> {
  const params = new URLSearchParams();
  if (scope) params.set('scope', scope);
  params.set('ids', ids.join(','));
  return request.get(`${endpoints.businessSkillBindings()}?${params.toString()}`);
}

function skillScopeUrl(url: string, scope?: 'PLATFORM' | 'TENANT'): string {
  return scope ? `${url}?scope=${scope}` : url;
}

export function getBusinessSkill(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.get(skillScopeUrl(endpoints.businessSkill(id), scope));
}

export function listBusinessSkillCapabilities(
  scope?: 'PLATFORM' | 'TENANT',
  includeDisabled = false,
  forPlan = false,
): Promise<{
  capabilities: t.TCapabilityCatalogItem[];
}> {
  const params = new URLSearchParams();
  if (scope) params.set('scope', scope);
  if (includeDisabled) params.set('includeDisabled', 'true');
  if (forPlan) params.set('forPlan', 'true');
  return request.get(`${endpoints.businessSkillCapabilities()}?${params.toString()}`);
}

export function createBusinessSkillCapability(
  payload: t.TCapabilityInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TCapabilityCatalogItem> {
  return request.post(skillScopeUrl(endpoints.businessSkillCapabilities(), scope), payload);
}

export function updateBusinessSkillCapability(
  id: string,
  payload: t.TCapabilityInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TCapabilityCatalogItem> {
  return request.patch(skillScopeUrl(endpoints.businessSkillCapability(id), scope), payload);
}

export function setBusinessSkillCapabilityStatus(
  id: string,
  payload: { status: 'ACTIVE' | 'DISABLED'; version: number },
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TCapabilityCatalogItem> {
  return request.post(skillScopeUrl(endpoints.businessSkillCapabilityStatus(id), scope), payload);
}

export function deleteBusinessSkillCapability(
  id: string,
  version: number,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<{ id: string; deleted: true }> {
  const params = new URLSearchParams({ version: String(version) });
  if (scope) params.set('scope', scope);
  return request.delete(`${endpoints.businessSkillCapability(id)}?${params.toString()}`);
}

export function getBusinessSkillCapabilityUsage(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<{ mappingCount: number; skillCount: number; skillNames: string[] }> {
  return request.get(skillScopeUrl(endpoints.businessSkillCapabilityUsage(id), scope));
}

export function listBusinessSkillCapabilityMappings(
  key: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<{ mappings: t.TCapabilityToolMapping[] }> {
  return request.get(skillScopeUrl(endpoints.businessSkillCapabilityMappings(key), scope));
}

export function addBusinessSkillCapabilityMapping(
  key: string,
  payload: t.TCapabilityMappingInput | { mappings: t.TCapabilityMappingInput[] },
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TCapabilityToolMapping | { mappings: t.TCapabilityToolMapping[] }> {
  return request.post(
    skillScopeUrl(endpoints.businessSkillCapabilityMappings(key), scope),
    payload,
  );
}

export function updateBusinessSkillCapabilityMapping(
  id: string,
  payload: t.TCapabilityMappingInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TCapabilityToolMapping> {
  return request.patch(skillScopeUrl(endpoints.businessSkillCapabilityMapping(id), scope), payload);
}

export function deleteBusinessSkillCapabilityMapping(
  id: string,
  version: number,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<{ id: string; deleted: true }> {
  const params = new URLSearchParams({ version: String(version) });
  if (scope) params.set('scope', scope);
  return request.delete(`${endpoints.businessSkillCapabilityMapping(id)}?${params.toString()}`);
}

export function listBusinessSkillCapabilityTools(scope?: 'PLATFORM' | 'TENANT'): Promise<{
  services: t.TCapabilityToolServiceOption[];
  tools: t.TCapabilityToolOption[];
}> {
  return request.get(skillScopeUrl(endpoints.businessSkillCapabilityTools(), scope));
}

export function syncBusinessSkillCapabilityTools(
  providerId: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<{ staleCount: number; toolCount: number }> {
  return request.post(skillScopeUrl(endpoints.businessSkillCapabilityToolsSync(), scope), {
    providerId,
  });
}

export function listBusinessSkillContextDimensions(
  scope?: 'PLATFORM' | 'TENANT',
  forPlan = false,
): Promise<{
  dimensions: t.TContextDimensionCatalog[];
}> {
  const params = new URLSearchParams();
  if (scope) params.set('scope', scope);
  if (forPlan) params.set('forPlan', 'true');
  return request.get(`${endpoints.businessSkillContextDimensions()}?${params.toString()}`);
}

export function createBusinessSkillContextDimension(
  payload: t.TContextDimensionInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TContextDimensionCatalog> {
  return request.post(skillScopeUrl(endpoints.businessSkillContextDimensions(), scope), payload);
}

export function updateBusinessSkillContextDimension(
  id: string,
  payload: t.TContextDimensionInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TContextDimensionCatalog> {
  return request.patch(skillScopeUrl(endpoints.businessSkillContextDimension(id), scope), payload);
}

export function disableBusinessSkillContextDimension(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TContextDimensionCatalog> {
  return request.post(skillScopeUrl(endpoints.disableBusinessSkillContextDimension(id), scope));
}

export function createBusinessSkill(
  payload: t.TBusinessSkillInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.post(skillScopeUrl(endpoints.businessSkills(), scope), payload);
}

export function updateBusinessSkill(
  id: string,
  payload: t.TBusinessSkillInput,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.patch(skillScopeUrl(endpoints.businessSkill(id), scope), payload);
}

export function publishBusinessSkill(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.post(skillScopeUrl(endpoints.publishBusinessSkill(id), scope));
}

export function disableBusinessSkill(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.post(skillScopeUrl(endpoints.disableBusinessSkill(id), scope));
}

export function enableBusinessSkill(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.post(skillScopeUrl(endpoints.enableBusinessSkill(id), scope));
}

export function deleteBusinessSkill(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDeleteResult> {
  return request.delete(skillScopeUrl(endpoints.businessSkill(id), scope));
}

export function discardBusinessSkillDraft(
  id: string,
  scope?: 'PLATFORM' | 'TENANT',
): Promise<t.TBusinessSkillDetail> {
  return request.delete(skillScopeUrl(endpoints.discardBusinessSkillDraft(id), scope));
}

export function listTenants(): Promise<t.TListTenantsResponse> {
  return request.get(endpoints.adminTenants());
}

export function createTenant(payload: t.TCreateTenantRequest): Promise<t.TCreateTenantResponse> {
  return request.post(endpoints.adminTenants(), payload);
}

export function getInitialTenantAdmin(tenantId: string): Promise<t.TInitialTenantAdminCredentials> {
  return request.post(endpoints.adminTenantInitialAdmin(tenantId), {});
}

export function deleteTenant(tenantId: string): Promise<{ status: 'RUNNING' }> {
  return request.delete(endpoints.adminTenant(tenantId));
}

export function updateTenantStatus(
  payload: t.TUpdateTenantStatusRequest,
): Promise<t.TUpdateTenantStatusResponse> {
  return request.patch(endpoints.adminTenantStatus(payload.tenantId), { status: payload.status });
}

export function updateTenantProfile({
  tenantId,
  name,
  avatar,
}: t.TUpdateTenantProfileRequest): Promise<t.TUpdateTenantProfileResponse> {
  return request.patch(endpoints.adminTenantProfile(tenantId), { name, avatar });
}

export function listLorePierTenantMembers(
  tenantId: string,
  query: string,
): Promise<t.TLorePierMembersResponse> {
  return request.get(endpoints.adminTenantLorePierMembers(tenantId, query));
}

export function openTenantLorePier(
  tenantId: string,
  payload: t.TOpenLorePierRequest,
): Promise<t.TOpenLorePierResponse> {
  return request.post(endpoints.adminTenantLorePier(tenantId), payload);
}

export function listMCPProductCatalogs(): Promise<t.TMCPProductCatalogsResponse> {
  return request.get(endpoints.adminMCPProductCatalogs());
}

export function createMCPProductCatalog(
  payload: t.TMCPServiceCatalogInput,
): Promise<t.TMCPProductCatalogResponse> {
  return request.post(endpoints.adminMCPProductCatalogs(), payload);
}

export function updateMCPProductCatalog(
  catalogId: string,
  payload: t.TMCPServiceCatalogUpdate,
): Promise<t.TMCPProductCatalogResponse> {
  return request.patch(endpoints.adminMCPProductCatalog(catalogId), payload);
}

export function revealMCPProductCatalogSecret(
  catalogId: string,
): Promise<t.TMCPSecretRevealResponse> {
  return request.post(endpoints.adminMCPProductCatalogSecret(catalogId));
}

export function testMCPProductCatalogConnection(
  catalogId: string,
): Promise<t.TMCPConnectionTestResult> {
  return request.post(endpoints.adminMCPProductCatalogConnectionTest(catalogId));
}

export function revealTenantMCPServerSecret(serverId: string): Promise<t.TMCPSecretRevealResponse> {
  return request.post(endpoints.adminTenantMCPServerSecret(serverId));
}

export function deleteMCPProductCatalog(catalogId: string): Promise<{ message: string }> {
  return request.delete(endpoints.adminMCPProductCatalog(catalogId));
}

export function getMCPProductDistribution(
  catalogId: string,
): Promise<t.TMCPProductDistributionResponse> {
  return request.get(endpoints.adminMCPProductDistribution(catalogId));
}

export function updateMCPProductEntitlement(
  payload: t.TUpdateMCPProductEntitlementRequest,
): Promise<unknown> {
  return request.put(endpoints.adminMCPProductEntitlement(payload.catalogId, payload.tenantId), {
    status: payload.status,
  });
}

export function revokeMCPProductEntitlement(
  payload: t.TRevokeMCPProductEntitlementRequest,
): Promise<t.TRevokeMCPProductEntitlementResponse> {
  return request.delete(endpoints.adminMCPProductEntitlement(payload.catalogId, payload.tenantId));
}

export function listAgentProductCatalogs(): Promise<t.TAgentProductCatalogsResponse> {
  return request.get(endpoints.adminAgentProductCatalogs());
}

export function getAgentProductMCPInventory(): Promise<t.TAgentProductMCPInventoryResponse> {
  return request.get(endpoints.adminAgentProductMCPInventory());
}

export function getAgentProductCatalog(catalogId: string): Promise<t.TAgentProductCatalogResponse> {
  return request.get(endpoints.adminAgentProductCatalog(catalogId));
}

export function startOfficialAgent(catalogId: string): Promise<{ id: string }> {
  return request.post(endpoints.adminAgentProductStart(catalogId), {});
}

export function createAgentProductCatalog(
  payload: t.TAgentServiceCatalogInput,
): Promise<t.TAgentProductCatalogResponse> {
  return request.post(endpoints.adminAgentProductCatalogs(), payload);
}

export function updateAgentProductCatalog(
  catalogId: string,
  payload: t.TAgentServiceCatalogUpdate,
): Promise<t.TAgentProductCatalogResponse> {
  return request.patch(endpoints.adminAgentProductCatalog(catalogId), payload);
}

export function deleteAgentProductCatalog(catalogId: string): Promise<{ message: string }> {
  return request.delete(endpoints.adminAgentProductCatalog(catalogId));
}

export function getAgentProductDistribution(
  catalogId: string,
): Promise<t.TAgentProductDistributionResponse> {
  return request.get(endpoints.adminAgentProductDistribution(catalogId));
}

export function updateAgentProductEntitlement(
  payload: t.TUpdateAgentProductEntitlementRequest,
): Promise<unknown> {
  return request.put(endpoints.adminAgentProductEntitlement(payload.catalogId, payload.tenantId), {
    status: payload.status,
  });
}

export function revokeAgentProductEntitlement(
  catalogId: string,
  tenantId: string,
): Promise<{ message: string; entitlementId: string; deletedAgentId?: string }> {
  return request.delete(endpoints.adminAgentProductEntitlement(catalogId, tenantId));
}

export async function republishAgentProduct(
  catalogId: string,
  tenantId: string,
): Promise<t.TAgentProductRepublishResponse> {
  const response = (await request.post(
    endpoints.adminAgentProductRepublish(catalogId, tenantId),
  )) as t.TAgentProductRepublishResponse;
  if (
    response?.status !== 'REPUBLISHED' ||
    response.catalogId !== catalogId ||
    response.tenantId !== tenantId ||
    !response.entitlementId ||
    !response.provisionedAgentId ||
    !response.agentId ||
    !response.updatedAt
  ) {
    throw new Error('REPUBLISH_RESPONSE_INVALID');
  }
  return response;
}

export function listAgentInventory(): Promise<t.TAgentInventoryResponse> {
  return request.get(endpoints.adminAgentInventory());
}

export function getAgentManagement(): Promise<t.TAgentManagementHints> {
  return request.get(endpoints.agentManagement());
}

export function listMCPNetworkPolicies(): Promise<t.TMCPNetworkPoliciesResponse> {
  return request.get(endpoints.adminMCPNetworkPolicies());
}

export function checkMCPNetworkAccess(
  url: string,
  scope: t.TMCPNetworkAccessScope = 'TENANT',
): Promise<t.TMCPNetworkAccessCheckResponse> {
  const endpoint =
    scope === 'PLATFORM'
      ? endpoints.adminMCPProductCatalogNetworkAccessCheck()
      : endpoints.mcpNetworkAccessCheck();
  return request.post(endpoint, { url });
}

export function listMCPNetworkPolicyTenants(): Promise<t.TMCPNetworkPolicyTenantsResponse> {
  return request.get(endpoints.adminMCPNetworkPolicyTenants());
}

export function createMCPNetworkPolicy(
  payload: t.TMCPNetworkPolicyInput,
): Promise<t.TMCPNetworkPolicyResponse> {
  return request.post(endpoints.adminMCPNetworkPolicies(), payload);
}

export function updateMCPNetworkPolicy(
  policyId: string,
  payload: Pick<t.TMCPNetworkPolicyInput, 'status' | 'description'>,
): Promise<t.TMCPNetworkPolicyResponse> {
  return request.patch(endpoints.adminMCPNetworkPolicy(policyId), payload);
}

export function deleteMCPNetworkPolicy(policyId: string): Promise<t.TMCPNetworkPolicyResponse> {
  return request.delete(endpoints.adminMCPNetworkPolicy(policyId));
}

export function listTenantUsers(
  params: t.TListTenantUsersParams = {},
): Promise<t.TListTenantUsersResponse> {
  return request.get(endpoints.adminUsers(params));
}

export function searchTenantUsers(
  params: t.TSearchTenantUsersParams,
): Promise<t.TSearchTenantUsersResponse> {
  return request.get(endpoints.adminUserSearch(params));
}

export function createTenantUser(
  payload: t.TCreateTenantUserRequest,
): Promise<t.TCreateTenantUserResponse> {
  return request.post(endpoints.adminUsers(), payload);
}

export function updateTenantUserRole(
  payload: t.TUpdateTenantUserRoleRequest,
): Promise<t.TUpdateTenantUserRoleResponse> {
  return request.patch(endpoints.adminUserRole(payload.userId), { role: payload.role });
}

export function updateTenantUserLifecycle({
  userId,
  ...payload
}: t.TUpdateTenantUserLifecycleRequest): Promise<t.TCreateTenantUserResponse> {
  return request.patch(endpoints.adminUserLifecycle(userId), payload);
}

export function deleteTenantUser(userId: string): Promise<{ message: string }> {
  return request.delete(endpoints.adminUser(userId));
}

export function listMCPPermissionServers(
  metadataOnly = false,
  includePersonal = false,
): Promise<t.TMCPPermissionServersResponse> {
  const params = new URLSearchParams();
  if (metadataOnly) params.set('metadataOnly', 'true');
  if (includePersonal) params.set('includePersonal', 'true');
  return request.get(`${endpoints.adminMCPPermissionServers()}${params.size ? `?${params}` : ''}`);
}

export function listTenantRoleLabels(): Promise<t.TTenantRoleLabels> {
  return request.get(endpoints.adminRoleLabels());
}

export function listTenantRoleLabelMembers(
  labelId: string,
  params: { q?: string; limit?: number; offset?: number },
): Promise<t.TTenantRoleLabelMembers> {
  return request.get(endpoints.adminRoleLabelMembers(labelId, params));
}

export function createTenantRoleLabel(payload: {
  name: string;
  parentId?: string;
}): Promise<t.TTenantRoleLabel> {
  return request.post(endpoints.adminRoleLabels(), payload);
}

export function renameTenantRoleLabel(payload: {
  labelId: string;
  name: string;
}): Promise<t.TTenantRoleLabel> {
  return request.patch(endpoints.adminRoleLabel(payload.labelId), { name: payload.name });
}

export function deleteTenantRoleLabel(labelId: string): Promise<{ success: true }> {
  return request.delete(endpoints.adminRoleLabel(labelId));
}

export function assignTenantRoleLabel(payload: {
  labelId: string;
  userId: string;
}): Promise<{ success: true }> {
  return request.patch(endpoints.adminRoleLabelMember(payload.userId), {
    labelId: payload.labelId,
  });
}

export function updateMCPServerLifecycle(
  serverId: string,
  payload: t.TUpdateMCPServerLifecycleRequest,
): Promise<t.TMCPPermissionServer> {
  return request.patch(endpoints.adminMCPServerLifecycle(serverId), payload);
}

export function getMCPPermissionMembers(serverId: string): Promise<t.TMCPPermissionMembers> {
  return request.get(endpoints.adminMCPPermissionMembers(serverId));
}

export function getMCPPermissionState(
  serverId: string,
  principal: t.TMCPPermissionPrincipal,
): Promise<t.TMCPPermissionStateResponse> {
  return request.get(
    endpoints.adminMCPPermissionState(serverId, principal.principalType, principal.principalId),
  );
}

export function updateMCPPermissionState(
  serverId: string,
  payload: t.TUpdateMCPPermissionRequest,
): Promise<t.TMCPPermissionStateResponse> {
  return request.put(endpoints.adminMCPPermissionState(serverId, '', ''), payload);
}

export function updateMCPPermissionLabelMembers(
  serverId: string,
  payload: t.TUpdateMCPLabelMembersRequest,
): Promise<{ updated: number }> {
  return request.put(endpoints.adminMCPPermissionLabelMembers(serverId), payload);
}

export function getMCPEnablement(signal?: AbortSignal): Promise<t.TMCPEnablementResponse> {
  return request.get(endpoints.mcpEnablement(), { signal, timeout: 8_000 });
}

export function getMCPManagement(signal?: AbortSignal): Promise<t.TMCPEnablementManagement> {
  return request.get(endpoints.mcpManagement(), { signal, timeout: 8_000 });
}

export function updateMCPEnablement(
  serverId: string,
  payload: t.TUpdateMCPEnablementRequest,
): Promise<t.TUpdateMCPEnablementResponse> {
  return request.patch(endpoints.mcpServerEnablement(serverId), payload);
}

export function getUserBalance(): Promise<t.TBalanceResponse> {
  return request.get(endpoints.balance());
}

export const updateTokenCount = (text: string) => {
  return request.post(endpoints.tokenizer(), { arg: text });
};

export const login = (payload: t.TLoginUser): Promise<t.TLoginResponse> => {
  const { tenantSlug, ...credentials } = payload;
  return request.post(endpoints.login(), credentials, {
    headers: { 'X-Tenant-Slug': tenantSlug.trim() },
  });
};

export const getLoginCaptcha = (): Promise<t.TLoginCaptcha> =>
  request.get(endpoints.loginCaptcha(), { timeout: 8_000 });

export const logout = (): Promise<m.TLogoutResponse> => {
  return request.post(endpoints.logout());
};

export const register = (payload: t.TRegisterUser) => {
  return request.post(endpoints.register(), payload);
};

export const userKeyQuery = (name: string): Promise<t.TCheckUserKeyResponse> =>
  request.get(endpoints.userKeyQuery(name));

export const getLoginGoogle = () => {
  return request.get(endpoints.loginGoogle());
};

export const requestPasswordReset = (
  payload: t.TRequestPasswordReset,
): Promise<t.TRequestPasswordResetResponse> => {
  return request.post(endpoints.requestPasswordReset(), payload);
};

export const resetPassword = (payload: t.TResetPassword) => {
  return request.post(endpoints.resetPassword(), payload);
};

export const changePassword = (payload: t.TChangePassword): Promise<void> =>
  request.post(endpoints.changePassword(), payload);

export const verifyEmail = (payload: t.TVerifyEmail): Promise<t.VerifyEmailResponse> => {
  return request.post(endpoints.verifyEmail(), payload);
};

export const resendVerificationEmail = (
  payload: t.TResendVerificationEmail,
): Promise<t.VerifyEmailResponse> => {
  return request.post(endpoints.resendVerificationEmail(), payload);
};

export const getAvailablePlugins = (): Promise<s.TPlugin[]> => {
  return request.get(endpoints.plugins());
};

export const updateUserPlugins = (payload: t.TUpdateUserPlugins) => {
  return request.post(endpoints.userPlugins(), payload);
};

export const reinitializeMCPServer = (serverName: string) => {
  return request.post(endpoints.mcpReinitialize(serverName));
};

export const bindMCPOAuth = (serverName: string): Promise<{ success: boolean }> => {
  return request.post(endpoints.mcpOAuthBind(serverName));
};

export const bindActionOAuth = (actionId: string): Promise<{ success: boolean }> => {
  return request.post(endpoints.actionOAuthBind(actionId));
};

export const getMCPConnectionStatus = (): Promise<q.MCPConnectionStatusResponse> => {
  return request.get(endpoints.mcpConnectionStatus());
};

export const getMCPServerConnectionStatus = (
  serverName: string,
): Promise<q.MCPServerConnectionStatusResponse> => {
  return request.get(endpoints.mcpServerConnectionStatus(serverName));
};

export const getMCPAuthValues = (serverName: string): Promise<q.MCPAuthValuesResponse> => {
  return request.get(endpoints.mcpAuthValues(serverName));
};

export function cancelMCPOAuth(serverName: string): Promise<m.CancelMCPOAuthResponse> {
  return request.post(endpoints.cancelMCPOAuth(serverName), {});
}

/* Config */

export type StartupConfigOptions = {
  context?: config.StartupConfigContext;
  signal?: AbortSignal;
};

export const getStartupConfig = (
  options?: StartupConfigOptions,
): Promise<
  config.TStartupConfig & {
    mcpCustomUserVars?: Record<string, { title: string; description: string }>;
  }
> => {
  return request.get(endpoints.config(options?.context), {
    signal: options?.signal,
    timeout: 8_000,
  });
};

export const getAIEndpoints = (): Promise<t.TEndpointsConfig> => {
  return request.get(endpoints.aiEndpoints());
};

export const getTokenConfig = (): Promise<t.TTokenConfigMap> => {
  return request.get(endpoints.tokenConfig());
};

export const getContextProjection = (
  payload: TContextProjectionRequest,
): Promise<TContextUsageEvent | null> => {
  return request.post(endpoints.contextProjection(), payload);
};

export const getModels = async (): Promise<t.TModelsConfig> => {
  return request.get(endpoints.models());
};

export const listModelServices = (): Promise<t.TModelService[]> => {
  return request.get(endpoints.modelServices());
};

export const revealModelServiceApiKey = (
  providerId: t.TModelServiceProviderId,
): Promise<t.TModelServiceApiKeyResponse> => {
  return request.get(endpoints.modelServiceApiKey(providerId));
};

export const createModelService = (
  data: t.TCreateModelServiceRequest,
): Promise<t.TModelService> => {
  return request.post(endpoints.modelServices(), data);
};

export const updateModelService = (
  providerId: t.TModelServiceProviderId,
  data: t.TUpdateModelServiceRequest,
): Promise<t.TModelService> => {
  return request.put(endpoints.modelService(providerId), data);
};

export const deleteModelService = (providerId: t.TModelServiceProviderId): Promise<void> => {
  return request.delete(endpoints.modelService(providerId));
};

export const testModelService = (
  providerId: t.TModelServiceProviderId,
): Promise<t.TModelServiceActionResponse> => {
  return request.post(endpoints.testModelService(providerId), {});
};

export const discoverModelServiceModels = (
  providerId: t.TModelServiceProviderId,
): Promise<t.TModelServiceActionResponse> => {
  return request.post(endpoints.discoverModelService(providerId), {});
};

export const addModelServiceManualModel = (
  providerId: t.TModelServiceProviderId,
  data: t.TAddModelServiceManualModelRequest,
): Promise<t.TModelService> => {
  return request.post(endpoints.modelServiceManualModels(providerId), data);
};

/* Assistants */

export const createAssistant = ({
  version,
  ...data
}: a.AssistantCreateParams): Promise<a.Assistant> => {
  return request.post(endpoints.assistants({ version }), data);
};

export const getAssistantById = ({
  endpoint,
  assistant_id,
  version,
}: {
  endpoint: s.AssistantsEndpoint;
  assistant_id: string;
  version: number | string | number;
}): Promise<a.Assistant> => {
  return request.get(
    endpoints.assistants({
      path: assistant_id,
      endpoint,
      version,
    }),
  );
};

export const updateAssistant = ({
  assistant_id,
  data,
  version,
}: {
  assistant_id: string;
  data: a.AssistantUpdateParams;
  version: number | string;
}): Promise<a.Assistant> => {
  return request.patch(
    endpoints.assistants({
      path: assistant_id,
      version,
    }),
    data,
  );
};

export const deleteAssistant = ({
  assistant_id,
  model,
  endpoint,
  version,
}: m.DeleteAssistantBody & { version: number | string }): Promise<void> => {
  return request.delete(
    endpoints.assistants({
      path: assistant_id,
      options: { model, endpoint },
      version,
    }),
  );
};

export const listAssistants = (
  params: a.AssistantListParams,
  version: number | string,
): Promise<a.AssistantListResponse> => {
  return request.get(
    endpoints.assistants({
      version,
      options: params,
    }),
  );
};

export function getAssistantDocs({
  endpoint,
  version,
}: {
  endpoint: s.AssistantsEndpoint | string;
  version: number | string;
}): Promise<a.AssistantDocument[]> {
  if (!s.isAssistantsEndpoint(endpoint)) {
    return Promise.resolve([]);
  }
  return request.get(
    endpoints.assistants({
      path: 'documents',
      version,
      options: { endpoint },
      endpoint: endpoint as s.AssistantsEndpoint,
    }),
  );
}

/* Tools */

export const getAvailableTools = (
  _endpoint: s.AssistantsEndpoint | s.EModelEndpoint.agents,
  version?: number | string,
): Promise<s.TPlugin[]> => {
  let path = '';
  if (s.isAssistantsEndpoint(_endpoint)) {
    const endpoint = _endpoint as s.AssistantsEndpoint;
    path = endpoints.assistants({
      path: 'tools',
      endpoint: endpoint,
      version: version ?? config.defaultAssistantsVersion[endpoint],
    });
  } else {
    path = endpoints.agents({
      path: 'tools',
    });
  }

  return request.get(path);
};

/* MCP Tools - Decoupled from regular tools */

export const getMCPTools = (): Promise<q.MCPServersResponse> => {
  return request.get(endpoints.mcp.tools);
};

export const getVerifyAgentToolAuth = (
  params: q.VerifyToolAuthParams,
): Promise<q.VerifyToolAuthResponse> => {
  return request.get(
    endpoints.agents({
      path: `tools/${params.toolId}/auth`,
    }),
  );
};

export const callTool = <T extends m.ToolId>({
  toolId,
  toolParams,
}: {
  toolId: T;
  toolParams: m.ToolParams<T>;
}): Promise<m.ToolCallResponse> => {
  return request.post(
    endpoints.agents({
      path: `tools/${toolId}/call`,
    }),
    toolParams,
  );
};

export const getToolCalls = (params: q.GetToolCallParams): Promise<q.ToolCallResults> => {
  return request.get(
    endpoints.agents({
      path: 'tools/calls',
      options: params,
    }),
  );
};

/* Files */

export const getFiles = (): Promise<f.TFile[]> => {
  return request.get(endpoints.files());
};

/**
 * Poll the lifecycle of an inline file preview. Returns the smallest
 * shape needed to drive the UI:
 *   - `status` always present (defaults to `'ready'` server-side for
 *     legacy records that pre-date the field).
 *   - `text` and `textFormat` only when `status === 'ready'` and text
 *     was extracted (preserves the HTML-or-null security contract).
 *   - `previewError` only when `status === 'failed'`.
 *
 * Called from `useFilePreview`; React Query's `refetchInterval`
 * polls while `status === 'pending'` and stops on terminal status.
 */
export const getFilePreview = (fileId: string): Promise<f.TFilePreview> => {
  return request.get(endpoints.filePreview(fileId));
};

/** Preview status for a snapshotted file served through a shared link. */
export const getSharedFilePreview = (shareId: string, fileId: string): Promise<f.TFilePreview> => {
  return request.get(endpoints.sharedFilePreview(shareId, fileId));
};

export const getAgentFiles = (agentId: string): Promise<f.TFile[]> => {
  return request.get(endpoints.agentFiles(agentId));
};

export const getFileConfig = (): Promise<TFileConfig> => {
  return request.get(`${endpoints.files()}/config`);
};

export const uploadImage = (
  data: FormData,
  signal?: AbortSignal | null,
): Promise<f.TFileUpload> => {
  const requestConfig = signal ? { signal } : undefined;
  return request.postMultiPart(endpoints.images(), data, requestConfig);
};

export const uploadFile = (data: FormData, signal?: AbortSignal | null): Promise<f.TFileUpload> => {
  const requestConfig = signal ? { signal } : undefined;
  return request.postMultiPart(endpoints.files(), data, requestConfig);
};

/* actions */

export const updateAction = (data: m.UpdateActionVariables): Promise<m.UpdateActionResponse> => {
  const { assistant_id, version, ...body } = data;
  return request.post(
    endpoints.assistants({
      path: `actions/${assistant_id}`,
      version,
    }),
    body,
  );
};

export function getActions(): Promise<ag.Action[]> {
  return request.get(
    endpoints.agents({
      path: 'actions',
    }),
  );
}

export const deleteAction = async ({
  assistant_id,
  action_id,
  model,
  version,
  endpoint,
}: m.DeleteActionVariables & { version: number | string }): Promise<void> =>
  request.delete(
    endpoints.assistants({
      path: `actions/${assistant_id}/${action_id}/${model}`,
      version,
      endpoint,
    }),
  );

/**
 * Agents
 */

export const createAgent = ({
  mcpAuthoringMode,
  ...data
}: a.AgentCreateParams): Promise<a.Agent> => {
  return request.post(
    endpoints.agents({
      options: mcpAuthoringMode ? { mcpAuthoringMode } : undefined,
    }),
    data,
  );
};

export const getAgentById = ({ agent_id }: { agent_id: string }): Promise<a.Agent> => {
  return request.get(
    endpoints.agents({
      path: agent_id,
    }),
  );
};

export const getExpandedAgentById = ({ agent_id }: { agent_id: string }): Promise<a.Agent> => {
  return request.get(
    endpoints.agents({
      path: `${agent_id}/expanded`,
    }),
  );
};

export const updateAgent = ({
  agent_id,
  data,
}: {
  agent_id: string;
  data: a.AgentUpdateParams;
}): Promise<a.Agent> => {
  const { mcpAuthoringMode, ...agentData } = data;
  return request.patch(
    endpoints.agents({
      path: agent_id,
      options: mcpAuthoringMode ? { mcpAuthoringMode } : undefined,
    }),
    agentData,
  );
};

export const duplicateAgent = ({
  agent_id,
}: m.DuplicateAgentBody): Promise<{ agent: a.Agent; actions: ag.Action[] }> => {
  return request.post(
    endpoints.agents({
      path: `${agent_id}/duplicate`,
    }),
  );
};

export const deleteAgent = ({ agent_id }: m.DeleteAgentBody): Promise<void> => {
  return request.delete(
    endpoints.agents({
      path: agent_id,
    }),
  );
};

export const listAgents = (params: a.AgentListParams): Promise<a.AgentListResponse> => {
  return request.get(
    endpoints.agents({
      options: params,
    }),
  );
};

export const revertAgentVersion = ({
  agent_id,
  version_index,
  expectedConfigVersion,
}: {
  agent_id: string;
  version_index: number;
  expectedConfigVersion?: number;
}): Promise<a.Agent> =>
  request.post(endpoints.revertAgentVersion(agent_id), { version_index, expectedConfigVersion });

/* Marketplace */

/**
 * Get agent categories with counts for marketplace tabs
 */
export const getAgentCategories = (): Promise<t.TMarketplaceCategory[]> => {
  return request.get(endpoints.agents({ path: 'categories' }));
};

/**
 * Unified marketplace agents endpoint with query string controls
 */
export const getMarketplaceAgents = (params: {
  requiredPermission: number;
  category?: string;
  search?: string;
  limit?: number;
  cursor?: string;
  promoted?: 0 | 1;
}): Promise<a.AgentListResponse> => {
  return request.get(
    endpoints.agents({
      // path: 'marketplace',
      options: params,
    }),
  );
};

/* Tools */

export const getAvailableAgentTools = (): Promise<s.TPlugin[]> => {
  return request.get(
    endpoints.agents({
      path: 'tools',
    }),
  );
};

/* Actions */

export const updateAgentAction = (
  data: m.UpdateAgentActionVariables,
): Promise<m.UpdateAgentActionResponse> => {
  const { agent_id, ...body } = data;
  return request.post(
    endpoints.agents({
      path: `actions/${agent_id}`,
    }),
    body,
  );
};

export const deleteAgentAction = async ({
  agent_id,
  action_id,
}: m.DeleteAgentActionVariables): Promise<void> =>
  request.delete(
    endpoints.agents({
      path: `actions/${agent_id}/${action_id}`,
    }),
  );

/**
 * MCP Servers
 */

/**
 *
 * Ensure and List loaded mcp server configs from the cache Enriched with effective permissions.
 */
export const getMCPServers = async (): Promise<mcp.MCPServersListResponse> => {
  return request.get(endpoints.mcp.servers);
};

/**
 * Get a single MCP server by ID
 */
export const getMCPServer = async (serverName: string): Promise<mcp.MCPServerDBObjectResponse> => {
  return request.get(endpoints.mcpServer(serverName));
};

/**
 * Create a new MCP server
 */
export const createMCPServer = async (
  data: mcp.MCPServerCreateParams,
): Promise<mcp.MCPServerDBObjectResponse> => {
  return request.post(endpoints.mcp.servers, data);
};

/**
 * Update an existing MCP server
 */
export const updateMCPServer = async (
  serverName: string,
  data: mcp.MCPServerUpdateParams,
): Promise<mcp.MCPServerDBObjectResponse> => {
  return request.patch(endpoints.mcpServer(serverName), data);
};

/**
 * Delete an MCP server
 */
export const deleteMCPServer = async (
  serverName: string,
  serverId?: string,
): Promise<{ success: boolean }> => {
  const url = endpoints.mcpServer(encodeURIComponent(serverName));
  return request.delete(serverId ? `${url}?serverId=${encodeURIComponent(serverId)}` : url);
};

/**
 * Imports a conversations file.
 *
 * @param data - The FormData containing the file to import.
 * @returns A Promise that resolves to the import start response.
 */
export const importConversationsFile = (data: FormData): Promise<t.TImportResponse> => {
  return request.postMultiPart(endpoints.importConversation(), data);
};

export const uploadAvatar = (data: FormData): Promise<f.AvatarUploadResponse> => {
  return request.postMultiPart(endpoints.avatar(), data);
};

export const uploadAssistantAvatar = (data: m.AssistantAvatarVariables): Promise<a.Assistant> => {
  return request.postMultiPart(
    endpoints.assistants({
      isAvatar: true,
      path: `${data.assistant_id}/avatar`,
      options: { model: data.model, endpoint: data.endpoint },
      version: data.version,
    }),
    data.formData,
  );
};

export const uploadAgentAvatar = (data: m.AgentAvatarVariables): Promise<a.Agent> => {
  return request.postMultiPart(
    `${endpoints.images()}/agents/${data.agent_id}/avatar`,
    data.formData,
  );
};

export const uploadAgentAvatarAsset = (
  data: FormData,
): Promise<import('./workbench').AgentAvatarUpload> =>
  request.postMultiPart(endpoints.agentAvatarAsset(), data);

export const getFileDownload = async (userId: string, file_id: string): Promise<AxiosResponse> => {
  return request.getResponse(`${endpoints.files()}/download/${userId}/${file_id}`, {
    responseType: 'blob',
    headers: {
      Accept: 'application/octet-stream',
    },
  });
};

export const getFileDownloadURL = async (
  userId: string,
  file_id: string,
): Promise<f.FileDownloadURLResponse> => {
  return request.get(`${endpoints.files()}/download-url/${userId}/${file_id}`);
};

/** Blob download for a snapshotted file served through a shared link. */
export const getSharedFileDownload = async (
  shareId: string,
  file_id: string,
): Promise<AxiosResponse> => {
  return request.getResponse(endpoints.sharedFileDownload(shareId, file_id), {
    responseType: 'blob',
    headers: {
      Accept: 'application/octet-stream',
    },
  });
};

export const getCodeOutputDownload = async (url: string): Promise<AxiosResponse> => {
  return request.getResponse(url, {
    responseType: 'blob',
    headers: {
      Accept: 'application/octet-stream',
    },
  });
};

export const deleteFiles = async (payload: {
  files: f.BatchFile[];
  agent_id?: string;
  assistant_id?: string;
  tool_resource?: a.EToolResources;
}): Promise<f.DeleteFilesResponse> =>
  request.deleteWithOptions(endpoints.files(), {
    data: payload,
  });

/* Speech */

export const speechToText = (data: FormData): Promise<f.SpeechToTextResponse> => {
  return request.postMultiPart(endpoints.speechToText(), data);
};

export const textToSpeech = (data: FormData): Promise<ArrayBuffer> => {
  return request.postTTS(endpoints.textToSpeechManual(), data);
};

export const getVoices = (): Promise<f.VoiceResponse> => {
  return request.get(endpoints.textToSpeechVoices());
};

export const getCustomConfigSpeech = (): Promise<t.TCustomConfigSpeechResponse> => {
  return request.get(endpoints.getCustomConfigSpeech());
};

/* conversations */

export function duplicateConversation(
  payload: t.TDuplicateConvoRequest,
): Promise<t.TDuplicateConvoResponse> {
  return request.post(endpoints.duplicateConversation(), payload);
}

export function forkConversation(payload: t.TForkConvoRequest): Promise<t.TForkConvoResponse> {
  return request.post(endpoints.forkConversation(), payload);
}

export function deleteConversation(payload: t.TDeleteConversationRequest) {
  return request.deleteWithOptions(endpoints.deleteConversation(), { data: { arg: payload } });
}

export function clearAllConversations(): Promise<unknown> {
  return request.delete(endpoints.deleteAllConversation());
}

export const listConversations = (
  params?: q.ConversationListParams,
): Promise<q.ConversationListResponse> => {
  return request.get(endpoints.conversations(params ?? {}));
};

export function getConversations(cursor: string): Promise<t.TGetConversationsResponse> {
  return request.get(endpoints.conversations({ cursor }));
}

export function exportConversationPdf(id: string, leafId: string): Promise<Blob> {
  return request.post(
    endpoints.conversationPdf(id),
    { leafId },
    { responseType: 'blob', timeout: 150000 },
  );
}

export function getConversationById(id: string): Promise<s.TConversation> {
  return request.get(endpoints.conversationById(id));
}

export function updateConversation(
  payload: t.TUpdateConversationRequest,
): Promise<t.TUpdateConversationResponse> {
  return request.post(endpoints.updateConversation(), { arg: payload });
}

export function archiveConversation(
  payload: t.TArchiveConversationRequest,
): Promise<t.TArchiveConversationResponse> {
  return request.post(endpoints.archiveConversation(), { arg: payload });
}

export function listProjects(params?: q.ProjectListParams): Promise<q.ProjectListResponse> {
  return request.get(endpoints.projects(params ?? {}));
}

export function createProject(payload: t.TCreateChatProjectRequest): Promise<t.TChatProject> {
  return request.post(endpoints.projects(), payload);
}

export function getProjectById(projectId: string): Promise<t.TChatProject> {
  return request.get(endpoints.projectById(projectId));
}

export function updateProject(payload: t.TUpdateChatProjectRequest): Promise<t.TChatProject> {
  const { projectId, ...data } = payload;
  return request.patch(endpoints.projectById(projectId), data);
}

export function deleteProject(projectId: string): Promise<t.TDeleteChatProjectResponse> {
  return request.delete(endpoints.projectById(projectId));
}

export function assignConversationToProject(
  payload: t.TAssignConversationToProjectRequest,
): Promise<t.TAssignConversationToProjectResponse> {
  const { conversationId, projectId } = payload;
  return request.put(endpoints.projectConversation(conversationId), { projectId });
}

export function pinConversation(
  payload: t.TPinConversationRequest,
): Promise<t.TPinConversationResponse> {
  return request.post(endpoints.pinConversation(), { arg: payload });
}

export function genTitle(payload: m.TGenTitleRequest): Promise<m.TGenTitleResponse> {
  return request.get(endpoints.genTitle(payload.conversationId));
}

export const listMessages = (params?: q.MessagesListParams): Promise<q.MessagesListResponse> => {
  return request.get(endpoints.messages(params ?? {}));
};

export function updateMessage(payload: t.TUpdateMessageRequest): Promise<unknown> {
  const { conversationId, messageId, text } = payload;
  if (!conversationId) {
    throw new Error('conversationId is required');
  }

  return request.put(endpoints.messages({ conversationId, messageId }), { text });
}

export function updateMessageContent(payload: t.TUpdateMessageContent): Promise<unknown> {
  const { conversationId, messageId, index, text } = payload;
  if (!conversationId) {
    throw new Error('conversationId is required');
  }

  return request.put(endpoints.messages({ conversationId, messageId }), { text, index });
}

export const editArtifact = async ({
  messageId,
  ...params
}: m.TEditArtifactRequest): Promise<m.TEditArtifactResponse> => {
  return request.post(endpoints.messagesArtifacts(messageId), params);
};

export const branchMessage = async (
  payload: m.TBranchMessageRequest,
): Promise<m.TBranchMessageResponse> => {
  return request.post(endpoints.messagesBranch(), payload);
};

export function getMessagesByConvoId(conversationId: string): Promise<s.TMessage[]> {
  if (
    conversationId === config.Constants.NEW_CONVO ||
    conversationId === config.Constants.PENDING_CONVO
  ) {
    return Promise.resolve([]);
  }
  return request.get(endpoints.messages({ conversationId }));
}

export function getPrompt(id: string): Promise<{ prompt: t.TPrompt }> {
  return request.get(endpoints.getPrompt(id));
}

export function getPrompts(filter: t.TPromptsWithFilterRequest): Promise<t.TPrompt[]> {
  return request.get(endpoints.getPromptsWithFilters(filter));
}

export function getAllPromptGroups(): Promise<q.AllPromptGroupsResponse> {
  return request.get(endpoints.getAllPromptGroups());
}

export function getPromptGroups(
  filter: t.TPromptGroupsWithFilterRequest,
): Promise<t.PromptGroupListResponse> {
  return request.get(endpoints.getPromptGroupsWithFilters(filter));
}

export function getPromptGroup(id: string): Promise<t.TPromptGroup> {
  return request.get(endpoints.getPromptGroup(id));
}

export function createPrompt(payload: t.TCreatePrompt): Promise<t.TCreatePromptResponse> {
  return request.post(endpoints.postPrompt(), payload);
}

export function addPromptToGroup(
  groupId: string,
  payload: t.TCreatePrompt,
): Promise<t.TCreatePromptResponse> {
  return request.post(endpoints.addPromptToGroup(groupId), payload);
}

export function updatePromptGroup(
  variables: t.TUpdatePromptGroupVariables,
): Promise<t.TUpdatePromptGroupResponse> {
  return request.patch(endpoints.updatePromptGroup(variables.id), variables.payload);
}

export function recordPromptGroupUsage(groupId: string): Promise<{ numberOfGenerations: number }> {
  return request.post(endpoints.recordPromptGroupUsage(groupId));
}

export function deletePrompt(payload: t.TDeletePromptVariables): Promise<t.TDeletePromptResponse> {
  return request.delete(endpoints.deletePrompt(payload));
}

export function makePromptProduction(id: string): Promise<t.TMakePromptProductionResponse> {
  return request.patch(endpoints.updatePromptTag(id));
}

export function updatePromptLabels(
  variables: t.TUpdatePromptLabelsRequest,
): Promise<t.TUpdatePromptLabelsResponse> {
  return request.patch(endpoints.updatePromptLabels(variables.id), variables.payload);
}

export function deletePromptGroup(id: string): Promise<t.TDeletePromptGroupResponse> {
  return request.delete(endpoints.deletePromptGroup(id));
}

export function getCategories(): Promise<t.TGetCategoriesResponse> {
  return request.get(endpoints.getCategories());
}

export function getRandomPrompts(
  variables: t.TGetRandomPromptsRequest,
): Promise<t.TGetRandomPromptsResponse> {
  return request.get(endpoints.getRandomPrompts(variables.limit, variables.skip));
}

/* Skills */

export function listSkills(params?: sk.TSkillListRequest): Promise<sk.TSkillListResponse> {
  return request.get(endpoints.listSkillsWithFilters(params ?? {}));
}

export function getSkill(id: string): Promise<sk.TSkill> {
  return request.get(endpoints.getSkill(id));
}

export function createSkill(payload: sk.TCreateSkill): Promise<sk.TSkill> {
  return request.post(endpoints.skills(), payload);
}

export function updateSkill(variables: sk.TUpdateSkillVariables): Promise<sk.TUpdateSkillResponse> {
  return request.patch(endpoints.getSkill(variables.id), {
    expectedVersion: variables.expectedVersion,
    ...variables.payload,
  });
}

export function deleteSkill(id: string): Promise<sk.TDeleteSkillResponse> {
  return request.delete(endpoints.getSkill(id));
}

export function listSkillFiles(skillId: string): Promise<sk.TListSkillFilesResponse> {
  return request.get(endpoints.skillFiles(skillId));
}

export function uploadSkillFile(skillId: string, formData: FormData): Promise<sk.TSkillFile> {
  return request.postMultiPart(endpoints.skillFiles(skillId), formData);
}

/**
 * Import a skill from a .md, .zip, or .skill file. The backend extracts the
 * archive, creates the skill from SKILL.md, and persists all additional files.
 * Single HTTP request — no client-side zip processing needed.
 */
export function importSkill(formData: FormData): Promise<sk.TSkill> {
  return request.postMultiPart(endpoints.importSkill(), formData);
}

export function getSkillFileContent(
  skillId: string,
  relativePath: string,
): Promise<sk.TSkillFileContentResponse> {
  return request.get(endpoints.skillFile(skillId, relativePath));
}

export function deleteSkillFile(
  skillId: string,
  relativePath: string,
): Promise<sk.TDeleteSkillFileResponse> {
  return request.delete(endpoints.skillFile(skillId, relativePath));
}

/* -------------------------------------------------------------------------- */
/* Skill Tree (nodes) — phase 2 backend                                       */
/* -------------------------------------------------------------------------- */
/* These were introduced by the original UI PR and are shipped as stubs in    */
/* phase 1 so the tree UI compiles. Each resolves with empty/no-op data until */
/* the backend persists a folder hierarchy. The call surface matches what the */
/* tree hooks expect so wiring real endpoints later is a one-line swap.       */

export const getSkillTree = (_skillId: string): Promise<t.TSkillTreeResponse> => {
  return Promise.resolve({ nodes: [] });
};

export const createSkillNode = (
  skillId: string,
  data: FormData | t.TCreateSkillNodeRequest,
): Promise<t.TSkillNode> => {
  const name = data instanceof FormData ? (data.get('name') as string) || 'untitled' : data.name;
  const type = data instanceof FormData ? 'file' : data.type;
  const now = new Date().toISOString();
  return Promise.resolve({
    _id: `pending-${now}`,
    skillId,
    parentId: null,
    type,
    name,
    order: 0,
    author: '',
    createdAt: now,
    updatedAt: now,
  });
};

export const updateSkillNode = (variables: {
  skillId: string;
  nodeId: string;
  data: t.TUpdateSkillNodeRequest;
}): Promise<t.TSkillNode> => {
  const now = new Date().toISOString();
  return Promise.resolve({
    _id: variables.nodeId,
    skillId: variables.skillId,
    parentId: variables.data.parentId ?? null,
    type: 'file',
    name: variables.data.name ?? '',
    order: variables.data.order ?? 0,
    author: '',
    createdAt: now,
    updatedAt: now,
  });
};

export const deleteSkillNode = (_variables: { skillId: string; nodeId: string }): Promise<void> => {
  return Promise.resolve();
};

export const getSkillNodeContent = (_variables: {
  skillId: string;
  nodeId: string;
}): Promise<{ content: string; mimeType: string }> => {
  return Promise.resolve({ content: '', mimeType: 'text/plain' });
};

export const updateSkillNodeContent = (variables: {
  skillId: string;
  nodeId: string;
  content: string;
}): Promise<t.TSkillNode> => {
  const now = new Date().toISOString();
  return Promise.resolve({
    _id: variables.nodeId,
    skillId: variables.skillId,
    parentId: null,
    type: 'file',
    name: '',
    order: 0,
    author: '',
    createdAt: now,
    updatedAt: now,
  });
};

export function getGitHubSkillSyncStatus(): Promise<sk.TGitHubSkillSyncStatusResponse> {
  return request.get(endpoints.adminSkillsSyncStatus());
}

export function runGitHubSkillSync(): Promise<sk.TGitHubSkillSyncManualRunResponse> {
  return request.post(endpoints.adminSkillsSyncRun());
}

export function setGitHubSkillSyncCredential(variables: {
  credentialKey: string;
  token: string;
}): Promise<sk.TGitHubSkillSyncCredentialSummary> {
  return request.put(endpoints.adminSkillsSyncCredential(variables.credentialKey), {
    token: variables.token,
  } satisfies sk.TGitHubSkillSyncCredentialUpdateRequest);
}

export function deleteGitHubSkillSyncCredential(
  credentialKey: string,
): Promise<{ credentialKey: string; deleted: boolean }> {
  return request.delete(endpoints.adminSkillsSyncCredential(credentialKey));
}

/* Roles */
export function listRoles(): Promise<q.ListRolesResponse> {
  return request.get(`${endpoints.adminRoles()}?limit=200`);
}

export function getRole(roleName: string): Promise<r.TRole> {
  return request.get(endpoints.getRole(roleName));
}

export function updatePromptPermissions(
  variables: m.UpdatePromptPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updatePromptPermissions(variables.roleName), variables.updates);
}

export function updateAgentPermissions(
  variables: m.UpdateAgentPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateAgentPermissions(variables.roleName), variables.updates);
}

export function updateMemoryPermissions(
  variables: m.UpdateMemoryPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateMemoryPermissions(variables.roleName), variables.updates);
}

export function updatePeoplePickerPermissions(
  variables: m.UpdatePeoplePickerPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(
    endpoints.updatePeoplePickerPermissions(variables.roleName),
    variables.updates,
  );
}

export function updateMCPServersPermissions(
  variables: m.UpdateMCPServersPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateMCPServersPermissions(variables.roleName), variables.updates);
}

export function updateRemoteAgentsPermissions(
  variables: m.UpdateRemoteAgentsPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(
    endpoints.updateRemoteAgentsPermissions(variables.roleName),
    variables.updates,
  );
}

export function updateMarketplacePermissions(
  variables: m.UpdateMarketplacePermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateMarketplacePermissions(variables.roleName), variables.updates);
}

export function updateSkillPermissions(
  variables: m.UpdateSkillPermVars,
): Promise<m.UpdatePermResponse> {
  return request.put(endpoints.updateSkillPermissions(variables.roleName), variables.updates);
}

/* Tags */
export function getConversationTags(): Promise<t.TConversationTagsResponse> {
  return request.get(endpoints.conversationTags());
}

export function createConversationTag(
  payload: t.TConversationTagRequest,
): Promise<t.TConversationTagResponse> {
  return request.post(endpoints.conversationTags(), payload);
}

export function updateConversationTag(
  tag: string,
  payload: t.TConversationTagRequest,
): Promise<t.TConversationTagResponse> {
  return request.put(endpoints.conversationTags(tag), payload);
}
export function deleteConversationTag(tag: string): Promise<t.TConversationTagResponse> {
  return request.delete(endpoints.conversationTags(tag));
}

export function addTagToConversation(
  conversationId: string,
  payload: t.TTagConversationRequest,
): Promise<t.TTagConversationResponse> {
  return request.put(endpoints.addTagToConversation(conversationId), payload);
}
export function rebuildConversationTags(): Promise<t.TConversationTagsResponse> {
  return request.post(endpoints.conversationTags('rebuild'));
}

export function healthCheck(): Promise<string> {
  return request.get(endpoints.health());
}

export function getUserTerms(): Promise<t.TUserTermsResponse> {
  return request.get(endpoints.userTerms());
}

export function acceptTerms(): Promise<t.TAcceptTermsResponse> {
  return request.post(endpoints.acceptUserTerms());
}

export function getBanner(): Promise<t.TBannerResponse> {
  return request.get(endpoints.banner());
}

export function updateFeedback(
  conversationId: string,
  messageId: string,
  payload: t.TUpdateFeedbackRequest,
): Promise<t.TUpdateFeedbackResponse> {
  return request.put(endpoints.feedback(conversationId, messageId), payload);
}

// 2FA
export function enableTwoFactor(payload?: t.TEnable2FARequest): Promise<t.TEnable2FAResponse> {
  return request.post(endpoints.enableTwoFactor(), payload);
}

export function verifyTwoFactor(payload: t.TVerify2FARequest): Promise<t.TVerify2FAResponse> {
  return request.post(endpoints.verifyTwoFactor(), payload);
}

export function confirmTwoFactor(payload: t.TVerify2FARequest): Promise<t.TVerify2FAResponse> {
  return request.post(endpoints.confirmTwoFactor(), payload);
}

export function disableTwoFactor(payload?: t.TDisable2FARequest): Promise<t.TDisable2FAResponse> {
  return request.post(endpoints.disableTwoFactor(), payload);
}

export function regenerateBackupCodes(
  payload?: t.TRegenerateBackupCodesRequest,
): Promise<t.TRegenerateBackupCodesResponse> {
  return request.post(endpoints.regenerateBackupCodes(), payload);
}

export function verifyTwoFactorTemp(
  payload: t.TVerify2FATempRequest,
): Promise<t.TVerify2FATempResponse> {
  return request.post(endpoints.verifyTwoFactorTemp(), payload);
}

/* Memories */
export const getMemories = (): Promise<q.MemoriesResponse> => {
  return request.get(endpoints.memories());
};

export const deleteMemory = (key: string): Promise<void> => {
  return request.delete(endpoints.memory(key));
};

export const updateMemory = (
  key: string,
  value: string,
  originalKey?: string,
): Promise<q.TUserMemory> => {
  return request.patch(endpoints.memory(originalKey || key), { key, value });
};

export const updateMemoryPreferences = (preferences: {
  memories: boolean;
}): Promise<{ updated: boolean; preferences: { memories: boolean } }> => {
  return request.patch(endpoints.memoryPreferences(), preferences);
};

export const createMemory = (data: {
  key: string;
  value: string;
}): Promise<{ created: boolean; memory: q.TUserMemory }> => {
  return request.post(endpoints.memories(), data);
};

export function searchPrincipals(
  params: q.PrincipalSearchParams,
): Promise<q.PrincipalSearchResponse> {
  return request.get(endpoints.searchPrincipals(params));
}

export function getAccessRoles(
  resourceType: permissions.ResourceType,
): Promise<q.AccessRolesResponse> {
  return request.get(endpoints.getAccessRoles(resourceType));
}

export function getResourcePermissions(
  resourceType: permissions.ResourceType,
  resourceId: string,
): Promise<permissions.TGetResourcePermissionsResponse> {
  return request.get(endpoints.getResourcePermissions(resourceType, resourceId));
}

export function updateResourcePermissions(
  resourceType: permissions.ResourceType,
  resourceId: string,
  data: permissions.TUpdateResourcePermissionsRequest,
): Promise<permissions.TUpdateResourcePermissionsResponse> {
  return request.put(endpoints.updateResourcePermissions(resourceType, resourceId), data);
}

export function getEffectivePermissions(
  resourceType: permissions.ResourceType,
  resourceId: string,
): Promise<permissions.TEffectivePermissionsResponse> {
  return request.get(endpoints.getEffectivePermissions(resourceType, resourceId));
}

export function getAllEffectivePermissions(
  resourceType: permissions.ResourceType,
): Promise<permissions.TAllEffectivePermissionsResponse> {
  return request.get(endpoints.getAllEffectivePermissions(resourceType));
}

// SharePoint Graph API Token
export function getGraphApiToken(params: q.GraphTokenParams): Promise<q.GraphTokenResponse> {
  return request.get(endpoints.graphToken(params.scopes));
}

export function getDomainServerBaseUrl(): string {
  return `${endpoints.apiBaseUrl()}/api`;
}

/* Active Jobs */
export interface ActiveJobsResponse {
  activeJobIds: string[];
}

export const getActiveJobs = (): Promise<ActiveJobsResponse> => {
  return request.get(endpoints.activeJobs());
};

export const getAssistantOverview = (
  agentId: string,
): Promise<import('./overview').AssistantOverview> =>
  request.get(endpoints.agents({ path: `${encodeURIComponent(agentId)}/overview` }));

export function testTenantMCPServerConnection(
  serverId: string,
): Promise<t.TMCPConnectionTestResult> {
  return request.post(endpoints.tenantMCPConnectionTest(serverId));
}

export function testAvailableMCPServerConnection(
  serverId: string,
): Promise<t.TMCPAvailableConnectionTestResult> {
  return request.post(`${endpoints.tenantMCPConnectionTest(serverId)}?summary=true`);
}

export function getResultTablePage(
  conversationId: string,
  messageId: string,
  id: string,
  offset: number,
  pageSize: number,
): Promise<import('./dataset').ResultTablePage> {
  return request.get(endpoints.resultTablePage(conversationId, messageId, id, offset, pageSize));
}

export const searchPluginMarket = (
  input: PluginSearch,
  signal?: AbortSignal,
): Promise<PluginMarketPage> => {
  const query = new URLSearchParams(
    Object.entries(input)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => [k, String(v)]),
  );
  return request.get(endpoints.pluginHub('/market?' + query), { signal });
};
export const getPluginCategories = (signal?: AbortSignal): Promise<PluginCategory[]> =>
  request.get(endpoints.pluginHub('/categories'), { signal });
export const getPluginMarketDetail = (
  slug: string,
  signal?: AbortSignal,
): Promise<PluginMarketDetail> =>
  request.get(endpoints.pluginHub('/market/' + encodeURIComponent(slug)), { signal });
export const getPluginMarketFiles = (
  slug: string,
  version: string,
  signal?: AbortSignal,
): Promise<{ manifest: PluginManifest; body: string }> =>
  request.get(
    endpoints.pluginHub(
      '/market/' + encodeURIComponent(slug) + '/files?version=' + encodeURIComponent(version),
    ),
    { signal },
  );
export const getPersonalPlugins = (page = 1, signal?: AbortSignal): Promise<PluginInventory> =>
  request.get(endpoints.pluginHub('/installed?page=' + page), { signal });
export const getPersonalPluginStatuses = (
  externalIds: string[],
  signal?: AbortSignal,
): Promise<PluginInstallationSummary[]> =>
  request.get(
    endpoints.pluginHub(
      '/installed/status?externalIds=' + encodeURIComponent(externalIds.join(',')),
    ),
    { signal },
  );
export const getPersonalPluginForSlug = (
  slug: string,
  signal?: AbortSignal,
): Promise<{ installation: PluginInstallationView | null }> =>
  request.get(endpoints.pluginHub('/installed/by-slug/' + encodeURIComponent(slug)), { signal });
export const getPersonalPluginBody = (
  id: string,
  version: string,
  signal?: AbortSignal,
): Promise<{ body: string; version: string }> =>
  request.get(
    endpoints.pluginHub(
      '/installed/' + encodeURIComponent(id) + '/skill?version=' + encodeURIComponent(version),
    ),
    { signal },
  );
export const installPersonalPlugin = (
  externalId: string,
  version: string,
): Promise<PluginInstallationView> =>
  request.post(endpoints.pluginHub('/installed'), { externalId, version });
export const changePersonalPlugin = (
  id: string,
  change: { revision: number; enabled?: boolean; version?: string },
): Promise<PluginInstallationView> =>
  request.patch(endpoints.pluginHub('/installed/' + encodeURIComponent(id)), change);
export const uninstallPersonalPlugin = (id: string, revision: number): Promise<void> =>
  request.deleteWithOptions(endpoints.pluginHub('/installed/' + encodeURIComponent(id)), {
    data: { revision },
  });

export function cloudMarket(
  search: string,
  page: number,
  category = '',
  hosting: 'all' | 'hosted' | 'local' = 'all',
): Promise<CloudMarketPage> {
  return request.get(
    endpoints.cloudMCP(
      '/market?' + new URLSearchParams({ search, page: String(page), category, hosting }),
    ),
  );
}
export function cloudImage(
  listingId: string,
  imageId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return request.get(
    endpoints.cloudMCP(
      `/market/${encodeURIComponent(listingId)}/images/${encodeURIComponent(imageId)}`,
    ),
    { responseType: 'blob', signal },
  );
}
export function cloudListingDetail(id: string): Promise<CloudListingDetail> {
  return request.get(endpoints.cloudMCP('/market/' + encodeURIComponent(id)));
}
export function cloudConnections(): Promise<CloudConnection[]> {
  return request.get(endpoints.cloudMCP('/connections'));
}
export function cloudConnectionTools(
  id: string,
  signal?: AbortSignal,
): Promise<import('./cloud').CloudConnectionTools> {
  return request.get(endpoints.cloudMCP(`/connections/${encodeURIComponent(id)}/tools`), {
    signal,
  });
}
export function installCloudMCP(input: CloudInstall): Promise<CloudConnection> {
  return request.post(endpoints.cloudMCP('/connections'), input);
}
export function changeCloudMCP(id: string, input: CloudChange): Promise<CloudConnection> {
  return request.patch(endpoints.cloudMCP(`/connections/${encodeURIComponent(id)}`), input);
}
export function removeCloudMCP(id: string): Promise<{ removed: boolean }> {
  return request.delete(endpoints.cloudMCP(`/connections/${encodeURIComponent(id)}`));
}
export function authorizeCloudMCP(id: string): Promise<{ url: string }> {
  return request.post(endpoints.cloudMCP(`/connections/${encodeURIComponent(id)}/authorize`));
}
export function cloudApproval(id: string): Promise<CloudApproval> {
  return request.get(endpoints.cloudMCP(`/approvals/${encodeURIComponent(id)}`));
}
export function approveCloudMCP(id: string, approved: boolean): Promise<CloudApproval> {
  return request.post(endpoints.cloudMCP(`/approvals/${encodeURIComponent(id)}`), { approved });
}

export const installHostedCloudMCP = (
  data: import('./cloud').CloudHostedInstall,
): Promise<import('./cloud').CloudConnection> => request.post(endpoints.cloudMCP('/hosted'), data);

export function completeCloudMCPOAuth(state: string): Promise<CloudConnection> {
  return request.post(endpoints.cloudMCP('/oauth/complete'), { state });
}

export const listWorkflows = (): Promise<{ workflows: WorkflowSummary[] }> =>
  request.get(endpoints.workflows());
export const listSharedWorkflows = (): Promise<{
  workflows: import('./workflows').WorkflowSummary[];
}> => request.get(`${endpoints.workflows()}/shared`);
export const copyWorkflow = (
  id: string,
  input: import('./workflows').WorkflowCopyInput,
): Promise<{ workflow: WorkflowDetail }> => request.post(`${endpoints.workflow(id)}/copy`, input);
export const getWorkflowShares = (
  id: string,
): Promise<{ shares: import('./workflows').WorkflowShare[] }> =>
  request.get(`${endpoints.workflow(id)}/shares`);
export const searchWorkflowRecipients = (
  id: string,
  q: string,
): Promise<{ users: { userId: string; name: string }[] }> =>
  request.get(`${endpoints.workflow(id)}/recipients?q=${encodeURIComponent(q)}`);
export const setWorkflowShare = (
  id: string,
  userId: string,
  permission: import('./workflows').WorkflowShare['permission'] | null,
): Promise<{ saved: boolean }> =>
  request.put(`${endpoints.workflow(id)}/shares/${encodeURIComponent(userId)}`, { permission });
export const getWorkflowDeletion = (id: string): Promise<import('./workflows').WorkflowDeletion> =>
  request.get(`${endpoints.workflow(id)}/deletion`);
export const deleteWorkflow = (
  id: string,
  expectedRevision: number,
  confirmName: string,
): Promise<{ deleted: boolean; retainedVersions: number; retainedRuns: number }> =>
  request.deleteWithOptions(endpoints.workflow(id), { data: { expectedRevision, confirmName } });
export const listWorkflowToolCatalog = (): Promise<{ tools: WorkflowToolDescriptor[] }> =>
  request.get(`${endpoints.workflows()}/tool-catalog`);
export const listReusableWorkflows = (): Promise<{
  workflows: {
    sourceAssistantId?: string;
    ownerUserId?: string;
    name: string;
    workflowId: string;
    versionId: string;
    digest: string;
    version: number;
  }[];
}> => request.get(`${endpoints.workflows()}/reusable`);
const workbenchEndpoint = (id: string) =>
  `${endpoints.workflows()}/agents/${encodeURIComponent(id)}/workbench`;
export const getWorkflowMigration = (): Promise<{
  plugins: {
    id: string;
    name: string;
    version: string;
    status: 'REPAIR_REQUIRED';
    reason: string;
  }[];
  connections: { id: string; name: string; status: 'REPAIR_REQUIRED'; reason: string }[];
}> => request.get(`${endpoints.workflows()}/migration`);

export const getAgentWorkbench = (id: string): Promise<{ workbench: AgentWorkbench }> =>
  request.get(workbenchEndpoint(id));
export const openWorkflowApplication = (
  id: string,
  options: { workflowId?: string; avatar?: AgentWorkbenchConfig['avatar'] } = {},
): Promise<{ workbench: AgentWorkbench }> =>
  request.post(`${workbenchEndpoint(id)}/application`, options);
export const syncWorkflowApplication = (
  id: string,
  input: { expectedRevision: number; workflowRevision: number; publish?: boolean },
): Promise<{ workbench: AgentWorkbench }> =>
  request.post(`${workbenchEndpoint(id)}/application/sync`, input);
export const getAgentWorkbenchTargets = (
  id: string,
  workflow: NonNullable<AgentWorkbenchConfig['workflow']>,
): Promise<{ targets: WorkflowPromptTarget[] }> =>
  request.post(`${workbenchEndpoint(id)}/targets`, workflow);
export const saveAgentWorkbench = (
  id: string,
  input: { expectedRevision: number; config: AgentWorkbenchConfig },
): Promise<{ workbench: AgentWorkbench }> => request.put(workbenchEndpoint(id), input);
export const publishAgentWorkbench = (
  id: string,
  input: { expectedRevision: number },
): Promise<{ workbench: AgentWorkbench; warnings?: string[] }> =>
  request.post(`${workbenchEndpoint(id)}/publish`, input);
export const debugAgentWorkbench = (
  id: string,
  input: AgentWorkbenchDebugInput,
): Promise<AgentWorkbenchDebugResult> => request.post(`${workbenchEndpoint(id)}/debug`, input);
export async function streamAgentWorkbenchDebug(
  id: string,
  input: AgentWorkbenchDebugInput,
  onUpdate: (event: {
    type: string;
    text?: string;
    event?: import('./workflows').WorkflowEvent;
    result?: AgentWorkbenchDebugResult;
    error?: string;
  }) => void,
  signal?: AbortSignal,
): Promise<AgentWorkbenchDebugResult> {
  let offset = 0;
  let pending = '';
  let result: AgentWorkbenchDebugResult | undefined;
  let failure: string | undefined;
  const consume = (body: string) => {
    pending += body.slice(offset);
    offset = body.length;
    const lines = pending.split('\n');
    pending = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as Parameters<typeof onUpdate>[0];
      if (event.type === 'result') result = event.result;
      if (event.type === 'error') failure = event.error;
      onUpdate(event);
    }
  };
  const body: string = await request.post(`${workbenchEndpoint(id)}/debug`, input, {
    headers: { Accept: 'application/x-ndjson' },
    responseType: 'text',
    signal,
    onDownloadProgress: (progress) => {
      const event = progress.event as { currentTarget?: { responseText?: string } } | undefined;
      if (typeof event?.currentTarget?.responseText === 'string')
        consume(event.currentTarget.responseText);
    },
  });
  consume(body);
  if (!result) throw new Error(failure || 'WORKBENCH_DEBUG_RESULT_MISSING');
  return result;
}
export const listWorkflowDomains = (
  scope: 'TENANT' | 'PLATFORM',
): Promise<{ domains: WorkflowDomainSummary[] }> => request.get(endpoints.workflowDomains(scope));
export const getWorkflowDomain = (
  skillId: string,
  scope: 'TENANT' | 'PLATFORM',
): Promise<{ domain: WorkflowDomainDetail }> =>
  request.get(endpoints.workflowDomain(skillId, scope));
export const listWorkflowTools = (): Promise<{
  tools: Array<
    Pick<
      Extract<WorkflowNode, { type: 'mcp' }>['config'],
      'serverName' | 'toolName' | 'contractFingerprint'
    > & { description?: string; inputSchema?: WorkflowValue; outputSchema?: WorkflowValue }
  >;
}> => request.get(`${endpoints.workflows()}/tools`);
export const getWorkflow = (id: string): Promise<{ workflow: WorkflowDetail }> =>
  request.get(endpoints.workflow(id));
export const listWorkflowVersions = (id: string): Promise<{ versions: WorkflowVersion[] }> =>
  request.get(endpoints.workflowVersions(id));
export const saveWorkflow = (input: WorkflowSaveInput): Promise<{ workflow: WorkflowDetail }> =>
  input.workflowId
    ? request.patch(endpoints.workflow(input.workflowId), input)
    : request.post(endpoints.workflows(), input);
export const validateWorkflow = (id: string): Promise<WorkflowValidation> =>
  request.post(`${endpoints.workflow(id)}/validate`);
export const publishWorkflow = (
  input: WorkflowPublishInput,
): Promise<{ version: WorkflowVersion }> =>
  request.post(`${endpoints.workflow(input.workflowId)}/publish`, {
    expectedRevision: input.expectedRevision,
  });
export const getWorkflowBinding = (
  assistantId: string,
): Promise<{ binding: WorkflowBinding | null }> =>
  request.get(endpoints.workflowBinding(assistantId));
export const bindWorkflow = (
  assistantId: string,
  input:
    | { workflowId: string; versionId: string; expectedBindingVersion: number }
    | { mode: 'legacy'; expectedBindingVersion: number },
): Promise<{ binding: WorkflowBinding | null }> =>
  request.post(endpoints.workflowBinding(assistantId), input);
export const listWorkflowRuns = (workflowId: string): Promise<{ runs: WorkflowRun[] }> =>
  request.get(endpoints.workflowRuns(workflowId));
export const getWorkflowChatWait = (
  assistantId: string,
  conversationId: string,
): Promise<{ run: WorkflowRun | null }> =>
  request.get(endpoints.workflowChatWait(assistantId, conversationId));
export const getWorkflowRun = (runId: string): Promise<{ run: WorkflowRun }> =>
  request.get(endpoints.workflowRun(runId));
export const cancelWorkflowRun = (runId: string): Promise<{ requested: boolean }> =>
  request.post(`${endpoints.workflowRun(runId)}/cancel`, {});
export const getWorkflowEvents = (
  runId: string,
  after = 0,
  limit = 50,
): Promise<WorkflowEventPage> => request.get(endpoints.workflowEvents(runId, after, limit));

/** Retry server-owned default workflow setup for a new assistant. */
export const retryAgentWorkflow = (
  id: string,
): Promise<{ workflowSetup: NonNullable<a.Agent['workflowSetup']> }> =>
  request.post(`/api/agents/${encodeURIComponent(id)}/workflow/retry`, {});

export const testWorkflowNode = (
  id: string,
  input: {
    expectedRevision: number;
    workflowId: string;
    workflowRevision: number;
    nodeId: string;
    inputs: import('./workflows').WorkflowObject;
  },
  signal?: AbortSignal,
): Promise<AgentWorkbenchDebugResult> =>
  request.post(`${workbenchEndpoint(id)}/node-test`, input, { signal });
export const testStandaloneWorkflowNode = (
  id: string,
  input: { expectedRevision: number; nodeId: string; inputs: import('./workflows').WorkflowObject },
  signal?: AbortSignal,
): Promise<AgentWorkbenchDebugResult> =>
  request.post(`${endpoints.workflow(id)}/node-test`, input, { signal });
export const getWorkflowNodeDetails = (
  runId: string,
  after?: string,
): Promise<{
  nodes: Array<{
    nodeId: string;
    nodeType: string;
    status: import('./workflows').WorkflowNodeStatus;
    errorCode?: string;
    durationMs?: number;
    input: import('./workflows').WorkflowValue;
    output: import('./workflows').WorkflowValue;
  }>;
  nextCursor?: string;
}> =>
  request.get(
    `${endpoints.workflows()}/runs/${encodeURIComponent(runId)}/nodes${after ? `?after=${encodeURIComponent(after)}` : ''}`,
  );

export function getMCPDirectory(): Promise<t.MCPDirectoryResponse> {
  return request.get(endpoints.mcpDirectory());
}

export function updateMCPDirectoryCategory(
  serverId: string,
  data: t.MCPDirectoryUpdate,
): Promise<{ serverId: string; category: t.MCPDirectoryCategory }> {
  return request.patch(endpoints.mcpDirectoryCategory(serverId), data);
}

export const getIntegrations = (
  before?: string,
): Promise<import('./integrations').IntegrationOverview> =>
  request.get(endpoints.integrations(before));
export const getIntegrationEligibleAgents = (): Promise<{
  agents: import('./integrations').IntegrationAgentOption[];
}> => request.get(endpoints.integrationEligibleAgents());
export const createIntegration = (
  input: import('./integrations').IntegrationChannelInput,
): Promise<import('./integrations').IntegrationCredential> =>
  request.post(endpoints.integrations(), input);
export const configureIntegration = (
  id: string,
  input: import('./integrations').IntegrationChannelInput,
): Promise<import('./integrations').IntegrationCredential> =>
  request.patch(endpoints.integration(id), input);
export const changeIntegration = (
  id: string,
  action: 'enable' | 'disable' | 'rotate' | 'publish',
): Promise<{ channel: import('./integrations').IntegrationChannel; apiKey?: string }> =>
  request.post(`${endpoints.integration(id)}/${action}`, {});
export const getIntegrationSessions = (
  id: string,
  before?: string,
  externalUserId?: string,
): Promise<import('./integrations').IntegrationSessionPage> =>
  request.get(endpoints.integrationSessions(id, before, externalUserId));
export const deleteIntegrationSession = (id: string, sessionId: string): Promise<void> =>
  request.delete(`${endpoints.integration(id)}/sessions/${encodeURIComponent(sessionId)}`);

export const listAutomationTasks = (): Promise<import('./automations').AutomationTask[]> =>
  request.get(endpoints.automationTasks());

export const createAutomationTask = (
  input: import('./automations').AutomationInput,
): Promise<import('./automations').AutomationTask> => request.post(endpoints.automationTasks(), input);

export const setAutomationEnabled = (
  id: string,
  enabled: boolean,
): Promise<import('./automations').AutomationTask> =>
  request.patch(endpoints.automationTasks(id), { enabled });

export const deleteAutomationTask = (id: string): Promise<void> =>
  request.delete(endpoints.automationTasks(id));
