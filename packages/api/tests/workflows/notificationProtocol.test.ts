import {
  runNotificationProtocol,
  NotificationProtocolError,
} from '../../src/workflows/notificationProtocol';
import type { NotificationHTTP } from '../../src/workflows/notificationProtocol';

const credential = {
  provider: 'dingtalk' as const,
  accessToken: 'synthetic-notification-token',
  signingSecret: 'SEC-notification-fixture',
};
const message = { type: 'text' as const, content: '隔离协议测试，不会发送到外部服务。' };
const now = () => 1793260800000;
const authorize = jest.fn(async () => undefined);
const http = jest.fn<ReturnType<NotificationHTTP>, Parameters<NotificationHTTP>>();
beforeEach(() => {
  authorize.mockReset().mockResolvedValue(undefined);
  http.mockReset().mockResolvedValue({ status: 200, body: '{"errcode":0,"errmsg":"ok"}' });
});

test('defaults to dryrun without resolving credentials, checking send grants or issuing HTTP', async () => {
  const receipt = await runNotificationProtocol({ provider: 'dingtalk', message, http, authorize });
  expect(receipt).toMatchObject({ provider: 'dingtalk', status: 'DRY_RUN' });
  expect(receipt.contentDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(http).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
});

test('signs DingTalk against an independently generated fixture vector and fixed official endpoint', async () => {
  const receipt = await runNotificationProtocol({
    provider: 'dingtalk',
    message,
    mode: 'send',
    credential,
    http,
    authorize,
    now,
  });
  expect(receipt.status).toBe('ACCEPTED');
  const request = http.mock.calls[0][0];
  const url = new URL(request.url);
  expect(url.origin + url.pathname).toBe('https://oapi.dingtalk.com/robot/send');
  expect(url.searchParams.get('timestamp')).toBe('1793260800000');
  // Python stdlib hmac/hashlib vector; synthetic signing material only.
  expect(url.searchParams.get('sign')).toBe('2lz1Rb/U5ZTQh2+mrg6VIMuu1BaaSR+BBqawnhD+bC4=');
  expect(request.redirect).toBe('error');
  expect(request.maxResponseBytes).toBe(16000);
  expect(JSON.parse(request.body)).toEqual({
    msgtype: 'text',
    text: { content: message.content },
    at: { isAtAll: false },
  });
  expect(request.body).not.toContain(credential.accessToken);
  expect(JSON.stringify(receipt)).not.toContain(credential.signingSecret);
  expect(JSON.stringify(receipt)).not.toContain('http');
});

test('builds the distinct WeCom markdown shape without DingTalk fields', async () => {
  await runNotificationProtocol({
    provider: 'wecom',
    message: { type: 'markdown', title: 'Summary', content: '**controlled**' },
    mode: 'send',
    credential: { provider: 'wecom', key: 'synthetic-wecom-key' },
    http,
    authorize,
    now,
  });
  const request = http.mock.calls[0][0];
  expect(new URL(request.url).origin).toBe('https://qyapi.weixin.qq.com');
  expect(new URL(request.url).pathname).toBe('/cgi-bin/webhook/send');
  expect(JSON.parse(request.body)).toEqual({
    msgtype: 'markdown',
    markdown: { content: '**controlled**' },
  });
});

test('rejects missing send configuration, credential-provider mismatch, malicious token and revoked grants before HTTP', async () => {
  await expect(
    runNotificationProtocol({ provider: 'dingtalk', message, mode: 'send' }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_SEND_NOT_CONFIGURED' });
  await expect(
    runNotificationProtocol({
      provider: 'wecom',
      message,
      mode: 'send',
      credential,
      http,
      authorize,
    }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_CREDENTIAL_INVALID' });
  await expect(
    runNotificationProtocol({
      provider: 'dingtalk',
      message,
      mode: 'send',
      credential: { ...credential, accessToken: 'https://internal.invalid/?key=bad' },
      http,
      authorize,
    }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_CREDENTIAL_INVALID' });
  authorize.mockRejectedValue(new NotificationProtocolError('NOTIFICATION_FORBIDDEN'));
  await expect(
    runNotificationProtocol({
      provider: 'dingtalk',
      message,
      mode: 'send',
      credential,
      http,
      authorize,
    }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_FORBIDDEN' });
  expect(http).not.toHaveBeenCalled();
});

test('uses UTF-8 byte limits and performs no implicit splitting or repeated sends', async () => {
  await expect(
    runNotificationProtocol({
      provider: 'wecom',
      message: { type: 'text', content: '中'.repeat(683) },
    }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_CONTENT_INVALID' });
  await expect(
    runNotificationProtocol({
      provider: 'wecom',
      message: { type: 'markdown', title: 'Report', content: '中'.repeat(1366) },
    }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_CONTENT_INVALID' });
  expect(http).not.toHaveBeenCalled();
});

test.each([
  [200, '{"errcode":93000,"errmsg":"synthetic vendor rejection"}', 'REJECTED'],
  [200, '{"errcode":"0"}', 'UNKNOWN'],
  [200, '{"ok":true}', 'UNKNOWN'],
  [200, '<html>gateway</html>', 'UNKNOWN'],
  [302, '{"errcode":0}', 'UNKNOWN'],
  [503, '{"errcode":0}', 'UNKNOWN'],
  [200, ' '.repeat(16001), 'UNKNOWN'],
] as const)(
  'classifies HTTP %s vendor receipt without reflecting secret-bearing response content',
  async (status, body, expected) => {
    http.mockResolvedValue({ status, body });
    const result = await runNotificationProtocol({
      provider: 'dingtalk',
      message,
      mode: 'send',
      credential,
      http,
      authorize,
      now,
    });
    expect(result.status).toBe(expected);
    expect(JSON.stringify(result)).not.toContain('synthetic vendor');
    expect(http).toHaveBeenCalledTimes(1);
  },
);

test('transport failure and cancellation after dispatch stay UNKNOWN without a retry', async () => {
  http.mockRejectedValue(new Error('https://vendor.invalid/?key=must-never-be-reflected'));
  const result = await runNotificationProtocol({
    provider: 'dingtalk',
    message,
    mode: 'send',
    credential,
    http,
    authorize,
  });
  expect(result.status).toBe('UNKNOWN');
  expect(JSON.stringify(result)).not.toContain('key');
  expect(http).toHaveBeenCalledTimes(1);
  const controller = new AbortController();
  http.mockReset().mockImplementation(async () => {
    controller.abort();
    return new Promise(() => undefined);
  });
  await expect(
    runNotificationProtocol({
      provider: 'dingtalk',
      message,
      mode: 'send',
      credential,
      http,
      authorize,
      signal: controller.signal,
    }),
  ).resolves.toMatchObject({ status: 'UNKNOWN' });
  expect(http).toHaveBeenCalledTimes(1);
});

test('honors bounded timeout even when the injected HTTP transport does not settle', async () => {
  http.mockImplementation(async () => new Promise(() => undefined));
  await expect(
    runNotificationProtocol({
      provider: 'dingtalk',
      message,
      mode: 'send',
      credential,
      http,
      authorize,
      timeoutMs: 100,
    }),
  ).resolves.toMatchObject({ status: 'UNKNOWN' });
  expect(http).toHaveBeenCalledTimes(1);
});

test('a cancellation already visible before dispatch does not claim a sent or unknown operation', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    runNotificationProtocol({
      provider: 'dingtalk',
      message,
      mode: 'send',
      credential,
      http,
      authorize,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ code: 'NOTIFICATION_CANCELLED' });
  expect(http).not.toHaveBeenCalled();
});
