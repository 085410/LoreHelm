export class ConfigurationConflictError extends Error {
  readonly statusCode = 409;
  readonly code = 'CONFIGURATION_CONFLICT';

  constructor() {
    super('Configuration changed while editing. Reload the current configuration before saving.');
    this.name = 'ConfigurationConflictError';
  }
}

export function requireConfigurationVersion(value: number | undefined): number {
  if (!Number.isSafeInteger(value) || value == null || value < 0)
    throw new ConfigurationConflictError();
  return value;
}

export function configurationVersionFilter(
  version: number,
):
  | { configVersion: number }
  | { $or: Array<{ configVersion: number } | { configVersion: { $exists: false } }> } {
  return version === 0
    ? { $or: [{ configVersion: 0 }, { configVersion: { $exists: false } }] }
    : { configVersion: version };
}
