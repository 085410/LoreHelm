import type { TMCPToolContractSchema } from './mcpPermissions';

export const MAX_ASSISTANT_BUSINESS_SKILLS = 3;
export const MAX_SKILL_CAPABILITIES = 1;
export const MAX_CAPABILITY_MCP_SERVERS = 3;

export type TBusinessSkillOwnershipScope = 'PLATFORM' | 'TENANT';
export type TBusinessSkillStatus = 'ACTIVE' | 'DISABLED';
export type TBusinessSkillRevisionState = 'DRAFT' | 'PUBLISHED' | 'RETIRED';
export type TCapabilityQualifiers = Partial<Record<string, string[]>>;
export type TCapabilityQualifierDefinition = {
  key: string;
  name: string;
  description?: string;
  valueType: 'SET';
  match: 'ALL';
  values: Array<{ key: string; name: string }>;
};
export type TCapabilityRequirement = { key: string; qualifiers?: TCapabilityQualifiers };
export type TSkillCondition = {
  dimensionKey: string;
  values: string[];
};
export type TSkillResource = {
  resourceKey: string;
  name: string;
  conditions: TSkillCondition[];
  requiredCapabilities?: TCapabilityRequirement[];
  content: string;
  status: 'ACTIVE' | 'DISABLED';
};
export type TBusinessSkillRevision = {
  _id: string;
  skillId: string;
  revision: number;
  state: TBusinessSkillRevisionState;
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  toolMembers?: Array<{ mappingId: string; contractFingerprint: string }>;
  dimensionSnapshot?: Array<
    Pick<TContextDimensionCatalog, 'key' | 'name' | 'description' | 'values'>
  >;
  routingDescriptor: string;
  instructions: string;
  requiredCapabilities: TCapabilityRequirement[];
  resources: TSkillResource[];
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
};
export type TBusinessSkill = {
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  toolCount?: number;
  requiresManualUpdate?: boolean;
  available?: boolean;
  _id: string;
  key: string;
  name: string;
  description?: string;
  ownershipScope: TBusinessSkillOwnershipScope;
  tenantId?: string;
  createdBy?: string;
  status: TBusinessSkillStatus;
  draftRevisionId?: string;
  publishedRevisionId?: string;
  createdAt: string;
  updatedAt: string;
};
export type TBusinessSkillDetail = {
  publicationDrift?: {
    missingMappingIds: string[];
    changedMappingIds: string[];
    unpublishedTools: Array<{ capabilityKey: string; toolName: string }>;
  };
  skill: TBusinessSkill;
  draft?: TBusinessSkillRevision;
  published?: TBusinessSkillRevision;
};
export type TBusinessSkillDeleteResult = {
  id: string;
  deleted: true;
};
export type TBusinessSkillBindingSummary = {
  skillId: string;
  name?: string;
  status: 'ACTIVE' | 'DISABLED' | 'UNAVAILABLE';
};
export type TBusinessSkillInput = {
  key?: string;
  name?: string;
  description?: string;
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  routingDescriptor?: string;
  instructions?: string;
  requiredCapabilities?: TCapabilityRequirement[];
  resources?: TSkillResource[];
};
export type TCapabilityCatalogItem = {
  _id: string;
  key: string;
  name: string;
  description: string;
  ownershipScope: TBusinessSkillOwnershipScope;
  tenantId?: string;
  kind?: 'SEMANTIC' | 'TOOL_BUNDLE';
  qualifierDefinitions: TCapabilityQualifierDefinition[];
  status: 'ACTIVE' | 'DISABLED';
  version: number;
  canEdit?: boolean;
  legacyScopePending?: boolean;
  requiresManualUpdate?: boolean;
  available?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type TCapabilityToolContract = {
  providerName: string;
  providerDescription?: string;
  coverageDescription?: string;
  toolName: string;
  description?: string;
  inputSchema: TMCPToolContractSchema;
  outputSchema?: TMCPToolContractSchema;
  capturedAt?: string;
};
export type TCapabilityToolMapping = {
  _id: string;
  capabilityKey: string;
  ownershipScope: TBusinessSkillOwnershipScope;
  tenantId?: string;
  providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER';
  providerId: string;
  toolName: string;
  qualifiers: TCapabilityQualifiers;
  qualifierSource?: string;
  status: 'ACTIVE' | 'STALE' | 'DISABLED';
  contractSnapshot: TCapabilityToolContract;
  contractFingerprint: string;
  version: number;
  legacyScopePending?: boolean;
  createdAt: string;
  updatedAt: string;
};
export type TCapabilityToolOption = TCapabilityToolContract & {
  providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER';
  providerId: string;
  providerStatus: 'ACTIVE' | 'DISABLED';
  sourceType: 'TENANT' | 'PLATFORM_DISTRIBUTED' | 'PLATFORM';
  currentFingerprint: string;
  mappedCapabilityKeys: string[];
};
export type TCapabilityToolServiceOption = {
  providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER';
  providerId: string;
  providerName: string;
  providerDescription?: string;
  sourceType: 'TENANT' | 'PLATFORM_DISTRIBUTED' | 'PLATFORM';
  providerStatus: 'ACTIVE' | 'DISABLED';
  discoveryStatus: 'ready' | 'unavailable';
  authoringAvailable: boolean;
  toolCount: number;
};
export type TCapabilityInput = {
  kind?: 'SEMANTIC' | 'TOOL_BUNDLE';
  name: string;
  description: string;
  qualifierDefinitions?: TCapabilityQualifierDefinition[];
  version?: number;
  mapping?: TCapabilityMappingInput;
  mappings?: TCapabilityMappingInput[];
};
export type TCapabilityMappingInput = {
  providerKind: 'PLATFORM_CATALOG' | 'MCP_SERVER';
  providerId: string;
  toolName: string;
  qualifiers?: TCapabilityQualifiers;
  qualifierSource?: string;
  version?: number;
  expectedContractFingerprint?: string;
};

export type TContextDimensionStatus = 'ACTIVE' | 'DISABLED';
export type TContextDimensionValue = {
  key: string;
  name: string;
  status: TContextDimensionStatus;
};
export type TContextDimensionCatalog = {
  _id: string;
  ownershipScope: TBusinessSkillOwnershipScope;
  tenantId?: string;
  key: string;
  name: string;
  description?: string;
  valueType: 'ENUM';
  values: TContextDimensionValue[];
  status: TContextDimensionStatus;
  createdAt: string;
  updatedAt: string;
};
export type TContextDimensionInput = {
  key?: string;
  name?: string;
  description?: string;
  values?: Array<Omit<TContextDimensionValue, 'key'> & { key?: string }>;
};
