export function withMCPIdentity<T extends object, F extends 'serverName' | 'key'>(
  payload: T,
  field: F,
  identifier: string,
): T & Record<F, string> {
  return { ...payload, [field]: identifier.trim() } as T & Record<F, string>;
}
