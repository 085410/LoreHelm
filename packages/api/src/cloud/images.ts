import { documentImage } from './document';
import { CloudError, cloudError } from './errors';

type CachedImage = { expires: number } & ({ body: Buffer } | { error: CloudError });
type ImageJob = {
  key: string;
  url: string;
  icon: boolean;
  resolve: (body: Buffer) => void;
  reject: (error: CloudError) => void;
};

/** Only sanitized public catalog images; personal endpoints and credentials never enter this cache. */
export class CloudImages {
  private readonly cache = new Map<string, CachedImage>();
  private readonly pending = new Map<string, Promise<Buffer>>();
  private readonly queue: ImageJob[] = [];
  private bytes = 0;
  private active = 0;

  async get(url: string, icon: boolean, signal?: AbortSignal): Promise<Buffer> {
    if (signal?.aborted) throw new CloudError('CLOUD_CANCELLED', 409);
    const key = `${icon ? 'icon' : 'document'}:${url}`;
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      if ('error' in cached) throw cached.error;
      return cached.body;
    }
    if (cached) this.remove(key);
    let task = this.pending.get(key);
    if (!task) {
      if (this.pending.size >= 128) throw new CloudError('CLOUD_IMAGE_BUSY', 503);
      task = new Promise<Buffer>((resolve, reject) => {
        this.queue.push({ key, url, icon, resolve, reject });
      });
      this.pending.set(key, task);
      this.drain();
    }
    return this.wait(task, signal);
  }

  private remove(key: string): void {
    const cached = this.cache.get(key);
    if (cached && 'body' in cached) this.bytes -= cached.body.length;
    this.cache.delete(key);
  }

  private remember(key: string, entry: CachedImage): void {
    this.remove(key);
    this.cache.set(key, entry);
    if ('body' in entry) this.bytes += entry.body.length;
    while (this.cache.size > 256 || this.bytes > 32 * 1024 * 1024)
      this.remove(this.cache.keys().next().value!);
  }

  private drain(): void {
    while (this.active < 6 && this.queue.length) {
      const job = this.queue.shift()!;
      this.active++;
      void documentImage(job.url, undefined, job.icon)
        .then((body) => {
          this.remember(job.key, { body, expires: Date.now() + 3600_000 });
          job.resolve(body);
        })
        .catch((error) => {
          const failure = cloudError(error);
          const safe =
            failure.code === 'CLOUD_CANCELLED'
              ? new CloudError('CLOUD_IMAGE_UNAVAILABLE', 504)
              : failure;
          this.remember(job.key, { error: safe, expires: Date.now() + 30_000 });
          job.reject(safe);
        })
        .finally(() => {
          this.pending.delete(job.key);
          this.active--;
          this.drain();
        });
    }
  }

  private wait(task: Promise<Buffer>, signal?: AbortSignal): Promise<Buffer> {
    if (!signal) return task;
    return new Promise<Buffer>((resolve, reject) => {
      const cancel = () => reject(new CloudError('CLOUD_CANCELLED', 409));
      signal.addEventListener('abort', cancel, { once: true });
      task.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
      if (signal.aborted) cancel();
    });
  }
}
