import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getTenantId } from '@lorehelm/data-schemas';
import type { IMessage, IMongoFile, IUser } from '@lorehelm/data-schemas';
import type { IntegrationFile } from '@lorehelm/data-provider';
import type { Request, Response } from 'express';
import { IntegrationError } from './errors';

export function createIntegrationAttachments(deps: {
  find: (userId: string, tenantId: string, ids: string[]) => Promise<IMongoFile[]>;
  open: (req: Request, file: IMongoFile) => Promise<Readable | Buffer>;
}): {
  files(userId: string, message: IMessage, base: string): Promise<IntegrationFile[]>;
  download(req: Request, res: Response, fileId: string): Promise<void>;
} {
  async function owned(userId: string, ids: string[]) {
    const tenantId = getTenantId();
    if (!tenantId)
      throw new IntegrationError('INTEGRATION_IDENTITY_REQUIRED', 401, '执行账号不可用。');
    const rows = await deps.find(userId, tenantId, ids);
    return rows.filter(
      (row) =>
        String(row.user) === userId &&
        row.tenantId === tenantId &&
        (!row.expiredAt || row.expiredAt.getTime() > Date.now()) &&
        (!row.expiresAt || row.expiresAt.getTime() > Date.now()),
    );
  }
  return {
    async files(userId: string, message: IMessage, base: string): Promise<IntegrationFile[]> {
      const ids = new Set<string>();
      for (const item of [...(message.files ?? []), ...(message.attachments ?? [])]) {
        if (typeof item === 'string') {
          ids.add(item);
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const file = item as { file_id?: string; fileId?: string };
        if (typeof file.file_id === 'string') ids.add(file.file_id);
        else if (typeof file.fileId === 'string') ids.add(file.fileId);
      }
      if (!ids.size) return [];
      return (await owned(userId, [...ids])).map((file) => ({
        fileId: file.file_id,
        fileName: file.filename,
        contentType: file.type || 'application/octet-stream',
        size: file.bytes,
        downloadUrl: `${base}/files/${encodeURIComponent(file.file_id)}`,
      }));
    },
    async download(req: Request, res: Response, fileId: string) {
      const userId = (req.user as IUser)?.id;
      const file = userId ? (await owned(userId, [fileId]))[0] : undefined;
      if (!file)
        throw new IntegrationError('INTEGRATION_FILE_NOT_FOUND', 404, '附件不存在或已过期。');
      if (file.source === 'execute_code') {
        const ref = file.metadata?.codeEnvRef;
        if (!ref || ref.kind !== 'user' || ref.id !== userId)
          throw new IntegrationError('INTEGRATION_FILE_FORBIDDEN', 403, '附件不属于该执行账号。');
      }
      const data = await deps.open(req, file);
      res.set({
        'Content-Type': file.type || 'application/octet-stream',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.filename.replace(/[\r\n/\\]/g, '_')).replace(/'/g, '%27')}`,
        'X-Content-Type-Options': 'nosniff',
      });
      if (Buffer.isBuffer(data)) {
        res.send(data);
        return;
      }
      await pipeline(data, res);
    },
  };
}
