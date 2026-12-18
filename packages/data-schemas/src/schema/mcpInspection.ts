import { Schema } from 'mongoose';

const mcpInspectionSchema: Schema = new Schema(
  {
    checkedAt: Date,
    nextAt: Date,
    leaseUntil: Date,
    leaseOwner: String,
    status: { type: String, enum: ['SUCCESS', 'FAILED', 'MANUAL_REQUIRED'] },
    reasonCode: { type: String, maxlength: 120 },
  },
  { _id: false, strict: 'throw' },
);

export default mcpInspectionSchema;
