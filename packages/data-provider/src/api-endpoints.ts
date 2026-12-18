import type { StartupConfigContext } from './config';
import type { AssistantsEndpoint } from './schemas';
import type { TListTenantUsersParams, TSearchTenantUsersParams } from './types';
import { ResourceType } from './accessPermissions';
import * as q from './types/queries';

let BASE_URL = '';
if (
  typeof process === 'undefined' ||
  (process as typeof process & { browser?: boolean }).browser === true
) {
  // process is only available in node context, or process.browser is true in client-side code
  // This is to ensure that the BASE_URL is set correctly based on the <base>
  // element in the HTML document, if it exists.
  const baseEl = document.querySelector('base');
  BASE_URL = baseEl?.getAttribute('href') || '/';
}

if (BASE_URL && BASE_URL.endsWith('/')) {
  BASE_URL = BASE_URL.slice(0, -1);
}

export const apiBaseUrl = () => BASE_URL;

export const remoteKnowledge = (resource = '', params?: URLSearchParams): string =>
  `${BASE_URL}/api/remote-knowledge${resource ? `/${resource}` : ''}${params?.size ? `?${params}` : ''}`;

// Testing this buildQuery function
const buildQuery = (params: Record<string, unknown>): string => {
  const query = Object.entries(params)
    .filter(([, value]) => {
      if (Array.isArray(value)) {
        return value.length > 0;
      }
      return value !== undefined && value !== null && value !== '';
    })
    .map(([key, value]) => {
      if (Array.isArray(value)) {
        return value.map((v) => `${key}=${encodeURIComponent(v)}`).join('&');
      }
      return `${key}=${encodeURIComponent(String(value))}`;
    })
    .join('&');
  return query ? `?${query}` : '';
};

export const health = () => `${BASE_URL}/health`;
export const user = () => `${BASE_URL}/api/user`;

export const embeddingProfiles = () => `${BASE_URL}/api/embedding-profiles`;
export const sharedEmbeddingProfiles = () => `${embeddingProfiles()}/shared`;
export const platformEmbeddingProfiles = () => `${embeddingProfiles()}/platform`;
export const embeddingProfileDiscoverModels = () => `${embeddingProfiles()}/discover-models`;
export const sharedEmbeddingProfileDiscoverModels = () =>
  `${sharedEmbeddingProfiles()}/discover-models`;
export const platformEmbeddingProfileDiscoverModels = () =>
  `${platformEmbeddingProfiles()}/discover-models`;
export const embeddingProfile = (profileId: string) =>
  `${embeddingProfiles()}/${encodeURIComponent(profileId)}`;
export const sharedEmbeddingProfile = (profileId: string) =>
  `${sharedEmbeddingProfiles()}/${encodeURIComponent(profileId)}`;
export const platformEmbeddingProfile = (profileId: string) =>
  `${platformEmbeddingProfiles()}/${encodeURIComponent(profileId)}`;
export const embeddingProfileTest = (profileId: string) => `${embeddingProfile(profileId)}/test`;
export const sharedEmbeddingProfileTest = (profileId: string) =>
  `${sharedEmbeddingProfile(profileId)}/test`;
export const platformEmbeddingProfileTest = (profileId: string) =>
  `${platformEmbeddingProfile(profileId)}/test`;

export const knowledgeBases = () => `${BASE_URL}/api/knowledge-bases`;
export const knowledgeBaseManagement = () => `${knowledgeBases()}/management`;
export const sharedKnowledgeBases = () => `${knowledgeBases()}/shared`;
export const platformKnowledgeBases = () => `${knowledgeBases()}/platform`;
export const knowledgeBase = (knowledgeBaseId: string) =>
  `${knowledgeBases()}/${encodeURIComponent(knowledgeBaseId)}`;
export const sharedKnowledgeBase = (knowledgeBaseId: string) =>
  `${sharedKnowledgeBases()}/${encodeURIComponent(knowledgeBaseId)}`;
export const platformKnowledgeBase = (knowledgeBaseId: string) =>
  `${platformKnowledgeBases()}/${encodeURIComponent(knowledgeBaseId)}`;
export const knowledgeProcessingBase = (
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED',
  id: string,
) => {
  if (scope === 'PLATFORM_MANAGED') return platformKnowledgeBase(id);
  if (scope === 'TENANT_SHARED') return sharedKnowledgeBase(id);
  return knowledgeBase(id);
};
export const knowledgeBaseEmbeddingProfile = (
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED',
  id: string,
) => `${knowledgeProcessingBase(scope, id)}/embedding-profile`;
export const knowledgeBaseDocuments = (knowledgeBaseId: string) =>
  `${knowledgeBase(knowledgeBaseId)}/documents`;
export const knowledgeBaseDocumentPreview = (
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED',
  knowledgeBaseId: string,
  documentId: string,
) =>
  `${knowledgeProcessingBase(scope, knowledgeBaseId)}/documents/${encodeURIComponent(documentId)}/preview`;
