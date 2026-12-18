import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import type { Request, Response } from 'express';
import type { IntegrationChannelRecord } from '@lorehelm/data-schemas';
import { IntegrationError } from './errors';

const ipRule = z
  .string()
  .trim()
  .refine((value) => {
    const [address, prefix, extra] = value.split('/');
    const version = isIP(address);
    if (!version || extra !== undefined) return false;
    return (
      prefix === undefined || (/^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128))
    );
  }, '请填写有效的 IP 地址或网段。');
const originRule = z
  .string()
  .trim()
  .transform((value, context) => {
    try {
      const url = new URL(value);
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      )
        throw new Error('INVALID_ORIGIN');
      return url.origin;
    } catch {
      context.addIssue({ code: 'custom', message: '请填写网页来源，例如 https://example.com。' });
      return z.NEVER;
    }
  });
export const integrationAccessSchema = z.object({
  accessMode: z.enum(['key', 'allowlist']).default('key'),
  allowedOrigins: z.array(originRule).max(30).default([]),
  allowedIps: z.array(ipRule).max(30).default([]),
});
export function validateIntegrationAccess(channel: {
  accessMode?: 'key' | 'allowlist';
  allowedOrigins?: string[];
  allowedIps?: string[];
}): void {
  if (channel.accessMode !== 'allowlist') return;
  if (!channel.allowedIps?.length)
    throw new IntegrationError('INTEGRATION_ALLOWLIST_REQUIRED', 400, '请配置允许访问的 IP 地址。');
}
export function assertIntegrationSource(req: Request, channel: IntegrationChannelRecord): void {
  if (channel.accessMode !== 'allowlist') return;
  validateIntegrationAccess(channel);
  const rules = new BlockList();
  for (const rule of channel.allowedIps ?? []) {
    const [address, prefix] = rule.split('/');
    const family = isIP(address) === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) rules.addAddress(address, family);
    else rules.addSubnet(address, Number(prefix), family);
  }
  const peer = (req.socket?.remoteAddress ?? '').replace(/^::ffff:(?=\d+\.)/, '');
  if (!isIP(peer) || !rules.check(peer, isIP(peer) === 4 ? 'ipv4' : 'ipv6'))
    throw new IntegrationError('INTEGRATION_SOURCE_DENIED', 403, '当前地址未获准访问此接入。');
  const origin = req.headers.origin;
  if (origin && !channel.allowedOrigins?.includes(origin))
    throw new IntegrationError('INTEGRATION_ORIGIN_DENIED', 403, '当前网页未获准访问此接入。');
}
export function integrationCors(req: Request, res: Response): void {
  if (!req.headers.origin) return;
  res.vary('Origin');
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID, Authorization');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Access-Control-Max-Age', '600');
}
