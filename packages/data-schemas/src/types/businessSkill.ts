import type { Document, Types } from 'mongoose';
import type {
  TCapabilityQualifierDefinition,
  TCapabilityQualifiers,
} from '@lorehelm/data-provider';

export const BusinessSkillOwnershipScopes = ['PLATFORM', 'TENANT'] as const;
export type BusinessSkillOwnershipScope = (typeof BusinessSkillOwnershipScopes)[number];
export const BusinessSkillStatuses = ['ACTIVE', 'DISABLED'] as const;
export type BusinessSkillStatus = (typeof BusinessSkillStatuses)[number];
export const BusinessSkillRevisionStates = ['DRAFT', 'PUBLISHED', 'RETIRED'] as const;
export type BusinessSkillRevisionState = (typeof BusinessSkillRevisionStates)[number];

export type CapabilityQualifierKey = string;
export type CapabilityQualifiers = TCapabilityQualifiers;
export type CapabilityQualifierDefinition = TCapabilityQualifierDefinition;

export type CapabilityRequirement = { key: string; qualifiers?: CapabilityQualifiers };
export type CapabilityProvision = CapabilityRequirement;

export type SkillCondition = {
  dimensionKey?: string;
  /** @deprecated Read compatibility for revisions created before M3.0-B.2. */
  type?: 'REGION';
  /** Values are any-of. V1 accepts exactly one condition per configured resource. */
  values: string[];
};

export type SkillResource = {
  /** Conditional supplemental instructions, not a general-purpose Skill file abstraction. */
  resourceKey: string;
  name: string;
  conditions?: SkillCondition[];
  /** @deprecated Read compatibility for revisions created before M3.0-B.1. */
  selectorType?: 'REGION';
  /** @deprecated Read compatibility for revisions created before M3.0-B.1. */
  selectorValues?: string[];
  requiredCapabilities?: CapabilityRequirement[];
  content: string;
  status: 'ACTIVE' | 'DISABLED';
};

export type BusinessSkill = {
  key: string;
  name: string;
  description?: string;
  ownershipScope: BusinessSkillOwnershipScope;
  tenantId?: string;
  status: BusinessSkillStatus;
  draftRevisionId?: Types.ObjectId;
  publishedRevisionId?: Types.ObjectId;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type IBusinessSkill = BusinessSkill & Document<Types.ObjectId>;

export type BusinessSkillRevision = {
  skillId: Types.ObjectId;
  revision: number;
  state: BusinessSkillRevisionState;
  role?: 'LEGACY' | 'DATA_ACCESS' | 'ANALYSIS';
  toolMembers?: Array<{ mappingId: string; contractFingerprint: string }>;
  dimensionSnapshot?: Array<
    Pick<ContextDimensionCatalog, 'key' | 'name' | 'description' | 'values'>
  >;
  routingDescriptor: string;
  instructions: string;
  requiredCapabilities: CapabilityRequirement[];
  resources: SkillResource[];
  createdBy: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  publishedBy?: Types.ObjectId;
  publishedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type IBusinessSkillRevision = BusinessSkillRevision & Document<Types.ObjectId>;

export type CapabilityCatalog = {
  key: string;
  name: string;
  description: string;
  ownershipScope: BusinessSkillOwnershipScope;
  tenantId?: string;
  kind?: 'SEMANTIC' | 'TOOL_BUNDLE';
  qualifierDefinitions: CapabilityQualifierDefinition[];
  status: 'ACTIVE' | 'DISABLED';
  createdBy: Types.ObjectId;
  personal?: boolean;
  updatedBy: Types.ObjectId;
  version: number;
  /** Legacy cleanup discriminator. */
  builtIn?: boolean;
  mappingWriteToken?: string;
  mappingWriteExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type ICapabilityCatalog = CapabilityCatalog & Document<Types.ObjectId>;

export const CapabilityToolMappingStatuses = ['ACTIVE', 'STALE', 'DISABLED'] as const;
export type CapabilityToolMappingStatus = (typeof CapabilityToolMappingStatuses)[number];
export const CapabilityToolProviderKinds = ['PLATFORM_CATALOG', 'MCP_SERVER'] as const;
export type CapabilityToolProviderKind = (typeof CapabilityToolProviderKinds)[number];

export type MCPToolContractSnapshot = {
  providerName: string;
  providerDescription?: string;
  coverageDescription?: string;
  toolName: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  capturedAt: Date;
};

export type CapabilityToolMapping = {
  capabilityKey: string;
  ownershipScope: BusinessSkillOwnershipScope;
  tenantId?: string;
  providerKind: CapabilityToolProviderKind;
  providerId: Types.ObjectId;
  toolName: string;
  qualifiers: CapabilityQualifiers;
  qualifierSource?: string;
  status: CapabilityToolMappingStatus;
  contractSnapshot: MCPToolContractSnapshot;
  contractFingerprint: string;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

export type ICapabilityToolMapping = CapabilityToolMapping & Document<Types.ObjectId>;

export const ContextDimensionOwnershipScopes = ['PLATFORM', 'TENANT'] as const;
export type ContextDimensionOwnershipScope = (typeof ContextDimensionOwnershipScopes)[number];
export const ContextDimensionStatuses = ['ACTIVE', 'DISABLED'] as const;
export type ContextDimensionStatus = (typeof ContextDimensionStatuses)[number];

export type ContextDimensionValue = {
  key: string;
  name: string;
  status: ContextDimensionStatus;
};

export type ContextDimensionCatalog = {
  /** Declares authoring vocabulary only; it does not contain runtime facts or authority. */
  ownershipScope: ContextDimensionOwnershipScope;
  tenantId?: string;
  key: string;
  name: string;
  description?: string;
  valueType: 'ENUM';
  values: ContextDimensionValue[];
  status: ContextDimensionStatus;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type IContextDimensionCatalog = ContextDimensionCatalog & Document<Types.ObjectId>;

export type SemanticScope = { type: string; values: string[] };
export type SemanticScopeDescriptor = {
  type: string;
  value: string;
  name: string;
  description?: string;
  aliases?: string[];
  contextDimensionKey?: string;
  contextValueKey?: string;
};
export type ToolCapabilityMapping = {
  toolName: string;
  capabilities: CapabilityProvision[];
  schemaFingerprint?: string;
  verifiedAt?: Date;
  status: 'ACTIVE' | 'STALE' | 'DISABLED';
};

export type MCPSemanticMetadata = {
  scopeDescription?: string;
  /** Explicit scope governance. Legacy records with non-empty scopes are treated as SCOPED. */
  scopeMode?: 'GLOBAL' | 'SCOPED';
  scopes: SemanticScope[];
  scopeDescriptors?: SemanticScopeDescriptor[];
  tools: ToolCapabilityMapping[];
};

/** Assistant configuration follows the Skill's published pointer. Revision pins belong to tasks. */
export type AgentSkillBinding = {
  skillId: Types.ObjectId;
  /** Legacy stored field, ignored when resolving new tasks; retained for reading old records. */
  revisionId?: Types.ObjectId;
};
