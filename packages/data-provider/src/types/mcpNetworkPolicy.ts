export type TMCPNetworkPolicyScopeType = 'PLATFORM_SHARED' | 'TENANT';
export type TMCPNetworkPolicyStatus = 'ACTIVE' | 'DISABLED';
export type TMCPNetworkAccessScope = 'TENANT' | 'PLATFORM';

export interface TMCPNetworkPolicy {
  _id: string;
  scopeType: TMCPNetworkPolicyScopeType;
  tenantId?: string;
  tenantName?: string;
  host: string;
  port: number;
  status: TMCPNetworkPolicyStatus;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TMCPNetworkPolicyInput {
  scopeType: TMCPNetworkPolicyScopeType;
  tenantId?: string;
  host: string;
  port: number;
  status?: TMCPNetworkPolicyStatus;
  description?: string;
}

export type TMCPNetworkPoliciesResponse = { policies: TMCPNetworkPolicy[] };
export type TMCPNetworkPolicyResponse = { policy: TMCPNetworkPolicy };
export type TMCPNetworkPolicyTenantsResponse = {
  tenants: Array<{ _id: string; name: string; slug: string; status: 'ACTIVE' | 'SUSPENDED' }>;
};
export type TMCPNetworkAccessCheckResponse = {
  privateEndpoint: boolean;
  approved: boolean;
};
