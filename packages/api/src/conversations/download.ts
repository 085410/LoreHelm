import { z } from 'zod';
import type { FileMethods, IMongoFile } from '@lorehelm/data-schemas';
import type { Request, Response } from 'express';
import type { ConversationPdfDatabase } from './pdf';
import type { ServerRequest } from '~/types';
import {
  conversationPdfSnapshot,
  conversationPdfHtml,
  renderConversationPdf,
  conversationPdfFilename,
  ConversationPdfError,
} from './pdf';

const options = z.object({ leafId: z.string().min(1).max(200).optional() }).strict();
const active = new Set<string>();
export function createConversationPdfHandler(deps: {
  db: ConversationPdfDatabase & Pick<FileMethods, 'getFilesForTenant'>;
  isGenerating: (conversationId: string, userId: string) => Promise<boolean>;
  readImage: (req: Request, file: IMongoFile) => Promise<Buffer>;
}): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    const userId = (req as ServerRequest).user?.id;
    const tenantId = (req as ServerRequest).user?.tenantId;
    if (!userId || !tenantId) {
      res.status(401).json({ code: 'EXPORT_UNAUTHORIZED', message: '请重新登录后再导出。' });
      return;
    }
    const parsed = options.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ code: 'EXPORT_OPTIONS_INVALID', message: '导出参数无效，请刷新后重试。' });
      return;
    }
    const key = `${tenantId}:${userId}`;
    if (active.has(key) || active.size >= 3) {
      res.status(409).json({ code: 'EXPORT_BUSY', message: '正在导出 PDF，请稍候再试。' });
      return;
    }
    active.add(key);
    try {
      const conversationId = String(req.params.conversationId);
      const { snapshot } = await conversationPdfSnapshot(deps.db, {
        userId,
        userName: (req as ServerRequest).user?.name,
        tenantId,
        conversationId,
        leafId: parsed.data.leafId,
        isGenerating: () => deps.isGenerating(conversationId, userId),
      });
      const html = await conversationPdfHtml(snapshot, async (src, fileId) => {
        const files = await deps.db.getFilesForTenant(tenantId, {
          user: userId,
          ...(fileId ? { file_id: fileId } : { filepath: src }),
        });
        const file = files?.[0];
        if (!file || !file.type?.startsWith('image/'))
          throw new ConversationPdfError(
            'EXPORT_IMAGE_UNAVAILABLE',
            '有一张会话图片暂时无法读取，未生成不完整文件，请稍后重试。',
          );
        return deps.readImage(req, file);
      });
      const pdf = await renderConversationPdf(html);
      const filename = conversationPdfFilename(snapshot.title);
      res.set({
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="conversation.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      });
      res.send(pdf);
    } catch (error) {
      const failure =
        error instanceof ConversationPdfError
          ? error
          : new ConversationPdfError(
              'EXPORT_FAILED',
              'PDF 导出失败，会话仍已保留，请稍后重试。',
              503,
            );
      res.status(failure.status).json({ code: failure.code, message: failure.message });
    } finally {
      active.delete(key);
    }
  };
}
