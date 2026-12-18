import { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import type {
  CapabilityRequirement,
  ContextDimensionValue,
  IContextDimensionCatalog,
  IBusinessSkill,
  IBusinessSkillRevision,
  SkillResource,
  SkillCondition,
} from '~/types';
import {
  BusinessSkillOwnershipScopes,
  BusinessSkillRevisionStates,
  BusinessSkillStatuses,
} from '~/types/businessSkill';
import { ContextDimensionOwnershipScopes, ContextDimensionStatuses } from '~/types/businessSkill';

const KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;
const VALUE_KEY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,126}[A-Za-z0-9])?$/;
const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

export const capabilityRequirementSchema: Schema<CapabilityRequirement> = new Schema(
  {
    key: { type: String, required: true, trim: true, lowercase: true, match: KEY_PATTERN },
    qualifiers: {
      type: Map,
      of: [String],
      default: undefined,
      validate: {
        validator(value?: Map<string, string[]>) {
          return (
            value == null ||
            (value.size <= 20 &&
              [...value].every(
                ([key, values]) =>
                  /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key) &&
                  !RESERVED_KEYS.has(key) &&
                  values.length > 0 &&
                  values.length <= 100 &&
                  values.every((entry) => entry.length > 0 && entry.length <= 128),
              ))
          );
        },
        message: 'Invalid capability qualifier set',
      },
    },
  },
  { _id: false, strict: 'throw' },
);

export const skillConditionSchema: Schema<SkillCondition> = new Schema(
  {
    dimensionKey: { type: String, trim: true, lowercase: true, match: KEY_PATTERN },
    type: { type: String, enum: ['REGION'] },
    values: {
      type: [{ type: String, trim: true, maxlength: 128 }],
      required: true,
      validate: {
        validator(values: string[]) {
          return values.length > 0 && values.length <= 100;
        },
        message: 'A Skill condition requires between 1 and 100 values',
      },
    },
  },
  { _id: false, strict: 'throw' },
);

skillConditionSchema.path('dimensionKey').validate(function (value?: string) {
  return Boolean(value) !== Boolean(this.type);
}, 'A Skill condition requires exactly one canonical or legacy identifier');

export const skillResourceSchema: Schema<SkillResource> = new Schema(
  {
    resourceKey: { type: String, required: true, trim: true, match: KEY_PATTERN },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    conditions: {
      type: [skillConditionSchema],
      default: undefined,
      validate: {
        validator(conditions?: SkillCondition[]) {
          return conditions == null || conditions.length === 1;
        },
        message: 'Skill Resource V1 supports at most one condition',
      },
    },
    // Temporary compatibility fields. Canonical M3.0-B.1 writes use conditions only.
    selectorType: { type: String, enum: ['REGION'], required: false },
    selectorValues: { type: [String], required: false, default: undefined },
    requiredCapabilities: { type: [capabilityRequirementSchema], default: undefined },
    content: { type: String, required: true },
    status: { type: String, enum: ['ACTIVE', 'DISABLED'], default: 'ACTIVE', required: true },
  },
  { _id: false, strict: 'throw' },
);

const contextDimensionValueSchema: Schema<ContextDimensionValue> = new Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
      validate: {
        validator(value: string) {
          return VALUE_KEY_PATTERN.test(value) && !RESERVED_KEYS.has(value.toLowerCase());
        },
        message: 'Invalid context dimension option key',
      },
    },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    status: { type: String, enum: ContextDimensionStatuses, default: 'ACTIVE', required: true },
  },
  { _id: false, strict: 'throw' },
);

export const contextDimensionCatalogSchema: Schema<IContextDimensionCatalog> =
  new Schema<IContextDimensionCatalog>(
    {
      ownershipScope: {
        type: String,
        enum: ContextDimensionOwnershipScopes,
        required: true,
        immutable: true,
      },
      tenantId: {
        type: String,
        immutable: true,
        required(this: IContextDimensionCatalog) {
          return this.ownershipScope === 'TENANT';
        },
        validate: {
          validator(this: IContextDimensionCatalog, value?: string) {
            return this.ownershipScope === 'TENANT' ? Boolean(value) : value == null;
          },
          message: 'tenantId is required only for TENANT context dimensions',
        },
      },
      key: {
        type: String,
        required: true,
        immutable: true,
        trim: true,
        lowercase: true,
        match: KEY_PATTERN,
        validate: {
          validator(value: string) {
            return !value.split('.').some((segment) => RESERVED_KEYS.has(segment));
          },
          message: 'Invalid context dimension key',
        },
      },
      name: { type: String, required: true, trim: true, maxlength: 160 },
      description: { type: String, trim: true, maxlength: 2000 },
      valueType: { type: String, enum: ['ENUM'], default: 'ENUM', required: true, immutable: true },
      values: {
        type: [contextDimensionValueSchema],
        required: true,
        validate: {
          validator(values: ContextDimensionValue[]) {
            return values.length > 0 && values.length <= 200;
          },
          message: 'A context dimension requires between 1 and 200 values',
        },
      },
      status: { type: String, enum: ContextDimensionStatuses, default: 'ACTIVE', required: true },
      createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    },
    { timestamps: true },
  );

