import type { Model, Types } from 'mongoose';
import type { IMCPNetworkPolicy, MCPNetworkPolicyStatus, MCPNetworkPolicyScopeType } from '~/types';

export type CreateMCPNetworkPolicyData = {
  scopeType: MCPNetworkPolicyScopeType;
  tenantId?: string;
  host: string;
  port: number;
  status?: MCPNetworkPolicyStatus;
  description?: string;
  actorId: string | Types.ObjectId;
};

export type UpdateMCPNetworkPolicyData = {
  status?: MCPNetworkPolicyStatus;
  description?: string;
  actorId: string | Types.ObjectId;
};

export interface MCPNetworkPolicyMethods {
  createMCPNetworkPolicy: (data: CreateMCPNetworkPolicyData) => Promise<IMCPNetworkPolicy>;
  listMCPNetworkPolicies: () => Promise<IMCPNetworkPolicy[]>;
  listActiveMCPNetworkPolicies: (tenantId?: string) => Promise<IMCPNetworkPolicy[]>;
  updateMCPNetworkPolicy: (
    policyId: string | Types.ObjectId,
    data: UpdateMCPNetworkPolicyData,
  ) => Promise<IMCPNetworkPolicy | null>;
  deleteMCPNetworkPolicy: (policyId: string | Types.ObjectId) => Promise<IMCPNetworkPolicy | null>;
}

export function createMCPNetworkPolicyMethods(
  mongoose: typeof import('mongoose'),
): MCPNetworkPolicyMethods {
  const policies = () => mongoose.models.MCPNetworkPolicy as Model<IMCPNetworkPolicy>;

  async function createMCPNetworkPolicy(
    data: CreateMCPNetworkPolicyData,
  ): Promise<IMCPNetworkPolicy> {
    return await policies().create({
      scopeType: data.scopeType,
      ...(data.tenantId && { tenantId: data.tenantId }),
      host: data.host,
      port: data.port,
      status: data.status ?? 'ACTIVE',
      description: data.description,
      createdBy: data.actorId,
      updatedBy: data.actorId,
    });
  }

  async function listMCPNetworkPolicies(): Promise<IMCPNetworkPolicy[]> {
    return await policies()
      .find({})
      .sort({ scopeType: 1, tenantId: 1, host: 1, port: 1 })
      .lean<IMCPNetworkPolicy[]>();
  }

  async function listActiveMCPNetworkPolicies(tenantId?: string): Promise<IMCPNetworkPolicy[]> {
    return await policies()
      .find({
        status: 'ACTIVE',
        $or: [
          { scopeType: 'PLATFORM_SHARED' },
          ...(tenantId ? [{ scopeType: 'TENANT', tenantId }] : []),
        ],
      })
      .lean<IMCPNetworkPolicy[]>();
  }

  async function updateMCPNetworkPolicy(
    policyId: string | Types.ObjectId,
    data: UpdateMCPNetworkPolicyData,
  ): Promise<IMCPNetworkPolicy | null> {
    if (!mongoose.isValidObjectId(policyId)) return null;
    const { actorId, ...updates } = data;
    return await policies()
      .findByIdAndUpdate(
        policyId,
        { $set: { ...updates, updatedBy: actorId } },
        { new: true, runValidators: true },
      )
      .lean<IMCPNetworkPolicy>();
  }

  async function deleteMCPNetworkPolicy(
    policyId: string | Types.ObjectId,
  ): Promise<IMCPNetworkPolicy | null> {
    if (!mongoose.isValidObjectId(policyId)) return null;
    return await policies().findByIdAndDelete(policyId).lean<IMCPNetworkPolicy>();
  }

  return {
    createMCPNetworkPolicy,
    listMCPNetworkPolicies,
    listActiveMCPNetworkPolicies,
    updateMCPNetworkPolicy,
    deleteMCPNetworkPolicy,
  };
}
