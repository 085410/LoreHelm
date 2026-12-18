import type { Model, Types } from 'mongoose';
import mongoose from 'mongoose';
import type {
  ContextDimensionValue,
  IBusinessSkill,
  IBusinessSkillRevision,
  IContextDimensionCatalog,
} from '@lorehelm/data-schemas';
import type { BusinessSkillActor } from './service';
import { BusinessSkillError } from './service';

const KEY_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;
const VALUE_KEY_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,126}[A-Za-z0-9])?$/;
const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);

export type ContextDimensionInput = {
  key?: string;
  name?: string;
  description?: string;
  values?: ContextDimensionValueInput[];
};

export type ContextDimensionValueInput = Omit<ContextDimensionValue, 'key'> & { key?: string };

export interface ContextDimensionService {
  list(actor: BusinessSkillActor): Promise<IContextDimensionCatalog[]>;
  create(
    input: ContextDimensionInput,
    actor: BusinessSkillActor,
  ): Promise<IContextDimensionCatalog>;
  update(
    id: string,
    input: ContextDimensionInput,
    actor: BusinessSkillActor,
  ): Promise<IContextDimensionCatalog>;
  disable(id: string, actor: BusinessSkillActor): Promise<IContextDimensionCatalog>;
}

function ownershipFilter(actor: BusinessSkillActor): Record<string, object | string> {
  if (actor.ownershipScope === 'PLATFORM') {
    return { ownershipScope: 'PLATFORM', tenantId: { $exists: false } };
  }
  if (!actor.tenantId) {
    throw new BusinessSkillError('Tenant context is required', 403, 'TENANT_REQUIRED');
  }
  return { ownershipScope: 'TENANT', tenantId: actor.tenantId };
}

function objectId(value: string): Types.ObjectId {
  if (!mongoose.isObjectIdOrHexString(value)) {
    throw new BusinessSkillError('Invalid id', 400, 'INVALID_ID');
  }
  return new mongoose.Types.ObjectId(value);
}

function normalizeKey(
  value: string | undefined,
  field: string,
  options: { lowercase: boolean; pattern: RegExp },
): string {
  const raw = value?.trim() ?? '';
  const key = options.lowercase ? raw.toLowerCase() : raw;
  const segments = key.toLowerCase().split('.');
  if (!options.pattern.test(key) || segments.some((segment) => RESERVED_KEYS.has(segment))) {
    throw new BusinessSkillError(`Invalid ${field} key`, 400, 'INVALID_DIMENSION_KEY');
  }
  return key;
}

function normalizeValues(
  values: ContextDimensionValueInput[] | undefined,
  generateKey: () => string,
): ContextDimensionValue[] {
  if (!Array.isArray(values) || values.length < 1 || values.length > 200) {
    throw new BusinessSkillError(
      'A condition dimension requires between 1 and 200 values',
      400,
      'INVALID_DIMENSION_VALUES',
    );
  }
  const seen = new Set<string>();
  return values.map((item) => {
    const key = normalizeKey(item?.key ?? generateKey(), 'option', {
      lowercase: false,
      pattern: VALUE_KEY_PATTERN,
    });
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    const status = item?.status ?? 'ACTIVE';
    if (!name || name.length > 160 || seen.has(key) || !['ACTIVE', 'DISABLED'].includes(status)) {
      throw new BusinessSkillError(
        'Condition options require unique keys, names and valid status',
        400,
        'INVALID_DIMENSION_VALUES',
      );
    }
    seen.add(key);
    return { key, name, status };
  });
}