export const knowledgeBaseDocument = (knowledgeBaseId: string, documentId: string) =>
  `${knowledgeBaseDocuments(knowledgeBaseId)}/${encodeURIComponent(documentId)}`;
export const knowledgeBaseDocumentReindex = (knowledgeBaseId: string, documentId: string) =>
  `${knowledgeBaseDocument(knowledgeBaseId, documentId)}/reindex`;
export const knowledgeBaseDocumentCancel = (
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED',
  knowledgeBaseId: string,
  documentId: string,
  runId: string,
) =>
  `${knowledgeProcessingBase(scope, knowledgeBaseId)}/documents/${encodeURIComponent(documentId)}/indexing/${encodeURIComponent(runId)}/cancel`;
export const knowledgeBaseReindex = (knowledgeBaseId: string) =>
  `${knowledgeBase(knowledgeBaseId)}/reindex`;
export const knowledgeBaseSearch = (knowledgeBaseId: string) =>
  `${knowledgeBase(knowledgeBaseId)}/search`;
export const sharedKnowledgeBaseDocuments = (knowledgeBaseId: string) =>
  `${sharedKnowledgeBase(knowledgeBaseId)}/documents`;
export const sharedKnowledgeBaseDocument = (knowledgeBaseId: string, documentId: string) =>
  `${sharedKnowledgeBaseDocuments(knowledgeBaseId)}/${encodeURIComponent(documentId)}`;
export const sharedKnowledgeBaseDocumentReindex = (knowledgeBaseId: string, documentId: string) =>
  `${sharedKnowledgeBaseDocument(knowledgeBaseId, documentId)}/reindex`;
export const sharedKnowledgeBaseReindex = (knowledgeBaseId: string) =>
  `${sharedKnowledgeBase(knowledgeBaseId)}/reindex`;
export const sharedKnowledgeBaseSearch = (knowledgeBaseId: string) =>
  `${sharedKnowledgeBase(knowledgeBaseId)}/search`;
export const sharedKnowledgeBaseAccess = (knowledgeBaseId: string, userId?: string) =>
  `${sharedKnowledgeBase(knowledgeBaseId)}/access${userId ? `/${encodeURIComponent(userId)}` : ''}`;
export const platformKnowledgeBaseDocuments = (knowledgeBaseId: string) =>
  `${platformKnowledgeBase(knowledgeBaseId)}/documents`;
export const platformKnowledgeBaseDocument = (knowledgeBaseId: string, documentId: string) =>
  `${platformKnowledgeBaseDocuments(knowledgeBaseId)}/${encodeURIComponent(documentId)}`;
export const platformKnowledgeBaseDocumentReindex = (knowledgeBaseId: string, documentId: string) =>
  `${platformKnowledgeBaseDocument(knowledgeBaseId, documentId)}/reindex`;
export const platformKnowledgeBaseReindex = (knowledgeBaseId: string) =>
  `${platformKnowledgeBase(knowledgeBaseId)}/reindex`;
export const platformKnowledgeBaseSearch = (knowledgeBaseId: string) =>
  `${platformKnowledgeBase(knowledgeBaseId)}/search`;

export const adminKnowledgeCatalogs = () => `${BASE_URL}/api/admin/knowledge-catalog`;
export const modelServices = () => `${BASE_URL}/api/model-services`;
export const modelService = (providerId: string) =>
  `${modelServices()}/${encodeURIComponent(providerId)}`;
export const modelServiceApiKey = (providerId: string) => `${modelService(providerId)}/api-key`;
export const testModelService = (providerId: string) => `${modelService(providerId)}/test`;
export const discoverModelService = (providerId: string) => `${modelService(providerId)}/models`;
export const modelServiceManualModels = (providerId: string) =>
  `${modelService(providerId)}/manual-models`;
export const retryAdminKnowledgeCatalog = (catalogId: string) =>
  `${adminKnowledgeCatalogs()}/${encodeURIComponent(catalogId)}/retry`;
export const syncAdminKnowledgeCatalogTenant = (catalogId: string, tenantId: string) =>
  `${adminKnowledgeCatalogs()}/${encodeURIComponent(catalogId)}/tenants/${encodeURIComponent(tenantId)}/sync`;

export const currentTenant = () => `${BASE_URL}/api/tenant/current`;

export const adminTenants = () => `${BASE_URL}/api/admin/tenants`;

export const adminTenant = (tenantId: string) => `${adminTenants()}/${encodeURIComponent(tenantId)}`;
export const adminTenantProfile = (tenantId: string) => `${adminTenant(tenantId)}/profile`;

export const adminTenantStatus = (tenantId: string) =>
  `${adminTenant(tenantId)}/status`;

export const adminTenantInitialAdmin = (tenantId: string) =>
  `${adminTenants()}/${encodeURIComponent(tenantId)}/initial-admin`;

export const adminTenantLorePier = (tenantId: string) =>
  `${adminTenants()}/${encodeURIComponent(tenantId)}/lorepier`;

export const adminTenantLorePierMembers = (tenantId: string, q: string) =>
  `${adminTenantLorePier(tenantId)}/members${buildQuery({ q })}`;