contextDimensionCatalogSchema.index(
  { ownershipScope: 1, tenantId: 1, key: 1 },
  { unique: true, name: 'context_dimension_ownership_key_unique' },
);
contextDimensionCatalogSchema.index({ tenantId: 1, status: 1, name: 1 });

const businessSkillSchema: Schema<IBusinessSkill> = new Schema<IBusinessSkill>(
  {
    key: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
      lowercase: true,
      match: KEY_PATTERN,
    },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 2000 },
    ownershipScope: {
      type: String,
      enum: BusinessSkillOwnershipScopes,
      required: true,
      immutable: true,
    },
    tenantId: {
      type: String,
      immutable: true,
      required(this: IBusinessSkill) {
        return this.ownershipScope === 'TENANT';
      },
      validate: {
        validator(this: IBusinessSkill, value?: string) {
          return this.ownershipScope === 'TENANT' ? Boolean(value) : value == null;
        },
        message: 'tenantId is required only for TENANT skills',
      },
    },
    status: { type: String, enum: BusinessSkillStatuses, default: 'ACTIVE', required: true },
    draftRevisionId: { type: Schema.Types.ObjectId, ref: 'BusinessSkillRevision' },
    publishedRevisionId: { type: Schema.Types.ObjectId, ref: 'BusinessSkillRevision' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    deletedAt: Date,
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

businessSkillSchema.index(
  { ownershipScope: 1, tenantId: 1, key: 1 },
  { unique: true, name: 'business_skill_ownership_key_unique' },
);
businessSkillSchema.index({ tenantId: 1, status: 1, updatedAt: -1 });

const businessSkillRevisionSchema: Schema<IBusinessSkillRevision> =
  new Schema<IBusinessSkillRevision>(
    {
      skillId: {
        type: Schema.Types.ObjectId,
        ref: 'BusinessSkill',
        required: true,
        immutable: true,
      },
      revision: { type: Number, required: true, min: 1, immutable: true },
      state: { type: String, enum: BusinessSkillRevisionStates, required: true },
      role: { type: String, enum: ['LEGACY', 'DATA_ACCESS', 'ANALYSIS'] },
      dimensionSnapshot: {
        type: [
          new Schema(
            {
              key: { type: String, required: true },
              name: { type: String, required: true },
              description: String,
              values: { type: [contextDimensionValueSchema], required: true },
            },
            { _id: false, strict: 'throw' },
          ),
        ],
        default: undefined,
      },
      toolMembers: {
        type: [
          {
            mappingId: { type: String, required: true },
            contractFingerprint: { type: String, required: true },
            _id: false,
          },
        ],
        default: undefined,
      },
      routingDescriptor: { type: String, default: '', maxlength: 10000 },
      instructions: { type: String, default: '' },
      requiredCapabilities: { type: [capabilityRequirementSchema], default: [] },
      resources: { type: [skillResourceSchema], default: [] },
      createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
      updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      publishedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      publishedAt: Date,
    },
    { timestamps: true },
  );

businessSkillRevisionSchema.index({ skillId: 1, revision: 1 }, { unique: true });
businessSkillRevisionSchema.index(
  { skillId: 1, state: 1 },
  { unique: true, partialFilterExpression: { state: 'DRAFT' } },
);
businessSkillRevisionSchema.pre(['updateOne', 'findOneAndUpdate'], function () {
  const update = this.getUpdate() as Record<string, unknown> | undefined;
  const fields = { ...(update ?? {}), ...((update?.$set as Record<string, unknown>) ?? {}) };
  const protectedFields = [
    'role',
    'toolMembers',
    'dimensionSnapshot',
    'routingDescriptor',
    'instructions',
    'requiredCapabilities',
    'resources',
  ];
  if (protectedFields.some((field) => Object.prototype.hasOwnProperty.call(fields, field))) {
    this.where({ state: 'DRAFT' });
  }
  if (fields.state === 'PUBLISHED') {
    this.where({ state: 'DRAFT' });
  } else if (fields.state === 'RETIRED') {
    this.where({ state: 'PUBLISHED' });
  } else if (fields.state === 'DRAFT') {
    this.where({ state: { $exists: false } });
  }
});
businessSkillRevisionSchema.pre('save', async function () {
  if (this.isNew) return;
  const protectedFields = [
    'role',
    'toolMembers',
    'dimensionSnapshot',
    'routingDescriptor',
    'instructions',
    'requiredCapabilities',
    'resources',
  ];
  const original = await (this.constructor as Model<IBusinessSkillRevision>)
    .findById(this._id)
    .select('state')
    .lean();
  if (original?.state !== 'DRAFT' && protectedFields.some((field) => this.isModified(field))) {
    throw new Error('Published revisions are immutable');
  }
});

export { businessSkillSchema, businessSkillRevisionSchema };
