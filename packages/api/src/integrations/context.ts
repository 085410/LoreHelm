const guards = new WeakMap<object, () => Promise<void>>();
/** Only the server-side publishing adapter can attach an execution principal. */
export function bindIntegrationExecution(req: object, guard: () => Promise<void>): void {
  guards.set(req, guard);
}
export function isIntegrationRequest(req: object): boolean {
  return guards.has(req);
}
export async function assertIntegrationExecution(req: object): Promise<void> {
  await guards.get(req)?.();
}