export const adminUsers = (params: TListTenantUsersParams = {}) =>
  `${BASE_URL}/api/admin/users${buildQuery(params)}`;

export const adminUserSearch = (params: TSearchTenantUsersParams) =>
  `${BASE_URL}/api/admin/users/search${buildQuery(params)}`;

export const adminUserRole = (userId: string) =>
  `${BASE_URL}/api/admin/users/${encodeURIComponent(userId)}/role`;

export const adminRoleLabels = () => `${BASE_URL}/api/admin/role-labels`;
export const adminRoleLabel = (labelId: string) =>
  `${adminRoleLabels()}/${encodeURIComponent(labelId)}`;
export const adminRoleLabelMembers = (
  labelId: string,
  params: { q?: string; limit?: number; offset?: number } = {},
) => `${adminRoleLabel(labelId)}/members${buildQuery(params)}`;
export const adminRoleLabelMember = (userId: string) =>
  `${adminRoleLabels()}/members/${encodeURIComponent(userId)}`;

export const adminUser = (userId: string) => `${adminUsers()}/${encodeURIComponent(userId)}`;
export const adminUserLifecycle = (userId: string) => `${adminUser(userId)}/lifecycle`;

export const adminMCPPermissionServers = () => `${BASE_URL}/api/admin/mcp-permissions/servers`;
export const adminMCPServerLifecycle = (serverId: string) =>
  `${adminMCPPermissionServers()}/${encodeURIComponent(serverId)}/lifecycle`;

export const mcpEnablement = () => `${BASE_URL}/api/mcp/enablement`;
export const mcpManagement = () => `${BASE_URL}/api/mcp/management`;
export const mcpServerEnablement = (serverId: string) =>
  `${mcpEnablement()}/${encodeURIComponent(serverId)}`;
export const mcpNetworkAccessCheck = () => `${BASE_URL}/api/mcp/network-access/check`;

export const adminMCPProductCatalogs = () => `${BASE_URL}/api/admin/mcp-products/catalogs`;
export const adminMCPProductCatalogNetworkAccessCheck = () =>
  `${adminMCPProductCatalogs()}/network-access/check`;
export const adminMCPProductCatalog = (catalogId: string) =>
  `${adminMCPProductCatalogs()}/${encodeURIComponent(catalogId)}`;
export const adminMCPProductCatalogSecret = (catalogId: string) =>
  `${adminMCPProductCatalog(catalogId)}/reveal-secret`;
export const adminMCPProductCatalogConnectionTest = (catalogId: string) =>
  `${adminMCPProductCatalog(catalogId)}/test-connection`;
export const adminMCPProductDistribution = (catalogId: string) =>
  `${adminMCPProductCatalog(catalogId)}/distribution`;
export const adminMCPProductEntitlement = (catalogId: string, tenantId: string) =>
  `${adminMCPProductCatalog(catalogId)}/entitlements/${encodeURIComponent(tenantId)}`;
export const adminTenantMCPServerSecret = (serverId: string) =>
  `${BASE_URL}/api/admin/mcp-permissions/servers/${encodeURIComponent(serverId)}/reveal-secret`;

export const adminAgentProductCatalogs = () => `${BASE_URL}/api/admin/agent-products/catalogs`;
export const adminAgentProductMCPInventory = () =>
  `${BASE_URL}/api/admin/agent-products/mcp-inventory`;
export const adminAgentProductCatalog = (catalogId: string) =>
  `${adminAgentProductCatalogs()}/${encodeURIComponent(catalogId)}`;
export const adminAgentProductStart = (catalogId: string) =>
  `${adminAgentProductCatalog(catalogId)}/start`;
export const adminAgentProductDistribution = (catalogId: string) =>
  `${adminAgentProductCatalog(catalogId)}/distribution`;
export const adminAgentProductEntitlement = (catalogId: string, tenantId: string) =>
  `${adminAgentProductCatalog(catalogId)}/entitlements/${encodeURIComponent(tenantId)}`;
export const adminAgentProductRepublish = (catalogId: string, tenantId: string) =>
  `${adminAgentProductEntitlement(catalogId, tenantId)}/republish`;

export const adminAgentInventory = () => `${BASE_URL}/api/admin/agent-inventory`;
export const businessSkills = () => `${BASE_URL}/api/business-skills`;
export const businessSkill = (id: string) => `${businessSkills()}/${encodeURIComponent(id)}`;
export const businessSkillBindings = () => `${businessSkills()}/bindings`;
export const businessSkillCapabilities = () => `${businessSkills()}/capabilities`;
export const businessSkillCapability = (id: string) =>
  `${businessSkillCapabilities()}/${encodeURIComponent(id)}`;
export const businessSkillCapabilityStatus = (id: string) =>
  `${businessSkillCapability(id)}/status`;
export const businessSkillCapabilityUsage = (id: string) => `${businessSkillCapability(id)}/usage`;
export const businessSkillCapabilityMappings = (key: string) =>
  `${businessSkillCapabilities()}/${encodeURIComponent(key)}/mappings`;
