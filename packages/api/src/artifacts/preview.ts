import type { ArtifactExtension } from './formats';
import JSZip from 'jszip';
import { assertSafeZipSize } from '~/files/documents/zipSafety';
import { presentationTextPreview } from './presentation';

/** Plain text only, after byte/ZIP validation. Never executes Office content. */
export async function privateArtifactPreview(
  bytes: Buffer,
  extension: ArtifactExtension,
): Promise<string | undefined> {
  try {
    let text = '';
    if (extension === 'docx') {
      const { extractRawText } = await import('mammoth');
      text = (await extractRawText({ buffer: Buffer.from(bytes) })).value;
    } else if (extension === 'pptx') {
      await assertSafeZipSize(bytes, {
        maxEntries: 1024,
        maxTotalBytes: 40 * 1024 * 1024,
        maxEntryBytes: 10 * 1024 * 1024,
      });
      text = await presentationTextPreview(await JSZip.loadAsync(bytes));
    } else if (extension === 'xlsx') {
      const { read, utils } = await import('xlsx');
      // SheetJS adds parser cursors to its input Buffer. The verified original
      // must remain untouched for persistence, digest and historical inputs.
      const book = read(Buffer.from(bytes), { type: 'buffer', sheetRows: 500 });
      for (const name of book.SheetNames.slice(0, 20)) {
        text += `${name}:\n${utils.sheet_to_csv(book.Sheets[name])}\n`;
        if (text.length >= 100000) break;
      }
    }
    return text.trim() ? text.slice(0, 100000) : undefined;
  } catch {
    // Preview failure cannot destroy an otherwise valid private artifact.
    return undefined;
  }
}
