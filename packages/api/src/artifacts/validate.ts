import JSZip from 'jszip';
import { load } from 'cheerio';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { assertSafeZipSize } from '~/files/documents/zipSafety';
import type { ZipSafetyOptions } from '~/files/documents/zipSafety';
import { ARTIFACT_FILE_BYTES, ARTIFACT_MIMES } from './formats';
import { validatePresentationArchive } from './presentation';

export async function validateArtifactBytes(
  buffer: Buffer,
  artifact: { mimeType: string; size: number; sha256: string },
  options: ZipSafetyOptions & { requireFormulaResults?: boolean } = {},
): Promise<void> {
  if (!Object.values(ARTIFACT_MIMES).some((mime) => mime === artifact.mimeType))
    throw new Error('ARTIFACT_MIME_UNSUPPORTED');
  if (
    buffer.length !== artifact.size ||
    createHash('sha256').update(buffer).digest('hex') !== artifact.sha256
  )
    throw new Error('CONTENT_MISMATCH');
  if (artifact.mimeType === ARTIFACT_MIMES.pdf) {
    if (
      buffer.subarray(0, 5).toString('ascii') !== '%PDF-' ||
      !buffer.subarray(-1024).includes(Buffer.from('%%EOF'))
    )
      throw new Error('INVALID_PDF');
    return;
  }
  const spreadsheet = artifact.mimeType === ARTIFACT_MIMES.xlsx;
  const presentation = artifact.mimeType === ARTIFACT_MIMES.pptx;
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50)
    throw new Error(spreadsheet ? 'INVALID_XLSX' : presentation ? 'INVALID_PPTX' : 'INVALID_DOCX');
  const names = new Set<string>();
  await assertSafeZipSize(buffer, {
    maxEntries: options.maxEntries ?? 1024,
    timeoutMs: options.timeoutMs ?? 8000,
    maxTotalBytes: options.maxTotalBytes ?? 40 * 1024 * 1024,
    maxEntryBytes: options.maxEntryBytes ?? ARTIFACT_FILE_BYTES,
    checkEntry:
      spreadsheet || presentation
        ? (name, mode) => {
            const key = name.replace(/\/$/, '').toLowerCase();
            if (
              names.has(key) ||
              name.startsWith('/') ||
              /[\\:]/.test(name) ||
              Array.from(name).some((char) => char.charCodeAt(0) < 32) ||
              name.split('/').some((part) => part === '.' || part === '..') ||
              (mode & 0o170000) === 0o120000
            )
              throw new Error(presentation ? 'PPTX_ENTRY_UNSAFE' : 'XLSX_ENTRY_UNSAFE');
            names.add(key);
          }
        : undefined,
  });
  const zip = await JSZip.loadAsync(buffer);
  if (spreadsheet) return validateSpreadsheet(zip, options.requireFormulaResults === true);
  if (presentation) {
    await validatePresentationArchive(zip);
    return;
  }
  if (Object.keys(zip.files).length > 1024) throw new Error('DOCX_TOO_MANY_ENTRIES');
  if (
    !zip.file('[Content_Types].xml') ||
    !zip.file('word/document.xml') ||
    Object.keys(zip.files).some((name) => /(?:^|\/)vbaProject\.bin$/i.test(name))
  )
    throw new Error('INVALID_DOCX');
}

/** Macro-free, offline OOXML only. Both uploaded originals and generated artifacts use this gate. */
async function validateSpreadsheet(zip: JSZip, requireFormulaResults: boolean): Promise<void> {
  if (
    !zip.file('[Content_Types].xml') ||
    !zip.file('xl/workbook.xml') ||
    !zip.file('xl/_rels/workbook.xml.rels') ||
    !Object.keys(zip.files).some((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
  )
    throw new Error('INVALID_XLSX');
  let workbookType: string | undefined;
  let defaultXmlType: string | undefined;
  for (const [name, file] of Object.entries(zip.files)) {
    if (
      /vbaProject|(?:^|\/)(?:activeX|embeddings|externalLinks|macrosheets|dialogsheets)(?:\/|\.)/i.test(
        name,
      )
    )
      throw new Error('XLSX_ACTIVE_CONTENT_REJECTED');
    if (file.dir || !/\.(?:xml|rels)$/i.test(name)) continue;
    const xml = await file.async('string');
    if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xml)) throw new Error('XLSX_ACTIVE_CONTENT_REJECTED');
    const $ = load(xml, { xmlMode: true });
    for (const element of $('*').toArray()) {
      const node = $(element);
      const tag = element.type === 'tag' ? element.name.split(':').pop() : '';
      if (name === '[Content_Types].xml' && tag === 'Default' && node.attr('Extension') === 'xml')
        defaultXmlType = node.attr('ContentType');
      if (
        name === '[Content_Types].xml' &&
        tag === 'Override' &&
        node.attr('PartName') === '/xl/workbook.xml'
      )
        workbookType = node.attr('ContentType');
      if (
        /macroEnabled|vbaProject|activeX|oleObject|externalLink/i.test(
          node.attr('ContentType') ?? '',
        ) ||
        (tag === 'Relationship' &&
          (/^external$/i.test(node.attr('TargetMode') ?? '') ||
            /externalLink|oleObject|vbaProject|attachedTemplate/i.test(node.attr('Type') ?? '')))
      )
        throw new Error('XLSX_ACTIVE_CONTENT_REJECTED');
      if (tag === 'Relationship' && /\.rels$/i.test(name)) {
        const target = decodeURIComponent((node.attr('Target') ?? '').split('#')[0]);
        const part = path.posix.normalize(
          target.startsWith('/')
            ? target.slice(1)
            : path.posix.join(path.posix.dirname(path.posix.dirname(name)), target),
        );
        if (
          !target ||
          /[\\:]/.test(target) ||
          target.startsWith('//') ||
          part.startsWith('../') ||
          !zip.file(part)
        )
          throw new Error('INVALID_XLSX_RELATIONSHIP');
      }
      if (tag === 'f' || tag === 'definedName') {
        const formula = node.text();
        if (
          /\||\[[^\]]+\][^!]*!|\b(?:WEBSERVICE|RTD|HYPERLINK|CALL|REGISTER(?:\.ID)?)\s*\(/i.test(
            formula,
          )
        )
          throw new Error('XLSX_EXTERNAL_FORMULA_REJECTED');
        if (requireFormulaResults && tag === 'f' && /^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
          const cell = node.parent();
          const result = cell
            .children()
            .filter((_, child) => child.type === 'tag' && child.name.split(':').pop() === 'v');
          if (cell.attr('t') === 'e') throw new Error('XLSX_FORMULA_ERROR');
          if (!result.length || (cell.attr('t') !== 'str' && !result.text().trim()))
            throw new Error('XLSX_FORMULA_RESULTS_MISSING');
        }
      }
    }
  }
  if (
    (workbookType ?? defaultXmlType) !==
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
  )
    throw new Error('INVALID_XLSX');
}