export const businessSkillCapabilityMapping = (id: string) =>
  `${businessSkills()}/capability-mappings/${encodeURIComponent(id)}`;
export const businessSkillCapabilityTools = () => `${businessSkills()}/capability-tools`;
export const businessSkillCapabilityToolsSync = () => `${businessSkillCapabilityTools()}/sync`;
export const businessSkillManagement = () => `${businessSkills()}/management`;
export const businessSkillContextDimensions = () => `${businessSkills()}/context-dimensions`;
export const businessSkillContextDimension = (id: string) =>
  `${businessSkillContextDimensions()}/${encodeURIComponent(id)}`;
export const disableBusinessSkillContextDimension = (id: string) =>
  `${businessSkillContextDimension(id)}/disable`;
export const publishBusinessSkill = (id: string) => `${businessSkill(id)}/publish`;
export const disableBusinessSkill = (id: string) => `${businessSkill(id)}/disable`;
export const enableBusinessSkill = (id: string) => `${businessSkill(id)}/enable`;
export const discardBusinessSkillDraft = (id: string) => `${businessSkill(id)}/draft`;
export const agentManagement = () => `${BASE_URL}/api/agents/management`;
export const agentKnowledgeBases = (agentId: string) =>
  `${BASE_URL}/api/agents/${encodeURIComponent(agentId)}/knowledge-bases`;
export const agentEvents = () => `${BASE_URL}/api/agents/events`;

export const adminMCPNetworkPolicies = () => `${BASE_URL}/api/admin/mcp-network-policies`;
export const adminMCPNetworkPolicy = (policyId: string) =>
  `${adminMCPNetworkPolicies()}/${encodeURIComponent(policyId)}`;
export const adminMCPNetworkPolicyTenants = () => `${adminMCPNetworkPolicies()}/tenants`;

export const adminMCPPermissionState = (
  serverId: string,
  principalType: string,
  principalId: string,
) =>
  `${adminMCPPermissionServers()}/${encodeURIComponent(serverId)}/permissions${buildQuery({
    principalType,
    principalId,
  })}`;

export const adminMCPPermissionMembers = (serverId: string) =>
  `${adminMCPPermissionServers()}/${encodeURIComponent(serverId)}/members`;

export const adminMCPPermissionLabelMembers = (serverId: string) =>
  `${adminMCPPermissionServers()}/${encodeURIComponent(serverId)}/permission-members`;

export const balance = () => `${BASE_URL}/api/balance`;

export const userPlugins = () => `${BASE_URL}/api/user/plugins`;

export const deleteUser = () => `${BASE_URL}/api/user/delete`;

const messagesRoot = `${BASE_URL}/api/messages`;

export const messages = (params: q.MessagesListParams) => {
  const { conversationId, messageId, ...rest } = params;

  if (conversationId && messageId) {
    return `${messagesRoot}/${conversationId}/${messageId}`;
  }

  if (conversationId) {
    return `${messagesRoot}/${conversationId}`;
  }

  return `${messagesRoot}${buildQuery(rest)}`;
};

export const messagesArtifacts = (messageId: string) => `${messagesRoot}/artifact/${messageId}`;

export const messagesBranch = () => `${messagesRoot}/branch`;

const shareRoot = `${BASE_URL}/api/share`;
export const shareMessages = (shareId: string) => `${shareRoot}/${shareId}`;
export const sharedStartupConfig = (shareId: string) => `${shareMessages(shareId)}/config`;
export const getSharedLink = (conversationId: string) => `${shareRoot}/link/${conversationId}`;
export const getSharedLinks = (
  pageSize: number,
  sortBy: 'title' | 'createdAt',
  sortDirection: 'asc' | 'desc',
  search?: string,
  cursor?: string,
) =>
  `${shareRoot}?pageSize=${pageSize}&sortBy=${sortBy}&sortDirection=${sortDirection}${
    search ? `&search=${search}` : ''
  }${cursor ? `&cursor=${cursor}` : ''}`;
export const createSharedLink = (conversationId: string) => `${shareRoot}/${conversationId}`;
export const updateSharedLink = (shareId: string) => `${shareRoot}/${shareId}`;
/** Share-scoped file routes: serve snapshotted files via shared-link permission. */
export const sharedFile = (shareId: string, fileId: string) =>
  `${shareRoot}/${shareId}/files/${encodeURIComponent(fileId)}`;
export const sharedFileDownload = (shareId: string, fileId: string) =>
  `${sharedFile(shareId, fileId)}/download`;
export const sharedFilePreview = (shareId: string, fileId: string) =>
  `${sharedFile(shareId, fileId)}/preview`;

const keysEndpoint = `${BASE_URL}/api/keys`;

export const keys = () => keysEndpoint;

export const userKeyQuery = (name: string) => `${keysEndpoint}?name=${name}`;

export const revokeUserKey = (name: string) => `${keysEndpoint}/${name}`;

export const revokeAllUserKeys = () => `${keysEndpoint}?all=true`;

const apiKeysEndpoint = `${BASE_URL}/api/api-keys`;

