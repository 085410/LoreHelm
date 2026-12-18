type Waiter = {
  key: string;
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

export class CapacityError extends Error {
  readonly statusCode = 503;
  constructor(readonly code: 'CAPACITY_QUEUE_FULL' | 'CAPACITY_WAIT_TIMEOUT') {
    super('服务当前较忙，请稍后重试。');
    this.name = 'CapacityError';
  }
}

/** Process-wide capacity with per-resource limits; cancellation removes queued work. */
export class CapacityQueue {
  private active = 0;
  private keys = new Map<string, number>();
  private queue: Waiter[] = [];

  constructor(
    private readonly options: {
      total: number;
      perKey: number;
      maxQueued?: number;
      waitMs?: number;
    },
  ) {
    if (![options.total, options.perKey].every((value) => Number.isInteger(value) && value > 0))
      throw new Error('Capacity limits must be positive integers');
  }

  acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(this.aborted());
    if (this.active < this.options.total && (this.keys.get(key) ?? 0) < this.options.perKey)
      return Promise.resolve(this.enter(key));
    if (this.queue.length >= (this.options.maxQueued ?? 1000))
      return Promise.reject(new CapacityError('CAPACITY_QUEUE_FULL'));
    return new Promise((resolve, reject) => {
      const remove = (error: Error) => {
        const index = this.queue.indexOf(waiter);
        if (index < 0) return;
        this.queue.splice(index, 1);
        waiter.cleanup();
        reject(error);
      };
      const abort = () => remove(this.aborted());
      const timeout = setTimeout(
        () => remove(new CapacityError('CAPACITY_WAIT_TIMEOUT')),
        this.options.waitMs ?? 300000,
      );
      timeout.unref();
      const waiter: Waiter = {
        key,
        resolve,
        reject,
        cleanup: () => {
          clearTimeout(timeout);
          signal?.removeEventListener('abort', abort);
        },
      };
      this.queue.push(waiter);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  async run<T>(key: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(key, signal);
    try {
      if (signal?.aborted) throw this.aborted();
      return await operation();
    } finally {
      release();
    }
  }

  private aborted(): Error {
    return new DOMException('Request cancelled', 'AbortError');
  }

  private enter(key: string): () => void {
    this.active++;
    this.keys.set(key, (this.keys.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const remaining = (this.keys.get(key) ?? 1) - 1;
      if (remaining) this.keys.set(key, remaining);
      else this.keys.delete(key);
      this.drain();
    };
  }

  private drain(): void {
    while (this.active < this.options.total) {
      const index = this.queue.findIndex(
        (waiter) => (this.keys.get(waiter.key) ?? 0) < this.options.perKey,
      );
      if (index < 0) return;
      const [waiter] = this.queue.splice(index, 1);
      waiter.cleanup();
      waiter.resolve(this.enter(waiter.key));
    }
  }
}

export function capacitySetting(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
