import { randomUUID } from 'node:crypto';
import type { Connection, Model, mongo, Types, FilterQuery } from 'mongoose';
import type { IMCPServiceCatalog, MCPServerDocument } from '~/types';
import { runAsSystem } from '~/config/tenantContext';

export const MCP_INSPECTION_INTERVAL_MS: number = 24 * 60 * 60 * 1000;
export type MCPInspectionProvider = IMCPServiceCatalog | MCPServerDocument;
export type MCPInspectionClaim = {
  provider: MCPInspectionProvider;
  leaseOwner: string;
  model: Model<MCPInspectionProvider>;
};
export type MCPInspectionKind = 'PLATFORM_CATALOG' | 'MCP_SERVER';

/** Durable claims isolate workers and survive a process restart. Explicit system operation. */
export async function claimMCPInspection(
  connection: Connection,
  kind: MCPInspectionKind,
  now: Date = new Date(),
  target?: { id: Types.ObjectId; tenantId?: string },
): Promise<MCPInspectionClaim | null> {
  if (target && kind === 'MCP_SERVER' && !target.tenantId) throw new Error('TENANT_REQUIRED');
  const leaseOwner = randomUUID();
  const model = connection.model<MCPInspectionProvider>(
    kind === 'PLATFORM_CATALOG' ? 'MCPServiceCatalog' : 'MCPServer',
  );
  let eligibility: FilterQuery<MCPInspectionProvider> = { status: 'ACTIVE' };
  if (kind === 'MCP_SERVER')
    eligibility = {
      status: { $ne: 'DISABLED' },
      sourceType: { $ne: 'PLATFORM_MANAGED' },
      tenantId: { $type: 'string' },
    };
  if (target)
    eligibility = {
      _id: target.id,
      ...(kind === 'MCP_SERVER'
        ? { tenantId: target.tenantId, sourceType: { $ne: 'PLATFORM_MANAGED' } }
        : {}),
    };
  const provider = await runAsSystem(async () =>
    model
      .findOneAndUpdate(
        {
          ...eligibility,
          $and: [
            ...(!target
              ? [
                  {
                    $or: [
                      { 'inspection.nextAt': { $exists: false } },
                      { 'inspection.nextAt': { $lte: now } },
                    ],
                  },
                ]
              : []),
            {
              $or: [
                { 'inspection.leaseUntil': { $exists: false } },
                { 'inspection.leaseUntil': { $lte: now } },
              ],
            },
          ],
        },
        {
          $set: {
            'inspection.leaseOwner': leaseOwner,
            'inspection.leaseUntil': new Date(now.getTime() + 5 * 60_000),
          },
        },
        { new: true, timestamps: false, sort: { 'inspection.nextAt': 1, _id: 1 } },
      )
      .lean<MCPInspectionProvider>(),
  );
  return provider ? { provider, leaseOwner, model } : null;
}

export async function finishMCPInspection(
  claim: MCPInspectionClaim,
  status: 'SUCCESS' | 'FAILED' | 'MANUAL_REQUIRED',
  updates: mongo.UpdateFilter<MCPInspectionProvider>['$set'] = {},
  reasonCode?: string,
  now: Date = new Date(),
): Promise<mongo.UpdateResult> {
  const identity = {
    _id: claim.provider._id,
    'inspection.leaseOwner': claim.leaseOwner,
    ...('tenantId' in claim.provider ? { tenantId: claim.provider.tenantId } : {}),
  };
  const result = await runAsSystem(async () =>
    claim.model.updateOne(
      {
        ...identity,
        updatedAt: claim.provider.updatedAt,
      },
      {
        $set: {
          ...updates,
          updatedAt: now,
          'inspection.checkedAt': now,
          'inspection.status': status,
          'inspection.nextAt': new Date(
            now.getTime() + (status === 'FAILED' ? 60 * 60_000 : MCP_INSPECTION_INTERVAL_MS),
          ),
          ...(reasonCode ? { 'inspection.reasonCode': reasonCode } : {}),
        },
        $unset: {
          'inspection.leaseOwner': '',
          'inspection.leaseUntil': '',
          ...(!reasonCode ? { 'inspection.reasonCode': '' } : {}),
        },
      },
      { timestamps: false },
    ),
  );
  // Configuration edits win the compare-and-swap; release only our own lease.
  if (!result.modifiedCount)
    await runAsSystem(async () =>
      claim.model.updateOne(
        identity,
        { $unset: { 'inspection.leaseOwner': '', 'inspection.leaseUntil': '' } },
        { timestamps: false },
      ),
    );
  return result;
}