export const apiKeys = () => apiKeysEndpoint;

export const apiKeyById = (id: string) => `${apiKeysEndpoint}/${id}`;

export const conversationsRoot = `${BASE_URL}/api/convos`;

export const conversations = (params: q.ConversationListParams) => {
  return `${conversationsRoot}${buildQuery(params)}`;
};

export const conversationById = (id: string) => `${conversationsRoot}/${id}`;
export const conversationPdf = (id: string) => `${conversationsRoot}/${encodeURIComponent(id)}/pdf`;

export const genTitle = (conversationId: string) =>
  `${conversationsRoot}/gen_title/${encodeURIComponent(conversationId)}`;

export const updateConversation = () => `${conversationsRoot}/update`;

export const archiveConversation = () => `${conversationsRoot}/archive`;
export const pinConversation = () => `${conversationsRoot}/pin`;

export const deleteConversation = () => `${conversationsRoot}`;

export const deleteAllConversation = () => `${conversationsRoot}/all`;

export const importConversation = () => `${conversationsRoot}/import`;

export const forkConversation = () => `${conversationsRoot}/fork`;

export const duplicateConversation = () => `${conversationsRoot}/duplicate`;

export const projectsRoot = `${BASE_URL}/api/projects`;

export const projects = (params: q.ProjectListParams = {}) => {
  return `${projectsRoot}${buildQuery(params)}`;
};

export const projectById = (id: string) => `${projectsRoot}/${encodeURIComponent(id)}`;

export const projectConversation = (conversationId: string) =>
  `${projectsRoot}/conversations/${encodeURIComponent(conversationId)}`;

export const search = (q: string, cursor?: string | null) =>
  `${BASE_URL}/api/search?q=${q}${cursor ? `&cursor=${cursor}` : ''}`;

export const searchEnabled = () => `${BASE_URL}/api/search/enable`;

export const presets = () => `${BASE_URL}/api/presets`;

export const deletePreset = () => `${BASE_URL}/api/presets/delete`;

export const aiEndpoints = () => `${BASE_URL}/api/endpoints`;

export const tokenConfig = () => `${BASE_URL}/api/endpoints/token-config`;

export const contextProjection = () => `${BASE_URL}/api/endpoints/context-projection`;

export const models = () => `${BASE_URL}/api/models`;

export const tokenizer = () => `${BASE_URL}/api/tokenizer`;

export const login = () => `${BASE_URL}/api/auth/login`;

export const loginCaptcha = () => `${BASE_URL}/api/auth/login/captcha`;

export const logout = () => `${BASE_URL}/api/auth/logout`;

export const register = () => `${BASE_URL}/api/auth/register`;

export const loginFacebook = () => `${BASE_URL}/api/auth/facebook`;

export const loginGoogle = () => `${BASE_URL}/api/auth/google`;

export const refreshToken = (retry?: boolean) =>
  `${BASE_URL}/api/auth/refresh${retry === true ? '?retry=true' : ''}`;

export const requestPasswordReset = () => `${BASE_URL}/api/auth/requestPasswordReset`;

export const resetPassword = () => `${BASE_URL}/api/auth/resetPassword`;
export const changePassword = () => `${BASE_URL}/api/user/settings/password`;

export const verifyEmail = () => `${BASE_URL}/api/user/verify`;

// Auth page URLs (for client-side navigation and redirects)
export const loginPage = () => `${BASE_URL}/login`;
export const registerPage = () => `${BASE_URL}/register`;

const REDIRECT_PARAM = 'redirect_to';
const LOGIN_PATH_RE = /(?:^|\/)login(?:\/|$)/;

/**
 * Builds a `/login?redirect_to=...` URL from the given or current location.
 * Returns plain `/login` (no param) when already on a login route to prevent recursive nesting.
 */
export function buildLoginRedirectUrl(pathname?: string, search?: string, hash?: string): string {
  const p = pathname ?? window.location.pathname;
  if (LOGIN_PATH_RE.test(p)) {
    return '/login';
  }
  const s = search ?? window.location.search;
  const h = hash ?? window.location.hash;

  const stripped =
    BASE_URL && (p === BASE_URL || p.startsWith(BASE_URL + '/'))
      ? p.slice(BASE_URL.length) || '/'
      : p;
  const currentPath = `${stripped}${s}${h}`;
  if (!currentPath || currentPath === '/') {
    return '/login';
  }
  return `/login?${REDIRECT_PARAM}=${encodeURIComponent(currentPath)}`;
}

export const resendVerificationEmail = () => `${BASE_URL}/api/user/verify/resend`;

export const plugins = () => `${BASE_URL}/api/plugins`;

export const mcpReinitialize = (serverName: string) =>
  `${BASE_URL}/api/mcp/${serverName}/reinitialize`;
export const mcpEvents = () => `${BASE_URL}/api/mcp/events`;
export const mcpConnectionStatus = () => `${BASE_URL}/api/mcp/connection/status`;
export const mcpServerConnectionStatus = (serverName: string) =>
  `${BASE_URL}/api/mcp/connection/status/${serverName}`;
