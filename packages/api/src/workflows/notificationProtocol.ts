import { createHash, createHmac } from 'node:crypto';

export type NotificationProvider = 'dingtalk' | 'wecom';
export type NotificationMessage =
  | { type: 'text'; content: string }
  | { type: 'markdown'; title: string; content: string };
export type NotificationCredential =
  | { provider: 'dingtalk'; accessToken: string; signingSecret: string }
  | { provider: 'wecom'; key: string };
export type NotificationProtocolReceipt = {
  provider: NotificationProvider;
  status: 'DRY_RUN' | 'ACCEPTED' | 'REJECTED' | 'UNKNOWN';
  contentDigest: string;
  bytes: number;
  providerCode?: number;
};
/** Trusted injected transport must enforce redirect:error and the body limit. No default HTTP client. */
export type NotificationHTTP = (request: {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  redirect: 'error';
  maxResponseBytes: number;
  signal: AbortSignal;
}) => Promise<{ status: number; body: string }>;

export class NotificationProtocolError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'NotificationProtocolError';
  }
}

function payload(provider: NotificationProvider, message: NotificationMessage): string {
  if (!['dingtalk', 'wecom'].includes(provider))
    throw new NotificationProtocolError('NOTIFICATION_PROVIDER_INVALID');
  if (
    !['text', 'markdown'].includes(message.type) ||
    typeof message.content !== 'string' ||
    !message.content.trim() ||
    Buffer.byteLength(message.content, 'utf8') > (message.type === 'text' ? 2048 : 4096)
  )
    throw new NotificationProtocolError('NOTIFICATION_CONTENT_INVALID');
  if (message.type === 'markdown') {
    if (typeof message.title !== 'string' || !message.title.trim() || message.title.length > 160)
      throw new NotificationProtocolError('NOTIFICATION_TITLE_INVALID');
    return JSON.stringify({
      msgtype: 'markdown',
      markdown:
        provider === 'dingtalk'
          ? { title: message.title, text: message.content }
          : { content: message.content },
    });
  }
  return JSON.stringify({
    msgtype: 'text',
    text: { content: message.content },
    ...(provider === 'dingtalk' ? { at: { isAtAll: false } } : {}),
  });
}

function endpoint(provider: NotificationProvider, secret: NotificationCredential, now: number) {
  if (secret.provider !== provider || !Number.isSafeInteger(now) || now < 0)
    throw new NotificationProtocolError('NOTIFICATION_CREDENTIAL_INVALID');
  if (secret.provider === 'wecom') {
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(secret.key))
      throw new NotificationProtocolError('NOTIFICATION_CREDENTIAL_INVALID');
    const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/webhook/send');
    url.searchParams.set('key', secret.key);
    return url.href;
  }
  if (
    !/^[A-Za-z0-9_-]{1,512}$/.test(secret.accessToken) ||
    !secret.signingSecret ||
    Buffer.byteLength(secret.signingSecret, 'utf8') > 512
  )
    throw new NotificationProtocolError('NOTIFICATION_CREDENTIAL_INVALID');
  const timestamp = String(now);
  const signature = createHmac('sha256', secret.signingSecret)
    .update(`${timestamp}\n${secret.signingSecret}`, 'utf8')
    .digest('base64');
  const url = new URL('https://oapi.dingtalk.com/robot/send');
  url.searchParams.set('access_token', secret.accessToken);
  url.searchParams.set('timestamp', timestamp);
  url.searchParams.set('sign', signature);
  return url.href;
}

/** Unregistered protocol adapter. Connection ACL, encrypted secret storage and durable outbox are external. */
export async function runNotificationProtocol(input: {
  provider: NotificationProvider;
  message: NotificationMessage;
  mode?: 'dryrun' | 'send';
  credential?: NotificationCredential;
  http?: NotificationHTTP;
  authorize?: () => Promise<void>;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => number;
}): Promise<NotificationProtocolReceipt> {
  const body = payload(input.provider, input.message);
  const receipt = {
    provider: input.provider,
    contentDigest: createHash('sha256').update(body).digest('hex'),
    bytes: Buffer.byteLength(body, 'utf8'),
  };
  if (input.mode === undefined || input.mode === 'dryrun') return { ...receipt, status: 'DRY_RUN' };
  if (input.mode !== 'send' || !input.credential || !input.http || !input.authorize)
    throw new NotificationProtocolError('NOTIFICATION_SEND_NOT_CONFIGURED');
  if (input.signal?.aborted) throw new NotificationProtocolError('NOTIFICATION_CANCELLED');
  await input.authorize();
  if (input.signal?.aborted) throw new NotificationProtocolError('NOTIFICATION_CANCELLED');
  const url = endpoint(input.provider, input.credential, (input.now ?? Date.now)());
  const timeout = AbortSignal.timeout(Math.min(15000, Math.max(100, input.timeoutMs ?? 10000)));
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let abort: (() => void) | undefined;
  try {
    const pending = input.http({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body,
      redirect: 'error',
      maxResponseBytes: 16000,
      signal,
    });
    const response = await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(new NotificationProtocolError('NOTIFICATION_RECEIPT_UNKNOWN'));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
    if (response.status < 200 || response.status >= 300 || Buffer.byteLength(response.body) > 16000)
      return { ...receipt, status: 'UNKNOWN' };
    const value: unknown = JSON.parse(response.body);
    if (
      !value ||
      typeof value !== 'object' ||
      !('errcode' in value) ||
      !Number.isSafeInteger(value.errcode)
    )
      return { ...receipt, status: 'UNKNOWN' };
    const providerCode = value.errcode as number;
    return { ...receipt, status: providerCode === 0 ? 'ACCEPTED' : 'REJECTED', providerCode };
  } catch {
    // A request may already have reached the provider. Never expose its URL/error or blindly retry.
    return { ...receipt, status: 'UNKNOWN' };
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}