export function createContextDimensionService(
  mongooseInstance: typeof mongoose = mongoose,
): ContextDimensionService {
  const dimensions = (): Model<IContextDimensionCatalog> =>
    mongooseInstance.models.ContextDimensionCatalog as Model<IContextDimensionCatalog>;
  const generateKey = (prefix: string): string =>
    `${prefix}-${new mongooseInstance.Types.ObjectId().toHexString()}`;

  async function findOwned(
    id: string,
    actor: BusinessSkillActor,
  ): Promise<IContextDimensionCatalog> {
    const dimension = await dimensions()
      .findOne({ _id: objectId(id), ...ownershipFilter(actor) })
      .lean<IContextDimensionCatalog>();
    if (!dimension) {
      throw new BusinessSkillError('Condition dimension not found', 404, 'DIMENSION_NOT_FOUND');
    }
    return dimension;
  }

  async function list(actor: BusinessSkillActor): Promise<IContextDimensionCatalog[]> {
    return dimensions()
      .find(ownershipFilter(actor))
      .sort({ status: 1, name: 1, _id: 1 })
      .lean<IContextDimensionCatalog[]>();
  }

  async function hasReference(
    actor: BusinessSkillActor,
    dimensionKey: string,
    valueKey?: string,
  ): Promise<boolean> {
    const skills = mongooseInstance.models.BusinessSkill as Model<IBusinessSkill>;
    const revisions = mongooseInstance.models
      .BusinessSkillRevision as Model<IBusinessSkillRevision>;
    const ownedSkills = await skills
      .find({ ...ownershipFilter(actor), deletedAt: { $exists: false } })
      .select('draftRevisionId publishedRevisionId')
      .lean<Array<Pick<IBusinessSkill, 'draftRevisionId' | 'publishedRevisionId'>>>();
    const revisionIds = ownedSkills.flatMap((skill) =>
      [skill.draftRevisionId, skill.publishedRevisionId].filter(
        (id): id is Types.ObjectId => id != null,
      ),
    );
    if (!revisionIds.length) return false;
    const condition: Record<string, string> = { dimensionKey };
    if (valueKey) condition.values = valueKey;
    return Boolean(
      await revisions.exists({
        _id: { $in: revisionIds },
        'resources.conditions': { $elemMatch: condition },
      }),
    );
  }

  async function create(
    input: ContextDimensionInput,
    actor: BusinessSkillActor,
  ): Promise<IContextDimensionCatalog> {
    const key = normalizeKey(input.key ?? generateKey('dimension'), 'dimension', {
      lowercase: true,
      pattern: KEY_PATTERN,
    });
    const name = input.name?.trim() ?? '';
    if (!name || name.length > 160) {
      throw new BusinessSkillError(
        'Condition dimension name is required',
        400,
        'INVALID_DIMENSION',
      );
    }
    let created: IContextDimensionCatalog;
    try {
      created = await dimensions().create({
        key,
        name,
        description: input.description?.trim() || undefined,
        valueType: 'ENUM',
        values: normalizeValues(input.values, () => generateKey('option')),
        status: 'ACTIVE',
        ownershipScope: actor.ownershipScope,
        ...(actor.ownershipScope === 'TENANT' ? { tenantId: actor.tenantId } : {}),
        createdBy: objectId(actor.userId),
        updatedBy: objectId(actor.userId),
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new BusinessSkillError(
          'Condition dimension key already exists',
          409,
          'DIMENSION_KEY_CONFLICT',
        );
      }
      throw error;
    }
    return created.toObject();
  }

  async function update(
    id: string,
    input: ContextDimensionInput,
    actor: BusinessSkillActor,
  ): Promise<IContextDimensionCatalog> {
    if (input.key !== undefined) {
      throw new BusinessSkillError('Condition dimension key is immutable', 400, 'KEY_IMMUTABLE');
    }
    const existing = await findOwned(id, actor);
    const update: Record<string, string | Types.ObjectId | ContextDimensionValue[] | undefined> = {
      updatedBy: objectId(actor.userId),
    };
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name || name.length > 160) {
        throw new BusinessSkillError(
          'Condition dimension name is required',
          400,
          'INVALID_DIMENSION',
        );
      }
      update.name = name;
    }
    if (input.description !== undefined) update.description = input.description.trim() || undefined;
    if (input.values !== undefined) {
      const values = normalizeValues(input.values, () => generateKey('option'));
      const nextKeys = new Set(values.map((item) => item.key));
      if (existing.values.some((item) => !nextKeys.has(item.key))) {
        throw new BusinessSkillError(
          'Condition options cannot be deleted; disable them instead',
          400,
          'DIMENSION_VALUE_IMMUTABLE',
        );
      }
      for (const priorValue of existing.values) {
        const nextValue = values.find((item) => item.key === priorValue.key);
        if (
          priorValue.status === 'ACTIVE' &&
          nextValue?.status === 'DISABLED' &&
          (await hasReference(actor, existing.key, priorValue.key))
        ) {
          throw new BusinessSkillError(
            'Condition option is still used by a Skill scenario',
            409,
            'DIMENSION_VALUE_IN_USE',
            { valueKey: priorValue.key },
          );
        }
      }
      update.values = values;
    }
    const dimension = await dimensions().findOneAndUpdate(
      { _id: existing._id, ...ownershipFilter(actor) },
      { $set: update },
      { new: true, runValidators: true },
    );
    if (!dimension) {
      throw new BusinessSkillError('Condition dimension not found', 404, 'DIMENSION_NOT_FOUND');
    }
    return dimension.toObject();
  }

  async function disable(id: string, actor: BusinessSkillActor): Promise<IContextDimensionCatalog> {
    const existing = await findOwned(id, actor);
    if (await hasReference(actor, existing.key)) {
      throw new BusinessSkillError(
        'Condition dimension is still used by a Skill scenario',
        409,
        'DIMENSION_IN_USE',
      );
    }
    const dimension = await dimensions().findOneAndUpdate(
      { _id: objectId(id), ...ownershipFilter(actor) },
      { $set: { status: 'DISABLED', updatedBy: objectId(actor.userId) } },
      { new: true, runValidators: true },
    );
    if (!dimension) {
      throw new BusinessSkillError('Condition dimension not found', 404, 'DIMENSION_NOT_FOUND');
    }
    return dimension.toObject();
  }

  return { list, create, update, disable };
}
