import { z } from 'zod';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Marked, Renderer } from 'marked';
import { randomUUID } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { readResultTables, parseRateChartSpec, splitPollutants } from '@lorehelm/data-provider';
import type {
  ConversationMethods,
  MessageMethods,
  IConversation,
  IMessage,
} from '@lorehelm/data-schemas';
import { getResultTablePage } from '../agents/dataset';
import { renderRateChart } from '../sandbox/charts';

const textPart = z.object({
  type: z.literal('text'),
  text: z.union([z.string(), z.object({ value: z.string() })]),
});
const imagePart = z.object({
  type: z.string(),
  image_url: z.union([z.string(), z.object({ url: z.string() })]).optional(),
  image_file: z.object({ file_id: z.string() }).optional(),
});
const attachment = z.object({
  file_id: z.string().optional(),
  filename: z.string().optional(),
  filepath: z.string().optional(),
  type: z.string().optional(),
});
export class ConversationPdfError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 409,
  ) {
    super(message);
  }
}
export interface ConversationPdfMessage {
  id: string;
  parent?: string | null;
  name: string;
  time: string;
  markdown: string;
  attachments: Array<{ id?: string; name: string; image?: string }>;
}
export interface ConversationPdfSnapshot {
  title: string;
  exportedAt: string;
  messages: ConversationPdfMessage[];
}
export type ConversationPdfDatabase = Pick<ConversationMethods, 'getConvo'> &
  Pick<MessageMethods, 'getMessages'>;
const escape = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const formatPollutantHtml = (escapedText: string): string =>
  splitPollutants(escapedText)
    .map(({ text, subscript }) => (subscript ? `<sub>${text}</sub>` : text))
    .join('');
const literalTextTags = new Set(['code', 'pre', 'sub', 'sup']);
const tableCell = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|]/g, '\\$&')
    .replace(/\r?\n/g, '<br>');

export function selectedConversationBranch(messages: IMessage[], leafId?: string): IMessage[] {
  const byId = new Map(messages.map((message) => [message.messageId, message]));
  const parents = new Set(messages.map((message) => message.parentMessageId));
  const leaves = messages.filter((message) => !parents.has(message.messageId));
  const last = leafId ? byId.get(leafId) : leaves.at(-1);
  if (!last)
    throw new ConversationPdfError('EXPORT_BRANCH_INVALID', '当前分支暂时无法读取，请刷新后重试。');
  const branch: IMessage[] = [];
  const seen = new Set<string>();
  let cursor: IMessage | undefined = last;
  while (cursor) {
    if (seen.has(cursor.messageId))
      throw new ConversationPdfError(
        'EXPORT_BRANCH_INVALID',
        '当前分支存在异常关联，无法完整导出。',
      );
    seen.add(cursor.messageId);
    branch.push(cursor);
    const parent: string | null | undefined = cursor.parentMessageId;
    if (!parent || parent === '00000000-0000-0000-0000-000000000000') break;
    cursor = byId.get(parent);
    if (!cursor)
      throw new ConversationPdfError(
        'EXPORT_BRANCH_INCOMPLETE',
        '当前分支缺少历史消息，暂时无法完整导出。',
      );
  }
  return branch.reverse();
}

