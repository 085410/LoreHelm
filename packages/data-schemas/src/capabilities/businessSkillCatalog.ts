import type {
  CapabilityCatalog,
  CapabilityQualifierDefinition,
  CapabilityQualifiers,
} from '~/types/businessSkill';

type QualifierMapLike = CapabilityQualifiers | Map<string, string[]> | null | undefined;

function qualifierEntries(qualifiers: QualifierMapLike): Array<[string, string[] | undefined]> {
  if (qualifiers == null) return [];
  if (qualifiers instanceof Map) return [...qualifiers.entries()];
  return Object.entries(qualifiers);
}

/** True when a stored qualifier map still carries at least one non-empty value set. */
export function isNonEmptyCapabilityQualifiers(qualifiers?: QualifierMapLike): boolean {
  return qualifierEntries(qualifiers).some(
    ([, values]) =>
      Array.isArray(values) && values.some((value) => String(value).trim().length > 0),
  );
}

/** True when a Capability still declares a retired support-range definition. */
export function hasLegacyQualifierDefinitions(
  definitions?: CapabilityQualifierDefinition[] | null,
): boolean {
  return (definitions ?? []).some(
    (definition) =>
      Boolean(definition?.key) &&
      Array.isArray(definition.values) &&
      definition.values.some((value) => Boolean(value?.key)),
  );
}

/** Capability, Mapping, or Skill requirement still using the retired support-range product. */
export function hasLegacyCapabilityScope(input: {
  qualifierDefinitions?: CapabilityQualifierDefinition[] | null;
  qualifiers?: QualifierMapLike;
}): boolean {
  return (
    hasLegacyQualifierDefinitions(input.qualifierDefinitions) ||
    isNonEmptyCapabilityQualifiers(input.qualifiers)
  );
}

/** Capability qualifier definitions are data owned by each catalog record. */
export function getCapabilityQualifierDefinitions(
  catalog: Pick<CapabilityCatalog, 'qualifierDefinitions'>,
): CapabilityQualifierDefinition[] {
  return catalog.qualifierDefinitions ?? [];
}

/** Every requested value must be declared by the capability definition. */
export function capabilityQualifiersAllowed(
  catalog: Pick<CapabilityCatalog, 'qualifierDefinitions'>,
  qualifiers: CapabilityQualifiers = {},
): boolean {
  const definitions = getCapabilityQualifierDefinitions(catalog);
  return Object.entries(qualifiers).every(([key, values]) => {
    const definition = definitions.find((item) => item.key === key);
    return (
      definition?.valueType === 'SET' &&
      definition.match === 'ALL' &&
      Boolean(values?.length) &&
      values!.every((value) => definition.values.some((option) => option.key === value))
    );
  });
}
