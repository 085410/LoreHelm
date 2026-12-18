import { Schema } from 'mongoose';
import type { IPlatformBootstrapState } from '~/types';
import { PLATFORM_BOOTSTRAP_STATE_ID, PlatformBootstrapStatuses } from '~/types/platformBootstrap';

/** Global state machine for the explicit one-time deployment bootstrap CLI. */
const platformBootstrapSchema: Schema<IPlatformBootstrapState> =
  new Schema<IPlatformBootstrapState>(
    {
      _id: {
        type: String,
        required: true,
        immutable: true,
        enum: [PLATFORM_BOOTSTRAP_STATE_ID],
      },
      status: {
        type: String,
        required: true,
        enum: PlatformBootstrapStatuses,
      },
      tenantId: {
        type: String,
        required: false,
        immutable: true,
      },
      initialAdminEmail: {
        type: String,
        required: false,
        immutable: true,
        trim: true,
        lowercase: true,
      },
      lockToken: {
        type: String,
        required: false,
      },
      lockExpiresAt: {
        type: Date,
        required: false,
      },
    },
    { timestamps: true },
  );

export default platformBootstrapSchema;
