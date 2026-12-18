import path from 'node:path';
import { load } from 'cheerio';
import { convertToHtml } from 'mammoth';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import type { KnowledgeBlock, ParsedDocument, ParsedKnowledge } from '~/knowledgeBases/manifest';
import {
  digestKnowledge,
  buildKnowledgeSections,
  serializeKnowledgeTable,
} from '~/knowledgeBases/manifest';
import { assertSafeZipSize } from './zipSafety';

export type DocumentParserInput = { buffer: Buffer; filename: string };

export type DocumentParserAdapter = {
  parse(input: DocumentParserInput): Promise<ParsedDocument>;
};

export type DocumentParserDependencies = {
  /** Optional private RAG service adapter backed by Docling. */
  parseStructuredPdf?: (input: DocumentParserInput) => Promise<ParsedDocument>;
  onStructuredFallback?: (error: unknown) => void;
  onFastPdfEvent?: (event: string, details: Record<string, string | number>) => void;
};

export class FastPdfError extends Error {
  constructor(
    public readonly code: string,
    public readonly exceptionType: string,
  ) {
    super(code);
    this.name = 'FastPdfError';
  }
}

export type DocumentParserPolicy = {
  mode: 'NATIVE' | 'ENHANCED';
  enhancedSupported: boolean;
};

const STRUCTURED_PARSER_FALLBACK_CODES = new Set([
  'DOCLING_MODEL_INIT_FAILED',
  'DOCLING_MODEL_PREPARE_FAILED',
  'DOCLING_MODEL_UNAVAILABLE',
  'DOCLING_MODELS_NOT_READY',
  'DOCLING_NOT_AVAILABLE',
  'DOCLING_PARSE_FAILED',
  'DOCLING_TABLE_STRUCTURE_FAILED',
  'DOCLING_UNKNOWN_FAILED',
  'DOCLING_WORKER_FAILED',
  'OCR_EMPTY_RESULT',
  'OCR_FAILED',
  'OCR_MODELS_NOT_READY',
  'OCR_UNAVAILABLE',
  'INVALID_RAG_RESPONSE',
  'PDF_STRUCTURED_PARSE_INVALID',
  'STRUCTURED_PARSER_UNAVAILABLE',
]);

function structuredParserErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as { code?: unknown; message?: unknown };
  if (typeof candidate.code === 'string' && /^[A-Z0-9_]{1,120}$/.test(candidate.code)) {
    return candidate.code;
  }
  return typeof candidate.message === 'string' && /^[A-Z0-9_]{1,120}$/.test(candidate.message)
    ? candidate.message
    : undefined;
}

/** Only parser/model capability failures may degrade to the native PDF parser. */
export function isStructuredParserFallbackError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    httpStatus?: unknown;
    status?: unknown;
    response?: { status?: unknown };
  };
  if (
    [candidate.httpStatus, candidate.status, candidate.response?.status].some(
      (status) => status === 401 || status === 403,
    )
  )
    return false;
  const code = structuredParserErrorCode(error);
  return code !== undefined && STRUCTURED_PARSER_FALLBACK_CODES.has(code);
}

/**
 * Small format-capability registry. Product scope is deliberately absent:
 * ownership and authorization must never select a parser. Future formats can
 * opt into enhanced parsing here without changing KnowledgeBase semantics.
 */
const ENHANCED_PARSER_FORMATS = new Set(['.pdf']);

export function resolveDocumentParserPolicy(input: {
  filename: string;
  enhancedParsing: boolean;
}): DocumentParserPolicy {
  const enhancedSupported = ENHANCED_PARSER_FORMATS.has(path.extname(input.filename).toLowerCase());
  return {
    enhancedSupported,
    mode: input.enhancedParsing && enhancedSupported ? 'ENHANCED' : 'NATIVE',
  };
}

