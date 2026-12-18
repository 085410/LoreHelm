import type { Model } from 'mongoose';
import type {
  IBusinessSkill,
  IBusinessSkillRevision,
  ICapabilityCatalog,
  ICapabilityToolMapping,
  IContextDimensionCatalog,
} from '~/types';
import {
  businessSkillRevisionSchema,
  businessSkillSchema,
  contextDimensionCatalogSchema,
} from '~/schema/businessSkill';
import capabilityCatalogSchema from '~/schema/capabilityCatalog';
import capabilityToolMappingSchema from '~/schema/capabilityToolMapping';

export function createBusinessSkillModel(
  mongoose: typeof import('mongoose'),
): Model<IBusinessSkill> {
  return mongoose.models.BusinessSkill || mongoose.model('BusinessSkill', businessSkillSchema);
}

export function createBusinessSkillRevisionModel(
  mongoose: typeof import('mongoose'),
): Model<IBusinessSkillRevision> {
  return (
    mongoose.models.BusinessSkillRevision ||
    mongoose.model('BusinessSkillRevision', businessSkillRevisionSchema)
  );
}

export function createCapabilityCatalogModel(
  mongoose: typeof import('mongoose'),
): Model<ICapabilityCatalog> {
  return (
    mongoose.models.CapabilityCatalog ||
    mongoose.model('CapabilityCatalog', capabilityCatalogSchema)
  );
}

export function createCapabilityToolMappingModel(
  mongoose: typeof import('mongoose'),
): Model<ICapabilityToolMapping> {
  return (
    mongoose.models.CapabilityToolMapping ||
    mongoose.model('CapabilityToolMapping', capabilityToolMappingSchema)
  );
}

export function createContextDimensionCatalogModel(
  mongoose: typeof import('mongoose'),
): Model<IContextDimensionCatalog> {
  return (
    mongoose.models.ContextDimensionCatalog ||
    mongoose.model('ContextDimensionCatalog', contextDimensionCatalogSchema)
  );
}
