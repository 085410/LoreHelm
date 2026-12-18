jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { PassThrough, Writable } from 'node:stream';
import { cloudFetch, assertPublicCloudHost } from '../../src/cloud/http';

afterEach(() => jest.restoreAllMocks());
test('all DNS answers are checked before either direct or proxy transport is opened', async () => {
  const dial = jest.spyOn(https, 'request');
  for (const records of [
    [{ address: '127.0.0.1', family: 4 }],
    [
      { address: '8.8.8.8', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ],
    [{ address: 'fd00::1', family: 6 }],
  ]) {
    (lookup as jest.Mock).mockResolvedValueOnce(records);
    await expect(cloudFetch('https://public-name.example.com/mcp')).rejects.toMatchObject({
      code: 'CLOUD_TARGET_BLOCKED',
    });
  }
  expect(dial).not.toHaveBeenCalled();
});
test('DNS is pinned through inherited proxy CONNECT; redirects are rejected and cookies are not forwarded', async () => {
  (lookup as jest.Mock).mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  const dial = jest.spyOn(https, 'request').mockImplementation(((options, callback) => {
    const request = new Writable({
      write(_data, _encoding, done) {
        done();
      },
    });
    request.on('finish', () => {
      const response = Object.assign(new PassThrough(), {
        statusCode: 302,
        headers: { location: 'https://127.0.0.1/mcp' },
      });
      callback(response);
      response.end();
    });
    return request;
  }) as never);
  await expect(
    cloudFetch('https://public-name.example.com/mcp', {
      headers: { Cookie: 'private-session', Host: 'forged-host' },
    }),
  ).rejects.toMatchObject({ code: 'CLOUD_REDIRECT_BLOCKED' });
  const options = dial.mock.calls[0][0] as unknown as {
    hostname: string;
    servername: string;
    headers: object;
  };
  expect(options.hostname).toBe('8.8.8.8');
  expect(options.servername).toBe('public-name.example.com');
  expect(options.headers).toEqual({ host: 'public-name.example.com' });
});

test('OAuth browser authorization targets are also checked for private DNS answers', async () => {
  (lookup as jest.Mock).mockResolvedValue([{ address: '169.254.169.254', family: 4 }]);
  await expect(
    assertPublicCloudHost('https://authorization.example.com/authorize'),
  ).rejects.toMatchObject({ code: 'CLOUD_TARGET_BLOCKED' });
});

test('private endpoint paths and query secrets are removed from automatic HTTP telemetry only inside the cloud transport', async () => {
  const { context } = await import('@opentelemetry/api');
  const { AsyncLocalStorageContextManager } = await import('@opentelemetry/context-async-hooks');
  const { privateOutboundEndpointAttributes } = await import('../../src/telemetry/privateOutbound');
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  (lookup as jest.Mock).mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  let attributes: object | undefined;
  jest.spyOn(https, 'request').mockImplementation(((options, callback) => {
    attributes = privateOutboundEndpointAttributes();
    const outgoing = new Writable({
      write(_data, _encoding, done) {
        done();
      },
    });
    outgoing.on('finish', () => {
      const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
      callback(response);
      response.end('{}');
    });
    return outgoing;
  }) as never);
  try {
    const response = await cloudFetch(
      'https://provider.example.com/private-account-secret/mcp?key=fixture-query-key',
    );
    await response.text();
    expect(JSON.stringify(attributes)).not.toMatch(
      /private-account-secret|fixture-query-key|provider.example.com/,
    );
    expect(attributes).toMatchObject({ 'lorehelm.source_kind': 'PERSONAL_PUBLIC_MCP' });
    expect(privateOutboundEndpointAttributes()).toBeUndefined();
  } finally {
    context.disable();
  }
});

test('cancelling a Streamable HTTP SSE body while a pull is pending cannot close its controller twice', async () => {
  (lookup as jest.Mock).mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
  const response = Object.assign(new PassThrough(), {
    statusCode: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
  jest.spyOn(https, 'request').mockImplementation(((_options, callback) => {
    const request = new Writable({
      write(_data, _encoding, done) {
        done();
      },
    });
    request.on('finish', () => callback(response));
    return request;
  }) as never);
  const result = await cloudFetch('https://public.example.com/mcp');
  expect(result.headers.get('content-type')).toBe('text/event-stream');
  const reader = result.body!.getReader();
  const read = reader.read();
  await reader.cancel();
  expect(await read).toEqual({ done: true, value: undefined });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(response.destroyed).toBe(true);
});