function completeParsed(
  input: DocumentParserInput,
  parsed: Omit<ParsedKnowledge, 'sourceHash'> & { sourceHash?: string },
): ParsedKnowledge {
  const text = parsed.fullText ?? parsed.text;
  if (!text.trim()) throw new Error('DOCUMENT_EMPTY');
  if (text.includes('\0')) throw new Error('DOCUMENT_NUL_TEXT');
  if (text.length > 5_000_000) throw new Error('DOCUMENT_TEXT_TOO_LARGE');
  return {
    ...parsed,
    title: input.filename,
    text,
    fullText: text,
    sourceHash: digestKnowledge(input.buffer),
    sections: buildKnowledgeSections(parsed.blocks),
  };
}

function createBlockCollector() {
  const blocks: KnowledgeBlock[] = [];
  let text = '';
  let sectionPath: string[] = [];
  const headings: Array<{ text: string; level: number }> = [];
  let sectionId = 'section-0';
  const add = (
    value: string,
    kind: KnowledgeBlock['kind'],
    extra: Partial<KnowledgeBlock> = {},
  ) => {
    if (!value.trim()) return;
    const start = text.length;
    text += value + '\n\n';
    blocks.push({
      id: `block-${blocks.length}`,
      text: value,
      kind,
      order: blocks.length,
      sectionId,
      sectionPath: [...sectionPath],
      start,
      end: start + value.length,
      sourceLocation: { start, end: start + value.length },
      ...extra,
    });
  };
  const heading = (
    value: string,
    depth: number,
    sourceLocation?: KnowledgeBlock['sourceLocation'],
  ) => {
    while (headings.length && headings[headings.length - 1].level >= depth) headings.pop();
    headings.push({ text: value, level: depth });
    sectionPath = headings.map((heading) => heading.text);
    sectionId = `section-${blocks.length + 1}`;
    add(value, 'heading', { headingLevel: depth, sourceLocation });
  };
  return { blocks, add, heading, getText: () => text };
}

async function parseMarkdown(input: DocumentParserInput): Promise<ParsedKnowledge> {
  const [{ fromMarkdown }, { toString }, { gfm }, { gfmFromMarkdown }] = await Promise.all([
    import('mdast-util-from-markdown'),
    import('mdast-util-to-string'),
    import('micromark-extension-gfm'),
    import('mdast-util-gfm'),
  ]);
  const source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer);
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const collector = createBlockCollector();
  for (const node of tree.children) {
    const sourceStart = node.position?.start.offset;
    const sourceEnd = node.position?.end.offset;
    const raw = source.slice(sourceStart, sourceEnd);
    const sourceLocation = {
      ...(sourceStart != null && { start: sourceStart }),
      ...(sourceEnd != null && { end: sourceEnd }),
    };
    if (node.type === 'heading') {
      collector.heading(toString(node), node.depth, sourceLocation);
    } else if (node.type === 'table') {
      const rows = node.children.map((row) => row.children.map((cell) => toString(cell)));
      const tableId = `table-${collector.blocks.length}`;
      const tableBlock: KnowledgeBlock = {
        id: tableId,
        text: '',
        kind: 'table',
        sectionId: '',
        sectionPath: [],
        start: 0,
        end: 0,
        rows,
        headerRows: rows.length ? 1 : 0,
      };
      collector.add(serializeKnowledgeTable(tableBlock), 'table', {
        rows,
        headerRows: rows.length ? 1 : 0,
        tableId,
        sourceLocation,
      });
    } else {
      let kind: KnowledgeBlock['kind'] = 'paragraph';
      if (node.type === 'code' || node.type === 'list') kind = node.type;
      collector.add(raw, kind, { sourceLocation });
    }
  }
  return completeParsed(input, {
    title: input.filename,
    text: collector.getText(),
    parserName: 'mdast',
    parserVersion: 'mdast-2-document-intelligence-v1',
    parserCapabilities: {
      headings: true,
      lists: true,
      code: true,
      physicalPages: false,
      tableStructure: true,
    },
    capabilities: ['paragraphs', 'headings', 'lists', 'code', 'tables'],
    limitations: [],
    blocks: collector.blocks,
  });
}

