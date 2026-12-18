import type { Document } from 'mongoose';

export const PLATFORM_BOOTSTRAP_STATE_ID = 'lorehelm-platform-bootstrap';
export const PlatformBootstrapStatuses = ['PROVISIONING', 'COMPLETE'] as const;

export type PlatformBootstrapStatus = (typeof PlatformBootstrapStatuses)[number];

/**
 * Global operational state for the explicit first-deployment command. This is
 * not a Tenant and never participates in request authorization.
 */
export type PlatformBootstrapState = {
  _id: typeof PLATFORM_BOOTSTRAP_STATE_ID;
  status: PlatformBootstrapStatus;
  tenantId?: string;
  initialAdminEmail?: string;
  lockToken?: string;
  lockExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type IPlatformBootstrapState = PlatformBootstrapState & Document;
