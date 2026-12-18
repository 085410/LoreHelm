export type AssistantContractDiffKind =
  | 'DOCUMENTATION'
  | 'OPTIONAL_INPUT_ADDED'
  | 'OUTPUT_FIELD_ADDED'
  | 'REQUIRED_INPUT_ADDED'
  | 'INPUT_FIELD_REMOVED'
  | 'OUTPUT_FIELD_REMOVED'
  | 'TYPE_CHANGED'
  | 'REQUIRED_TIGHTENED'
  | 'TOOL_MISSING'
  | 'UNKNOWN';

export type AssistantToolContractIssue = {
  providerName: string;
  toolName: string;
  reason: 'FINGERPRINT_MISMATCH' | 'STALE';
  compatible: boolean;
  diffs: Array<{
    kind: AssistantContractDiffKind;
    path: string;
    breaking: boolean;
    before?: string;
    after?: string;
  }>;
};

export type AssistantMCPDependency = {
  serviceName: string;
  toolCount: number;
  issues: Array<{
    reason:
      | 'SERVER_NOT_AUTHORIZED'
      | 'TOOLS_NOT_AUTHORIZED'
      | 'PERSONALLY_DISABLED'
      | 'SERVICE_UNAVAILABLE'
      | 'VERIFICATION_FAILED'
      | 'CONTRACT_MISMATCH';
    count: number;
    toolNames?: string[];
  }>;
};

/** Public, permission-filtered metadata only; no prompts, full tool schemas or internal identities. */
export type AssistantOverview = {
  status: 'READY' | 'PARTIAL' | 'UNAVAILABLE';
  maintenance?: { blocked: true };
  scopes: Array<{ name: string; values: string[] }>;
  skills: Array<{
    name: string;
    description: string;
    requiresManualUpdate?: boolean;
    availability: 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE';
    reason?:
      | 'CONTRACT_MISMATCH'
      | 'AUTHORIZATION_DENIED'
      | 'DEPENDENCY_UNAVAILABLE'
      | 'VERIFICATION_FAILED';
    unavailableToolCount?: number;
    toolContractIssues?: AssistantToolContractIssue[];
    mcpDependencies?: AssistantMCPDependency[];
  }>;
  knowledge: Array<{ name: string; description: string }>;
};
