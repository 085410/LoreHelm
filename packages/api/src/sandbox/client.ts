import { fetch } from 'undici';
import { sandboxHealth, sandboxResult } from './contract';
import type {
  SandboxBinding,
  SandboxCall,
  SandboxHealth,
  SandboxStart,
  SandboxResult,
} from './contract';

export class SkillExecutorClient {
  constructor(
    private readonly url: string = process.env.SKILL_EXECUTOR_URL ?? '',
    private readonly token: string = process.env.SKILL_EXECUTOR_TOKEN ?? '',
  ) {}

  configured(): boolean {
    return Boolean(this.url);
  }

  private endpoint(route: string): URL {
    const base = new URL(this.url);
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      !['127.0.0.1', '[::1]'].includes(base.hostname) ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash ||
      this.token.length < 32
    )
      throw new Error('SANDBOX_CONFIGURATION_INVALID');
    return new URL(route, base);
  }

  private async request(
    route: string,
    body?: object,
    signal?: AbortSignal,
    method = 'POST',
  ): Promise<object> {
    const response = await fetch(this.endpoint(route), {
      method: body ? method : 'GET',
      headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
      redirect: 'error',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.any([
        AbortSignal.timeout(route === '/v1/jobs' || route.endsWith('/execute') ? 110000 : 10000),
        ...(signal ? [signal] : []),
      ]),
    }).catch((error: Error) => {
      if (signal?.aborted) throw error;
      throw new Error(
        error.name === 'TimeoutError' ? 'SANDBOX_REQUEST_TIMEOUT' : 'SANDBOX_UNAVAILABLE',
      );
    });
    if (response.status === 204) return {};
    if (!response.body) throw new Error('SANDBOX_RESPONSE_INVALID');
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > 32 * 1024 * 1024) {
        await response.body.cancel().catch(() => undefined);
        throw new Error('SANDBOX_OUTPUT_LIMIT');
      }
      chunks.push(Buffer.from(chunk));
    }
    let value: { error?: unknown };
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error?: unknown };
    } catch {
      throw new Error(response.ok ? 'SANDBOX_RESPONSE_INVALID' : 'SANDBOX_HTTP_' + response.status);
    }
    if (!response.ok) {
      throw new Error(
        typeof value.error === 'string' && /^SANDBOX_[A-Z_]+$/.test(value.error)
          ? value.error
          : 'SANDBOX_HTTP_' + response.status,
      );
    }
    return value;
  }

  async health(signal?: AbortSignal, refresh = false): Promise<SandboxHealth | undefined> {
    if (!this.configured()) return undefined;
    const route = refresh ? '/v1/health?refresh=1' : '/v1/health';
    const receipt = await this.request(route, undefined, signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      // The headers may have arrived before a timeout or disconnect interrupts the body.
      if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))
        throw new Error('SANDBOX_REQUEST_TIMEOUT');
      if (error instanceof TypeError && error.message === 'terminated')
        throw new Error('SANDBOX_UNAVAILABLE');
      throw error;
    });
    return sandboxHealth.parse(receipt);
  }

  async create(start: SandboxStart, signal?: AbortSignal): Promise<void> {
    await this.request('/v1/jobs', start, signal);
  }

  async execute(id: string, call: SandboxCall, signal?: AbortSignal): Promise<SandboxResult> {
    return sandboxResult.parse(
      await this.request('/v1/jobs/' + encodeURIComponent(id) + '/execute', call, signal),
    );
  }

  async cancel(id: string, binding: SandboxBinding): Promise<void> {
    await this.request('/v1/jobs/' + encodeURIComponent(id), binding, undefined, 'DELETE');
  }
}