export async function conversationPdfSnapshot(
  db: ConversationPdfDatabase,
  input: {
    userId: string;
    tenantId: string;
    conversationId: string;
    leafId?: string;
    userName?: string;
    isGenerating: () => Promise<boolean>;
  },
): Promise<{ snapshot: ConversationPdfSnapshot; conversation: IConversation }> {
  const conversation = await db.getConvo(input.userId, input.conversationId);
  if (
    !conversation ||
    conversation.user !== input.userId ||
    conversation.tenantId !== input.tenantId
  )
    throw new ConversationPdfError('EXPORT_NOT_FOUND', '会话不存在或无权访问。', 404);
  if (await input.isGenerating())
    throw new ConversationPdfError('EXPORT_GENERATING', '会话正在生成，请待回答完成后再导出 PDF。');
  const messages = await db.getMessages(
    { user: input.userId, tenantId: input.tenantId, conversationId: input.conversationId },
    undefined,
    { sort: { createdAt: 1, _id: 1 }, limit: 10001 },
  );
  if (!messages.length)
    throw new ConversationPdfError('EXPORT_EMPTY', '当前会话尚无已保存的内容。');
  if (messages.length > 10000)
    throw new ConversationPdfError(
      'EXPORT_SIZE_LIMIT',
      '会话过大，本次无法完整导出，请稍后重试或联系管理员。',
      413,
    );
  const branch = selectedConversationBranch(messages, input.leafId);
  const visible: ConversationPdfMessage[] = [];
  for (const message of branch) {
    if (
      !message.isCreatedByUser &&
      ['system', 'tool', 'developer'].includes((message.sender || '').toLowerCase())
    )
      continue;
    const texts: string[] = message.unfinished
      ? ['> 此回答已停止或未完成；以下为当前已保存的内容。']
      : [];
    const files: ConversationPdfMessage['attachments'] = [];
    if (message.content?.length) {
      for (const part of message.content) {
        const text = textPart.safeParse(part);
        if (text.success)
          texts.push(typeof text.data.text === 'string' ? text.data.text : text.data.text.value);
        const image = imagePart.safeParse(part);
        if (image.success && image.data.type === 'image_url' && image.data.image_url) {
          const url =
            typeof image.data.image_url === 'string'
              ? image.data.image_url
              : image.data.image_url.url;
          files.push({ name: '会话图片', image: url });
        }
        if (image.success && image.data.type === 'image_file' && image.data.image_file)
          files.push({
            name: '会话图片',
            id: image.data.image_file.file_id,
            image: image.data.image_file.file_id,
          });
      }
    } else if (message.text) texts.push(message.text);
    for (const value of [...(message.files ?? []), ...(message.attachments ?? [])]) {
      const parsed = attachment.safeParse(value);
      if (!parsed.success) continue;
      const f = parsed.data;
      files.push({
        id: f.file_id,
        name: f.filename || f.file_id || '附件',
        image: f.type?.startsWith('image/') ? f.filepath : undefined,
      });
    }
    for (const table of readResultTables(message.metadata?.resultTables)) {
      if (table.rowCount > 100000)
        throw new ConversationPdfError('EXPORT_SIZE_LIMIT', '查询明细过大，无法完整导出。', 413);
      const rows: string[] = [];
      let offset = 0;
      let tableBytes = 0;
      let columns: string[] = [];
      while (offset < table.rowCount) {
        const page = await getResultTablePage({
          tenantId: input.tenantId,
          user: input.userId,
          conversationId: input.conversationId,
          messageId: message.messageId,
          id: table.id,
          offset: String(offset),
          pageSize: '100',
        });
        if (!page || !page.rows.length)
          throw new ConversationPdfError(
            'EXPORT_TABLE_UNAVAILABLE',
            '查询明细暂时无法完整读取，请稍后重试。',
          );
        if (page.rowCount !== table.rowCount)
          throw new ConversationPdfError(
            'EXPORT_SNAPSHOT_CHANGED',
            '查询明细已变化，请刷新会话后重新导出。',
          );
        columns = page.columns;
        for (const row of page.rows) {
          const line = '|' + row.map((cell) => tableCell(String(cell ?? '—'))).join('|') + '|';
          tableBytes += Buffer.byteLength(line);
          if (tableBytes > 16 * 1024 * 1024)
            throw new ConversationPdfError(
              'EXPORT_SIZE_LIMIT',
              '查询明细过大，无法完整导出。',
              413,
            );
          rows.push(line);
        }
        offset += page.rows.length;
      }
      if (columns.length)
        texts.push(
          '### ' +
            table.title +
            '\n\n|' +
            columns.map(tableCell).join('|') +
            '|\n|' +
            columns.map(() => '---').join('|') +
            '|\n' +
            rows.join('\n'),
        );
    }
    if (message.quotes?.length)
      texts.unshift(
        '引用内容：\n\n' +
          message.quotes
            .map(
              (quote) =>
                '> ' + quote.replace(/[\\`*{}_[\]<>#+.!|~-]/g, '\\$&').replace(/\r?\n/g, '\n> '),
            )
            .join('\n\n'),
      );
    visible.push({
      id: message.messageId,
      parent: message.parentMessageId,
      name: message.isCreatedByUser ? input.userName || '用户' : message.sender || 'LoreHelm',
      time: message.createdAt?.toISOString() || '',
      markdown: texts.join('\n\n'),
      attachments: files,
    });
  }
  if (await input.isGenerating())
    throw new ConversationPdfError('EXPORT_GENERATING', '会话正在生成，请待回答完成后再导出 PDF。');
  const current = await db.getConvo(input.userId, input.conversationId);
  const revisions = await db.getMessages(
    { user: input.userId, tenantId: input.tenantId, conversationId: input.conversationId },
    'messageId parentMessageId updatedAt',
    { sort: { createdAt: 1, _id: 1 }, limit: 10001 },
  );
  if (
    !current ||
    current.title !== conversation.title ||
    current.updatedAt?.getTime() !== conversation.updatedAt?.getTime() ||
    revisions.length !== messages.length ||
    revisions.some(
      (revision, index) =>
        revision.messageId !== messages[index].messageId ||
        revision.parentMessageId !== messages[index].parentMessageId ||
        revision.updatedAt?.getTime() !== messages[index].updatedAt?.getTime(),
    )
  )
    throw new ConversationPdfError(
      'EXPORT_SNAPSHOT_CHANGED',
      '会话内容已变化，请待修改或回答完成后重新导出。',
    );
  return {
    conversation,
    snapshot: {
      title: conversation.title || '会话',
      exportedAt: new Date().toISOString(),
      messages: visible,
    },
  };
}

export async function conversationPdfHtml(
  snapshot: ConversationPdfSnapshot,
  readImage: (src: string, fileId?: string) => Promise<Buffer>,
): Promise<string> {
  const sections: string[] = [];
  const resolveImage = async (src: string, fileId?: string): Promise<Buffer> => {
    if (!src.startsWith('data:')) return readImage(src, fileId);
    const embedded = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
    if (!embedded || src.length > 16 * 1024 * 1024)
      throw new ConversationPdfError(
        'EXPORT_IMAGE_UNAVAILABLE',
        '有一张会话图片无法完整读取，请检查后重试。',
      );
    return conversationImageBytes(
      (async function* () {
        yield Buffer.from(embedded[1], 'base64');
      })(),
    );
  };
  let assetBytes = 0;
  const inline = (image: Buffer): string => {
    assetBytes += image.length;
    if (assetBytes > 32 * 1024 * 1024)
      throw new ConversationPdfError(
        'EXPORT_SIZE_LIMIT',
        '会话图片和图表过大，无法完整导出。',
        413,
      );
    return image.toString('base64');
  };
  let bytes = 0;
  for (const message of snapshot.messages) {
    bytes += Buffer.byteLength(message.markdown);
    if (bytes > 16 * 1024 * 1024)
      throw new ConversationPdfError('EXPORT_SIZE_LIMIT', '会话过大，无法完整导出。', 413);
    const replacements = new Map<string, string>();
    const renderer = new Renderer();
    renderer.code = ({ text, lang }) => {
      if (lang !== 'ratechart' && lang !== 'chart')
        return `<pre><code>${escape(text)}</code></pre>`;
      const key = `LOREHELM_CHART_${randomUUID()}_END`;
      replacements.set(key, text);
      return `<p>${key}</p>`;
    };
    renderer.image = ({ href, text }) => `<img src="${escape(href)}" alt="${escape(text)}">`;
    const parser = new Marked({
      renderer,
      gfm: true,
      breaks: false,
      extensions: [
        {
          name: 'rateSub',
          level: 'inline',
          start: (src) => src.indexOf('~'),
          tokenizer(src) {
            const match = /^~(?!~)([^~\n]+)~/.exec(src);
            if (match) return { type: 'rateSub', raw: match[0], text: match[1] };
          },
          renderer: (token) => '<sub>' + escape(token.text) + '</sub>',
        },
        {
          name: 'rateSup',
          level: 'inline',
          start: (src) => src.indexOf('^'),
          tokenizer(src) {
            const match = /^\^([^\n^]+)\^/.exec(src);
            if (match) return { type: 'rateSup', raw: match[0], text: match[1] };
          },
          renderer: (token) => '<sup>' + escape(token.text) + '</sup>',
        },
      ],
    });
    let html = await parser.parse(message.markdown);
    html = sanitizeHtml(html, {
      allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'sup', 'sub'],
      allowedAttributes: { a: ['href'], img: ['src', 'alt'] },
      allowedSchemes: ['http', 'https'],
      allowedSchemesByTag: { img: ['http', 'https', 'data'] },
      allowProtocolRelative: false,
      textFilter: (text, tag) => (literalTextTags.has(tag) ? text : formatPollutantHtml(text)),
    });
    const imageSources = [...html.matchAll(/<img src="([^"]+)"[^>]*>/g)];
    for (const match of imageSources) {
      const src = match[1].replace(/&amp;/g, '&');
      const image = await resolveImage(src);
      html = html.replace(
        match[0],
        `<img alt="会话图片" src="data:image/png;base64,${inline(image)}">`,
      );
    }
    for (const [key, source] of replacements) {
      let png: Buffer;
      try {
        png = await renderRateChart(source, 'standard');
      } catch {
        throw new ConversationPdfError(
          'EXPORT_CHART_INVALID',
          '会话中有图表暂时无法完整渲染，请刷新图表后重试。',
        );
      }
      const spec = parseRateChartSpec(source);
      const circular = spec?.type === 'radar' || spec?.type === 'windRose';
      html = html.replace(
        `<p>${key}</p>`,
        `<figure${circular ? ' class="circular"' : ''}><figcaption>${formatPollutantHtml(escape(spec?.title || '业务图表'))}</figcaption><img alt="业务图表" src="data:image/png;base64,${inline(png)}"></figure>`,
      );
    }
    html = html.replace(/(?:<figure class="circular">[\s\S]*?<\/figure>\s*){2,}/g, (group) => {
      const figures = group.match(/<figure class="circular">[\s\S]*?<\/figure>/g) || [];
      const rows: string[] = [];
      for (let index = 0; index < figures.length; index += 2)
        rows.push(`<div class="chart-grid">${figures.slice(index, index + 2).join('')}</div>`);
      return rows.join('');
    });
    for (const file of message.attachments) {
      if (file.image)
        html += `<figure><img alt="${escape(file.name)}" src="data:image/png;base64,${inline(await resolveImage(file.image, file.id))}"></figure>`;
    }
    const refs = message.attachments
      .filter((file) => !file.image)
      .map((file) => `<li>${escape(file.name)}（附件本体未嵌入）</li>`)
      .join('');
    sections.push(
      `<section><header><strong>${escape(message.name)}</strong><time>${escape(message.time)}</time></header><article>${html}${refs ? `<aside>附件引用<ul>${refs}</ul></aside>` : ''}</article></section>`,
    );
  }
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escape(snapshot.title)}</title><style>
  @page{size:A4;margin:16mm 15mm 18mm;@bottom-center{content:"LoreHelm · " counter(page);font:9pt sans-serif;color:#718096}}
  *{box-sizing:border-box}body{font-family:"Noto Sans CJK SC","Noto Sans CJK JP","Noto Sans",sans-serif;color:#1e293b;background:white;font-size:10.5pt;line-height:1.75;overflow-wrap:anywhere}h1{font-size:22pt;margin:0 0 6mm}h2{font-size:16pt}h3{font-size:13pt}h1,h2,h3,h4{break-after:avoid}body>p{font-size:9pt;color:#64748b}section{margin:8mm 0}header{display:flex;justify-content:space-between;border-bottom:1px solid #dce3ed;padding-bottom:2mm;break-after:avoid}time{font-size:8pt;color:#64748b;margin-left:4mm}p{margin:3mm 0}table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:9pt;break-inside:auto}thead{display:table-header-group}tr{break-inside:avoid}td,th{border:1px solid #cbd5e1;padding:2mm;word-break:break-word}th{background:#edf2f7}pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;background:#f5f7fa;border:1px solid #dce3ed;padding:3mm;font-size:8.5pt;break-inside:auto}code{font-family:"DejaVu Sans Mono","Noto Sans Mono CJK SC",monospace}img{display:block;max-width:100%;height:auto;max-height:210mm;object-fit:contain;margin:3mm auto}figure{margin:4mm 0;break-inside:avoid}figcaption{font-size:9pt;font-weight:600;color:#475569;line-height:1.5;break-after:avoid}.circular{max-width:120mm;margin-left:auto;margin-right:auto}.chart-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4mm;break-inside:avoid}.chart-grid figure{min-width:0;max-width:none;margin:3mm 0}.chart-grid img{width:100%;margin:1mm 0}aside{font-size:9pt;color:#64748b}blockquote{border-left:3px solid #cbd5e1;padding-left:4mm;color:#475569}a{color:#2563eb;text-decoration:underline}sup,sub{font-size:75%}
  </style><body><h1>${formatPollutantHtml(escape(snapshot.title))}</h1><p>当前选中分支 · 导出时间 ${escape(snapshot.exportedAt)} · 消息时间为 UTC</p>${sections.join('')}</body></html>`;
}

export async function renderConversationPdf(html: string): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'lorehelm-conversation-'));
  try {
    await chmod(directory, 0o700);
    const input = join(directory, 'conversation.html');
    const output = join(directory, 'conversation.pdf');
    await writeFile(input, html, { mode: 0o600 });
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.env.CONVERSATION_PDF_BROWSER_PATH || '/usr/bin/google-chrome',
        [
          '--headless',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-background-networking',
          '--disable-extensions',
          '--disable-sync',
          '--no-first-run',
          '--disable-javascript',
          '--host-resolver-rules=MAP * ~NOTFOUND',
          '--no-pdf-header-footer',
          `--user-data-dir=${join(directory, 'profile')}`,
          `--print-to-pdf=${output}`,
          `file://${input}`,
        ],
        { detached: true, stdio: 'ignore' },
      );
      let timedOut = false;
      const stop = () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* Only this export's process group is targeted. */
          }
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, 120000);
      child.once('error', (error) => {
        clearTimeout(timer);
        stop();
        reject(error);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        stop();
        if (code === 0 && !timedOut) resolve();
        else reject(new Error('PDF_BROWSER_FAILED'));
      });
    });
    const pdf = await readFile(output);
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('INVALID_PDF');
    return pdf;
  } catch (error) {
    if (error instanceof ConversationPdfError) throw error;
    throw new ConversationPdfError('EXPORT_RENDER_FAILED', 'PDF 暂时未能生成，请稍后重试。', 503);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function conversationPdfFilename(title: string, at: Date = new Date()): string {
  const safe =
    Array.from(title)
      .map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? '_' : c))
      .join('')
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/^\.+|\.+$/g, '')
      .trim()
      .slice(0, 100) || '会话';
  return `${safe}_${at.toISOString().slice(0, 10)}.pdf`;
}

export async function conversationImageBytes(
  stream: AsyncIterable<Buffer | string>,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 12 * 1024 * 1024)
      throw new ConversationPdfError('EXPORT_IMAGE_TOO_LARGE', '会话图片过大，无法完整导出。', 413);
    chunks.push(buffer);
  }
  return sharp(Buffer.concat(chunks), { limitInputPixels: 25000000 }).png().toBuffer();
}