export const mcpAuthValues = (serverName: string) => {
  return `${BASE_URL}/api/mcp/${serverName}/auth-values`;
};

export const cancelMCPOAuth = (serverName: string) => {
  return `${BASE_URL}/api/mcp/oauth/cancel/${serverName}`;
};

export const mcpOAuthBind = (serverName: string) => `${BASE_URL}/api/mcp/${serverName}/oauth/bind`;

export const actionOAuthBind = (actionId: string) =>
  `${BASE_URL}/api/actions/${actionId}/oauth/bind`;

export const config = (context?: StartupConfigContext) =>
  `${BASE_URL}/api/config${buildQuery({ context })}`;

export const prompts = () => `${BASE_URL}/api/prompts`;

export const addPromptToGroup = (groupId: string) =>
  `${BASE_URL}/api/prompts/groups/${groupId}/prompts`;

export const assistants = ({
  path = '',
  options,
  version,
  endpoint,
  isAvatar,
}: {
  path?: string;
  options?: object;
  endpoint?: AssistantsEndpoint;
  version: number | string;
  isAvatar?: boolean;
}) => {
  let url = isAvatar === true ? `${images()}/assistants` : `${BASE_URL}/api/assistants/v${version}`;

  if (path && path !== '') {
    url += `/${path}`;
  }

  if (endpoint) {
    options = {
      ...(options ?? {}),
      endpoint,
    };
  }

  if (options && Object.keys(options).length > 0) {
    const queryParams = new URLSearchParams(options as Record<string, string>).toString();
    url += `?${queryParams}`;
  }

  return url;
};

export const agents = ({ path = '', options }: { path?: string; options?: object }) => {
  let url = `${BASE_URL}/api/agents`;

  if (path && path !== '') {
    url += `/${path}`;
  }

  if (options && Object.keys(options).length > 0) {
    const queryParams = new URLSearchParams(options as Record<string, string>).toString();
    url += `?${queryParams}`;
  }

  return url;
};

export const activeJobs = () => `${BASE_URL}/api/agents/chat/active`;

export const mcp = {
  tools: `${BASE_URL}/api/mcp/tools`,
  servers: `${BASE_URL}/api/mcp/servers`,
};

export const mcpServer = (serverName: string) => `${BASE_URL}/api/mcp/servers/${serverName}`;

export const revertAgentVersion = (agent_id: string) => `${agents({ path: `${agent_id}/revert` })}`;

export const files = () => `${BASE_URL}/api/files`;
export const fileUpload = () => `${BASE_URL}/api/files`;
export const fileDelete = () => `${BASE_URL}/api/files`;
export const fileDownload = (userId: string, fileId: string) =>
  `${BASE_URL}/api/files/download/${userId}/${fileId}`;
/* Deferred-preview lifecycle endpoint. Returns
 * `{ status, text?, textFormat?, previewError? }` so the frontend can
 * poll while background HTML extraction is in flight. See PR #12957. */
export const filePreview = (fileId: string) =>
  `${BASE_URL}/api/files/${encodeURIComponent(fileId)}/preview`;
export const fileConfig = () => `${BASE_URL}/api/files/config`;
export const agentFiles = (agentId: string) => `${BASE_URL}/api/files/agent/${agentId}`;

export const images = () => `${files()}/images`;

export const avatar = () => `${images()}/avatar`;
export const agentAvatarAsset = () => `${images()}/agent-avatar`;

export const speech = () => `${files()}/speech`;

export const speechToText = () => `${speech()}/stt`;

export const textToSpeech = () => `${speech()}/tts`;

export const textToSpeechManual = () => `${textToSpeech()}/manual`;

export const textToSpeechVoices = () => `${textToSpeech()}/voices`;

export const getCustomConfigSpeech = () => `${speech()}/config/get`;

export const getPromptGroup = (_id: string) => `${prompts()}/groups/${_id}`;

export const getPromptGroupsWithFilters = (filter: object) => {
  let url = `${prompts()}/groups`;
  // Filter out undefined/null values
  const cleanedFilter = Object.entries(filter).reduce(
    (acc, [key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        acc[key] = value;
      }
      return acc;
    },
    {} as Record<string, string>,
  );

  if (Object.keys(cleanedFilter).length > 0) {
    const queryParams = new URLSearchParams(cleanedFilter).toString();
    url += `?${queryParams}`;
  }
  return url;
};

export const getPromptsWithFilters = (filter: object) => {
  let url = prompts();
  if (Object.keys(filter).length > 0) {
    const queryParams = new URLSearchParams(filter as Record<string, string>).toString();
    url += `?${queryParams}`;
  }
  return url;
};

export const getPrompt = (_id: string) => `${prompts()}/${_id}`;

export const getRandomPrompts = (limit: number, skip: number) =>
  `${prompts()}/random?limit=${limit}&skip=${skip}`;

export const postPrompt = prompts;

export const updatePromptGroup = getPromptGroup;