async function parseDocx(input: DocumentParserInput): Promise<ParsedKnowledge> {
  await assertSafeZipSize(input.buffer, { name: input.filename });
  const result = await convertToHtml({ buffer: input.buffer });
  const $ = load(result.value);
  const collector = createBlockCollector();
  $('body')
    .children()
    .each((_index, element) => {
      const tag = element.tagName;
      const value = $(element).text();
      if (/^h[1-6]$/.test(tag)) {
        collector.heading(value, Number(tag[1]));
      } else if (tag === 'table') {
        const rows = $(element)
          .find('tr')
          .toArray()
          .map((row) =>
            $(row)
              .children('th,td')
              .toArray()
              .map((cell) => $(cell).text()),
          );
        // Mammoth emits Word table cells as <td>; V1 retains the conventional
        // first row as the repeated retrieval header without altering cell text.
        const headerRows = rows.length ? 1 : 0;
        const tableId = `table-${collector.blocks.length}`;
        const block: KnowledgeBlock = {
          id: tableId,
          text: '',
          kind: 'table',
          sectionId: '',
          sectionPath: [],
          start: 0,
          end: 0,
          rows,
          headerRows,
        };
        collector.add(serializeKnowledgeTable(block), 'table', { rows, headerRows, tableId });
      } else {
        collector.add(value, tag === 'ul' || tag === 'ol' ? 'list' : 'paragraph');
      }
    });
  return completeParsed(input, {
    title: input.filename,
    text: collector.getText(),
    parserName: 'mammoth',
    parserVersion: 'mammoth-html-document-intelligence-v1',
    parserCapabilities: {
      headings: true,
      lists: true,
      code: false,
      physicalPages: false,
      tableStructure: true,
    },
    capabilities: ['paragraphs', 'headings', 'lists', 'tables'],
    limitations: ['NO_DOCX_PAGE_NUMBERS', 'TABLE_MERGES_NOT_PRESERVED'],
    blocks: collector.blocks,
  });
}

async function parsePdfTextFallback(
  input: DocumentParserInput,
  structuredFailure: boolean,
  onEvent: DocumentParserDependencies['onFastPdfEvent'],
): Promise<ParsedKnowledge> {
  onEvent?.('FAST_PDF_PARSE_STARTED', {});
  let opened = false;
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({
      data: new Uint8Array(input.buffer),
      isEvalSupported: false,
      standardFontDataUrl:
        path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') +
        path.sep,
    });
    const collector = createBlockCollector();
    let pageCount = 0;
    try {
      const pdf = await task.promise;
      opened = true;
      pageCount = pdf.numPages;
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const value = content.items
          .filter((item): item is TextItem => 'str' in item)
          .map((item) => item.str + (item.hasEOL ? '\n' : ' '))
          .join('');
        for (const paragraph of value.split(/\n\s*\n/)) {
          collector.add(paragraph, 'paragraph', {
            page: pageNumber,
            pageStart: pageNumber,
            pageEnd: pageNumber,
            sourceLocation: { pageStart: pageNumber, pageEnd: pageNumber },
          });
        }
        page.cleanup();
      }
    } finally {
      await task.destroy();
    }
    const parsed = completeParsed(input, {
      title: input.filename,
      text: collector.getText(),
      pageCount,
      parserName: 'pdfjs',
      parserVersion: 'pdfjs-page-text-document-intelligence-v1',
      parserCapabilities: {
        headings: false,
        lists: false,
        code: false,
        physicalPages: true,
        tableStructure: false,
      },
      capabilities: ['paragraphs', 'physicalPages'],
      limitations: [
        'PDF_PAGE_TEXT_ONLY',
        'PDF_TABLE_STRUCTURE_NOT_PRESERVED',
        ...(structuredFailure ? ['PDF_STRUCTURED_PARSER_FAILED'] : []),
      ],
      blocks: collector.blocks,
    });
    onEvent?.('FAST_PDF_PARSE_COMPLETED', {
      pageCount,
      textLength: parsed.text.length,
      blockCount: parsed.blocks.length,
    });
    return parsed;
  } catch (error) {
    const type = error instanceof Error ? error.name : 'UnknownError';
    const message = error instanceof Error ? error.message : '';
    let code = opened ? 'FAST_PDF_PARSE_FAILED' : 'FAST_PDF_OPEN_FAILED';
    if (type === 'PasswordException') code = 'FAST_PDF_PASSWORD_PROTECTED';
    else if (type === 'InvalidPDFException' || message === 'DOCUMENT_NUL_TEXT')
      code = 'FAST_PDF_INVALID_CONTENT';
    else if (message === 'DOCUMENT_EMPTY') code = 'FAST_PDF_EMPTY_DOCUMENT';
    else if (message === 'DOCUMENT_TEXT_TOO_LARGE') code = 'DOCUMENT_TEXT_TOO_LARGE';
    // Never expose source text or URLs from parser exception messages.
    const exceptionType = [
      'PasswordException',
      'InvalidPDFException',
      'UnknownErrorException',
      'MissingPDFException',
      'Error',
      'TypeError',
    ].includes(type)
      ? type
      : 'UnknownError';
    onEvent?.('FAST_PDF_PARSE_FAILED', { stableErrorCode: code, errorType: exceptionType });
    throw new FastPdfError(code, exceptionType);
  }
}

