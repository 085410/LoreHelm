import { EventEmitter } from 'events';

export const MCP_STATE_CHANGED = 'MCP_STATE_CHANGED' as const;

export const MCPStateScopes: {
  readonly ENABLEMENT: 'enablement';
  readonly AUTHORIZATION: 'authorization';
  readonly SERVER: 'server';
  readonly CATALOG: 'catalog';
  readonly ENTITLEMENT: 'entitlement';
  readonly NETWORK_POLICY: 'network_policy';
  readonly FEATURE_PERMISSION: 'feature_permission';
  readonly AGENT_INVENTORY: 'agent_inventory';
} = {
  ENABLEMENT: 'enablement',
  AUTHORIZATION: 'authorization',
  SERVER: 'server',
  CATALOG: 'catalog',
  ENTITLEMENT: 'entitlement',
  NETWORK_POLICY: 'network_policy',
  FEATURE_PERMISSION: 'feature_permission',
  AGENT_INVENTORY: 'agent_inventory',
};

export const MCPStateAudiences: {
  readonly USER: 'USER';
  readonly TENANT: 'TENANT';
  readonly PLATFORM: 'PLATFORM';
} = {
  USER: 'USER',
  TENANT: 'TENANT',
  PLATFORM: 'PLATFORM',
};

export type MCPStateScope = (typeof MCPStateScopes)[keyof typeof MCPStateScopes];
export type MCPStateAudience = (typeof MCPStateAudiences)[keyof typeof MCPStateAudiences];

export type MCPStateChangedEvent = {
  type: typeof MCP_STATE_CHANGED;
  scope: MCPStateScope;
};

export type MCPStatePublishInput = {
  scope: MCPStateScope;
  audience: MCPStateAudience;
  tenantId?: string | null;
  userId?: string | null;
};

export type MCPStateSubscriber = {
  userId: string;
  tenantId: string;
  onEvent: (event: MCPStateChangedEvent) => void;
};

type RedisLike = {
  publish: (channel: string, message: string) => Promise<unknown> | unknown;
  subscribe: (channel: string) => Promise<unknown> | unknown;
  on: (event: 'message', listener: (channel: string, message: string) => void) => void;
  unsubscribe?: (channel: string) => Promise<unknown> | unknown;
};

const CHANNEL_PREFIX = 'mcp:state';
const PLATFORM_CHANNEL = `${CHANNEL_PREFIX}:platform`;

function tenantChannel(tenantId: string): string {
  return `${CHANNEL_PREFIX}:tenant:${tenantId}`;
}

function userChannel(tenantId: string, userId: string): string {
  return `${CHANNEL_PREFIX}:user:${tenantId}:${userId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object';
}

export function parseMCPStateEvent(payload: unknown): MCPStateChangedEvent | null {
  const data = typeof payload === 'string' ? safeJsonParse(payload) : payload;
  if (!isRecord(data) || data.type !== MCP_STATE_CHANGED) {
    return null;
  }
  const scope = data.scope;
  const knownScopes = Object.values(MCPStateScopes) as MCPStateScope[];
  if (typeof scope !== 'string' || !knownScopes.includes(scope as MCPStateScope)) {
    return null;
  }
  return { type: MCP_STATE_CHANGED, scope: scope as MCPStateScope };
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function eventMatchesSubscriber(
  input: MCPStatePublishInput,
  subscriber: Pick<MCPStateSubscriber, 'userId' | 'tenantId'>,
): boolean {
  if (input.audience === MCPStateAudiences.PLATFORM) {
    return true;
  }
  if (!input.tenantId || input.tenantId !== subscriber.tenantId) {
    return false;
  }
  if (input.audience === MCPStateAudiences.TENANT) {
    return true;
  }
  return input.userId === subscriber.userId;
}

export class MCPStateEventBus {
  private readonly emitter = new EventEmitter();
  private readonly subscribers = new Set<MCPStateSubscriber>();
  private readonly redisPublisher?: RedisLike;
  private readonly redisSubscriber?: RedisLike;
  private redisListening = false;

  constructor(options?: { redisPublisher?: RedisLike; redisSubscriber?: RedisLike }) {
    this.emitter.setMaxListeners(0);
    this.redisPublisher = options?.redisPublisher;
    this.redisSubscriber = options?.redisSubscriber;
  }

  public async publish(input: MCPStatePublishInput): Promise<void> {
    const event: MCPStateChangedEvent = {
      type: MCP_STATE_CHANGED,
      scope: input.scope,
    };
    this.dispatchLocal(input, event);

    if (!this.redisPublisher) {
      return;
    }

    const message = JSON.stringify({ ...event, ...input });
    const channels = this.publishChannels(input);
    await Promise.all(channels.map((channel) => this.redisPublisher?.publish(channel, message)));
  }

  public subscribe(subscriber: MCPStateSubscriber): () => void {
    this.subscribers.add(subscriber);
    void this.ensureRedisSubscription(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  public listenerCount(): number {
    return this.subscribers.size;
  }

  private dispatchLocal(input: MCPStatePublishInput, event: MCPStateChangedEvent): void {
    for (const subscriber of this.subscribers) {
      if (eventMatchesSubscriber(input, subscriber)) {
        subscriber.onEvent(event);
      }
    }
  }

  private publishChannels(input: MCPStatePublishInput): string[] {
    if (input.audience === MCPStateAudiences.PLATFORM) {
      return [PLATFORM_CHANNEL];
    }
    if (!input.tenantId) {
      return [];
    }
    if (input.audience === MCPStateAudiences.TENANT) {
      return [tenantChannel(input.tenantId)];
    }
    if (!input.userId) {
      return [tenantChannel(input.tenantId)];
    }
    return [userChannel(input.tenantId, input.userId)];
  }

  private async ensureRedisSubscription(subscriber: MCPStateSubscriber): Promise<void> {
    if (!this.redisSubscriber) {
      return;
    }
    await Promise.all([
      this.redisSubscriber.subscribe(PLATFORM_CHANNEL),
      this.redisSubscriber.subscribe(tenantChannel(subscriber.tenantId)),
      this.redisSubscriber.subscribe(userChannel(subscriber.tenantId, subscriber.userId)),
    ]);
    if (this.redisListening) {
      return;
    }
    this.redisListening = true;
    this.redisSubscriber.on('message', (channel, message) => {
      const parsed = parseMCPStateEvent(message);
      if (!parsed) {
        return;
      }
      const envelope = safeJsonParse(message);
      if (!isRecord(envelope)) {
        return;
      }
      const input: MCPStatePublishInput = {
        scope: parsed.scope,
        audience:
          envelope.audience === MCPStateAudiences.USER ||
          envelope.audience === MCPStateAudiences.TENANT ||
          envelope.audience === MCPStateAudiences.PLATFORM
            ? envelope.audience
            : MCPStateAudiences.TENANT,
        tenantId: typeof envelope.tenantId === 'string' ? envelope.tenantId : undefined,
        userId: typeof envelope.userId === 'string' ? envelope.userId : undefined,
      };
      this.dispatchLocal(input, parsed);
    });
  }
}

let sharedBus: MCPStateEventBus | null = null;

export function getMCPStateEventBus(): MCPStateEventBus {
  sharedBus ??= new MCPStateEventBus();
  return sharedBus;
}

export function setMCPStateEventBus(bus: MCPStateEventBus | null): void {
  sharedBus = bus;
}

export async function publishMCPStateChanged(input: MCPStatePublishInput): Promise<void> {
  await getMCPStateEventBus().publish(input);
}