export const recordPromptGroupUsage = (groupId: string) => `${prompts()}/groups/${groupId}/use`;

export const updatePromptLabels = (_id: string) => `${getPrompt(_id)}/labels`;

export const updatePromptTag = (_id: string) => `${getPrompt(_id)}/tags/production`;

export const deletePromptGroup = getPromptGroup;

export const deletePrompt = ({ _id, groupId }: { _id: string; groupId: string }) => {
  return `${prompts()}/${_id}?groupId=${groupId}`;
};

export const getCategories = () => `${BASE_URL}/api/categories`;

export const getAllPromptGroups = () => `${prompts()}/all`;

/* Skills */
export const skills = () => `${BASE_URL}/api/skills`;
export const importSkill = () => `${skills()}/import`;

export const getSkill = (id: string) => `${skills()}/${encodeURIComponent(id)}`;

export const listSkillsWithFilters = (
  filter: Record<string, string | number | undefined | null>,
) => {
  const cleaned = Object.entries(filter).reduce(
    (acc, [key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        acc[key] = String(value);
      }
      return acc;
    },
    {} as Record<string, string>,
  );
  const query =
    Object.keys(cleaned).length > 0 ? `?${new URLSearchParams(cleaned).toString()}` : '';
  return `${skills()}${query}`;
};

export const skillFiles = (id: string) => `${getSkill(id)}/files`;

export const skillFile = (id: string, relativePath: string) =>
  `${skillFiles(id)}/${encodeURIComponent(relativePath)}`;

export const adminSkillsSync = () => `${BASE_URL}/api/admin/skills/sync`;
export const adminSkillsSyncStatus = () => `${adminSkillsSync()}/status`;
export const adminSkillsSyncRun = () => `${adminSkillsSync()}/run`;
export const adminSkillsSyncCredential = (credentialKey: string) =>
  `${adminSkillsSync()}/credentials/${encodeURIComponent(credentialKey)}`;

/**
 * Skill filesystem tree (phase 2). URL shape mirrors the original UI PR so
 * the tree hooks keep their call surface. `path` is pre-encoded by the
 * caller (e.g. `${nodeId}/content`).
 */
export const skillTree = ({ skillId, path = '' }: { skillId: string; path?: string }) => {
  let url = `${BASE_URL}/api/skills/${encodeURIComponent(skillId)}/tree`;
  if (path) {
    url += `/${path}`;
  }
  return url;
};

/* Skill active states (per-user overrides) */
export const skillStates = () => `${BASE_URL}/api/user/settings/skills/active`;

/* Roles */
export const roles = () => `${BASE_URL}/api/roles`;
export const adminRoles = () => `${BASE_URL}/api/admin/roles`;
export const getRole = (roleName: string) => `${roles()}/${encodeURIComponent(roleName)}`;
export const updatePromptPermissions = (roleName: string) => `${getRole(roleName)}/prompts`;
export const updateMemoryPermissions = (roleName: string) => `${getRole(roleName)}/memories`;
export const updateAgentPermissions = (roleName: string) => `${getRole(roleName)}/agents`;
export const updatePeoplePickerPermissions = (roleName: string) =>
  `${getRole(roleName)}/people-picker`;
export const updateMCPServersPermissions = (roleName: string) => `${getRole(roleName)}/mcp-servers`;
export const updateRemoteAgentsPermissions = (roleName: string) =>
  `${getRole(roleName)}/remote-agents`;

export const updateMarketplacePermissions = (roleName: string) =>
  `${getRole(roleName)}/marketplace`;
export const updateSkillPermissions = (roleName: string) => `${getRole(roleName)}/skills`;

/* Conversation Tags */
export const conversationTags = (tag?: string) =>
  `${BASE_URL}/api/tags${tag != null && tag ? `/${encodeURIComponent(tag)}` : ''}`;

export const conversationTagsList = (pageNumber: string, sort?: string, order?: string) =>
  `${conversationTags()}/list?pageNumber=${pageNumber}${sort ? `&sort=${sort}` : ''}${
    order ? `&order=${order}` : ''
  }`;

export const addTagToConversation = (conversationId: string) =>
  `${conversationTags()}/convo/${conversationId}`;

export const userTerms = () => `${BASE_URL}/api/user/terms`;
export const acceptUserTerms = () => `${BASE_URL}/api/user/terms/accept`;
export const banner = () => `${BASE_URL}/api/banner`;

// Message Feedback
export const feedback = (conversationId: string, messageId: string) =>
  `${BASE_URL}/api/messages/${conversationId}/${messageId}/feedback`;

// Two-Factor Endpoints
export const enableTwoFactor = () => `${BASE_URL}/api/auth/2fa/enable`;
export const verifyTwoFactor = () => `${BASE_URL}/api/auth/2fa/verify`;
export const confirmTwoFactor = () => `${BASE_URL}/api/auth/2fa/confirm`;
export const disableTwoFactor = () => `${BASE_URL}/api/auth/2fa/disable`;
export const regenerateBackupCodes = () => `${BASE_URL}/api/auth/2fa/backup/regenerate`;
export const verifyTwoFactorTemp = () => `${BASE_URL}/api/auth/2fa/verify-temp`;