async function parseTxt(input: DocumentParserInput): Promise<ParsedKnowledge> {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(input.buffer);
  const collector = createBlockCollector();
  for (const paragraph of source.split(/\r?\n\s*\r?\n/)) collector.add(paragraph, 'paragraph');
  return completeParsed(input, {
    title: input.filename,
    text: collector.getText(),
    parserName: 'utf8',
    parserVersion: 'utf8-paragraphs-document-intelligence-v1',
    parserCapabilities: {
      headings: false,
      lists: false,
      code: false,
      physicalPages: false,
      tableStructure: false,
    },
    capabilities: ['paragraphs'],
    limitations: [],
    blocks: collector.blocks,
  });
}

export function createDocumentParserAdapter(
  dependencies: DocumentParserDependencies = {},
): DocumentParserAdapter {
  return {
    async parse(input) {
      if (input.buffer.length > 15 * 1024 * 1024) throw new Error('DOCUMENT_TOO_LARGE');
      const ext = path.extname(input.filename).toLowerCase();
      if (ext === '.md') return parseMarkdown(input);
      if (ext === '.docx') return parseDocx(input);
      if (ext === '.pdf') {
        if (dependencies.parseStructuredPdf) {
          try {
            const parsed = await dependencies.parseStructuredPdf(input);
            if (
              parsed.parserName !== 'docling' ||
              !Array.isArray(parsed.blocks) ||
              parsed.blocks.length === 0 ||
              parsed.blocks.some(
                (block) =>
                  !block.id ||
                  !block.text?.trim() ||
                  !block.sectionId ||
                  !Array.isArray(block.sectionPath),
              )
            )
              throw new Error('PDF_STRUCTURED_PARSE_INVALID');
            return completeParsed(input, parsed);
          } catch (error) {
            if (!isStructuredParserFallbackError(error)) throw error;
            dependencies.onStructuredFallback?.(error);
            try {
              return await parsePdfTextFallback(input, true, dependencies.onFastPdfEvent);
            } catch (fallbackError) {
              // An image-only PDF cannot recover through the native-text fallback.
              // Preserve the primary OCR diagnostic instead of replacing it with
              // the expected absence of a PDF text layer.
              if (
                fallbackError instanceof FastPdfError &&
                fallbackError.code === 'FAST_PDF_EMPTY_DOCUMENT' &&
                structuredParserErrorCode(error)?.startsWith('OCR_')
              ) {
                throw error;
              }
              throw fallbackError;
            }
          }
        }
        return parsePdfTextFallback(input, false, dependencies.onFastPdfEvent);
      }
      if (ext === '.txt') return parseTxt(input);
      throw new Error('DOCUMENT_TYPE_UNSUPPORTED');
    },
  };
}

/** Knowledge ingestion parses once; both indexes and expansion consume this artifact. */
export async function parseStructuredKnowledge(
  buffer: Buffer,
  filename: string,
  dependencies: DocumentParserDependencies = {},
): Promise<ParsedKnowledge> {
  return createDocumentParserAdapter(dependencies).parse({ buffer, filename });
}
