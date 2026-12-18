import { getTenantId } from '@lorehelm/data-schemas';
import { CapacityQueue, capacitySetting } from '~/utils/capacity';

const generations = new CapacityQueue({
  total: capacitySetting('GENERATION_MAX_ACTIVE', 20),
  perKey: capacitySetting('GENERATION_MAX_ACTIVE_PER_USER', 2),
  maxQueued: capacitySetting('GENERATION_MAX_QUEUED', 200),
  waitMs: capacitySetting('GENERATION_QUEUE_WAIT_MS', 300000),
});
const releases = new WeakMap<object, () => void>();

export async function acquireGenerationCapacity(
  request: object,
  userId: string,
  signal: AbortSignal,
): Promise<void> {
  const release = await generations.acquire(
    `${getTenantId() ?? '__NO_TENANT__'}:${userId}`,
    signal,
  );
  if (signal.aborted) {
    release();
    throw new DOMException('Request cancelled', 'AbortError');
  }
  releases.set(request, release);
}

export function releaseGenerationCapacity(request: object): void {
  releases.get(request)?.();
  releases.delete(request);
}