/* Memories */
export const memories = () => `${BASE_URL}/api/memories`;
export const memory = (key: string) => `${memories()}/${encodeURIComponent(key)}`;
export const memoryPreferences = () => `${memories()}/preferences`;

export const searchPrincipals = (params: q.PrincipalSearchParams) => {
  const { q: query, limit, types } = params;
  let url = `${BASE_URL}/api/permissions/search-principals?q=${encodeURIComponent(query)}`;

  if (limit !== undefined) {
    url += `&limit=${limit}`;
  }

  if (types && types.length > 0) {
    url += `&types=${types.join(',')}`;
  }

  return url;
};

export const getAccessRoles = (resourceType: ResourceType) =>
  `${BASE_URL}/api/permissions/${resourceType}/roles`;

export const getResourcePermissions = (resourceType: ResourceType, resourceId: string) =>
  `${BASE_URL}/api/permissions/${resourceType}/${resourceId}`;

export const updateResourcePermissions = (resourceType: ResourceType, resourceId: string) =>
  `${BASE_URL}/api/permissions/${resourceType}/${resourceId}`;

export const getEffectivePermissions = (resourceType: ResourceType, resourceId: string) =>
  `${BASE_URL}/api/permissions/${resourceType}/${resourceId}/effective`;

export const getAllEffectivePermissions = (resourceType: ResourceType) =>
  `${BASE_URL}/api/permissions/${resourceType}/effective/all`;

// SharePoint Graph API Token
export const graphToken = (scopes: string) =>
  `${BASE_URL}/api/auth/graph-token?scopes=${encodeURIComponent(scopes)}`;
export const mcpSemantics = (scope: 'PLATFORM' | 'TENANT', id: string): string =>
  `${apiBaseUrl()}/api/${scope === 'PLATFORM' ? 'admin/mcp-products/catalogs' : 'mcp/servers'}/${encodeURIComponent(id)}/semantics`;

export const tenantMCPConnectionTest = (serverId: string) =>
  `${BASE_URL}/api/mcp/servers/${encodeURIComponent(serverId)}/test-connection`;

export const resultTablePage = (
  conversationId: string,
  messageId: string,
  id: string,
  offset: number,
  pageSize: number,
) =>
  `${messagesRoot}/${encodeURIComponent(conversationId)}/${encodeURIComponent(messageId)}/tables/${encodeURIComponent(id)}?offset=${offset}&pageSize=${pageSize}`;

export const pluginHub = (path = '') => `${BASE_URL}/api/plugin-hub${path}`;

export const cloudMCP = (path = '') => `${apiBaseUrl()}/api/cloud-mcp${path}`;

export const workflows = () => `${apiBaseUrl()}/api/workflows`;
export const workflowDomains = (scope: 'TENANT' | 'PLATFORM') =>
  `${workflows()}/domains?scope=${scope}`;
export const workflowDomain = (skillId: string, scope: 'TENANT' | 'PLATFORM') =>
  `${workflows()}/domains/${encodeURIComponent(skillId)}?scope=${scope}`;
export const workflow = (id: string) => `${workflows()}/${encodeURIComponent(id)}`;
export const workflowVersions = (id: string) => `${workflow(id)}/versions`;
export const workflowBinding = (assistantId: string) =>
  `${workflows()}/agents/${encodeURIComponent(assistantId)}/binding`;
export const workflowRuns = (workflowId: string) =>
  `${workflows()}/runs?workflowId=${encodeURIComponent(workflowId)}`;
export const workflowChatWait = (assistantId: string, conversationId: string) =>
  `${workflows()}/agents/${encodeURIComponent(assistantId)}/chat/${encodeURIComponent(conversationId)}/waiting`;
export const workflowRun = (runId: string) => `${workflows()}/runs/${encodeURIComponent(runId)}`;
export const workflowEvents = (runId: string, after = 0, limit = 50) =>
  `${workflowRun(runId)}/events?after=${after}&limit=${limit}`;

export const mcpDirectory = () => `${BASE_URL}/api/mcp/directory`;
export const mcpDirectoryCategory = (serverId: string) =>
  `${mcpDirectory()}/${encodeURIComponent(serverId)}/category`;

export const integrations = (before?: string) =>
  `${BASE_URL}/api/integrations${before ? `?before=${encodeURIComponent(before)}` : ''}`;
export const integration = (id: string) => `${integrations()}/${encodeURIComponent(id)}`;
export const integrationEligibleAgents = () => `${integrations()}/eligible-agents`;
export const integrationSessions = (id: string, before?: string, externalUserId?: string) => {
  const query = new URLSearchParams();
  if (before) query.set('before', before);
  if (externalUserId) query.set('externalUserId', externalUserId);
  return `${integration(id)}/sessions${query.size ? `?${query}` : ''}`;
};

export const automationTasks = (id?: string) =>
  `${BASE_URL}/api/automations${id ? '/' + encodeURIComponent(id) : ''}`;
