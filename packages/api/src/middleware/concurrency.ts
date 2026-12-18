import { randomUUID } from 'node:crypto';
import { logger, getTenantId } from '@lorehelm/data-schemas';
import { CacheKeys, ViolationTypes } from '@lorehelm/data-provider';
import { cacheConfig, ioredisClient } from '~/cache';
import { isEnabled, math } from '~/utils';

const LIMIT_CONCURRENT_MESSAGES = process.env.LIMIT_CONCURRENT_MESSAGES;
const CONCURRENT_MESSAGE_MAX = math(process.env.CONCURRENT_MESSAGE_MAX, 2);
const CONCURRENT_VIOLATION_SCORE = math(process.env.CONCURRENT_VIOLATION_SCORE, 1);
const LEASE_MS = 120000;

const ADMIT_SCRIPT = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local count = redis.call('ZCARD', KEYS[1])
if count >= tonumber(ARGV[2]) then return -count end
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[4]), ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
return count + 1
`;
const RENEW_SCRIPT = `
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('ZADD', KEYS[1], 'XX', tonumber(ARGV[2]) + tonumber(ARGV[3]), ARGV[1])
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
end
return 1
`;
const RELEASE_SCRIPT = `
redis.call('ZREM', KEYS[1], ARGV[1])
local count = redis.call('ZCARD', KEYS[1])
if count == 0 then redis.call('DEL', KEYS[1]) end
return count
`;

type Lease = { key: string; userId: string; redis: boolean; heartbeat?: NodeJS.Timeout };
const leases = new Map<string, Lease>();
const users = new Map<string, Set<string>>();
const keyFor = (userId: string): string =>
  `${CacheKeys.PENDING_REQ}:v2:${getTenantId() ?? '__NO_TENANT__'}:${userId}`;

function retain(ticket: string, lease: Lease): void {
  leases.set(ticket, lease);
  const active = users.get(lease.key) ?? new Set<string>();
  active.add(ticket);
  users.set(lease.key, active);
  if (!lease.redis || !ioredisClient) return;
  lease.heartbeat = setInterval(() => {
    ioredisClient!
      .eval(RENEW_SCRIPT, 1, lease.key, ticket, Date.now(), LEASE_MS)
      .catch((error) => logger.error('[concurrency] Lease renewal failed', error));
  }, LEASE_MS / 4);
  lease.heartbeat.unref();
}

export interface PendingRequestResult {
  allowed: boolean;
  pendingRequests: number;
  limit: number;
  ticket?: string;
}
export interface ViolationInfo {
  type: string;
  limit: number;
  pendingRequests: number;
  score: number;
}

/** Admission and release follow generation lifetime, independent of the HTTP stream. */
export async function checkAndIncrementPendingRequest(
  userId: string,
): Promise<PendingRequestResult> {
  const limit = Math.max(CONCURRENT_MESSAGE_MAX, 1);
  if (!isEnabled(LIMIT_CONCURRENT_MESSAGES) || !userId)
    return { allowed: true, pendingRequests: 0, limit };
  const key = keyFor(userId);
  const ticket = randomUUID();
  if (cacheConfig.USE_REDIS && ioredisClient) {
    try {
      const count = Number(
        await ioredisClient.eval(ADMIT_SCRIPT, 1, key, Date.now(), limit, ticket, LEASE_MS),
      );
      if (count < 0) return { allowed: false, pendingRequests: -count, limit };
      retain(ticket, { key, userId, redis: true });
      return { allowed: true, pendingRequests: count, limit, ticket };
    } catch (error) {
      logger.error('[concurrency] Redis admission failed; using local admission', error);
    }
  }
  const count = users.get(key)?.size ?? 0;
  if (count >= limit) return { allowed: false, pendingRequests: count, limit };
  retain(ticket, { key, userId, redis: false });
  return { allowed: true, pendingRequests: count + 1, limit, ticket };
}

export async function decrementPendingRequest(userId: string, ticket?: string): Promise<void> {
  if (!isEnabled(LIMIT_CONCURRENT_MESSAGES) || !userId) return;
  const identity = ticket;
  const lease = identity ? leases.get(identity) : undefined;
  if (!identity || !lease || lease.userId !== userId) return;
  leases.delete(identity);
  if (lease.heartbeat) clearInterval(lease.heartbeat);
  const active = users.get(lease.key);
  active?.delete(identity);
  if (!active?.size) users.delete(lease.key);
  if (!lease.redis || !ioredisClient) return;
  try {
    await ioredisClient.eval(RELEASE_SCRIPT, 1, lease.key, identity);
  } catch (error) {
    logger.error('[concurrency] Lease release failed', error);
  }
}

export function getViolationInfo(pendingRequests: number, limit: number): ViolationInfo {
  return {
    type: ViolationTypes.CONCURRENT,
    limit,
    pendingRequests,
    score: CONCURRENT_VIOLATION_SCORE,
  };
}

export function isConcurrentLimitEnabled(): boolean {
  return isEnabled(LIMIT_CONCURRENT_MESSAGES);
}
