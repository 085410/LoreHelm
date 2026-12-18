import { GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

const assetUrls = new Map(
  Object.entries(
    import.meta.glob<string>('pdfjs-assets/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm}', {
      eager: true,
      import: 'default',
      query: '?url&no-inline',
    }),
  ).map(([name, url]) => [name.split('/').pop()!, url]),
);

async function readAsset(filename: string): Promise<Uint8Array> {
  const url = assetUrls.get(filename);
  if (!url) throw new Error('PDF_ASSET_NOT_FOUND');
  const response = await fetch(url);
  if (!response.ok) throw new Error('PDF_ASSET_UNREADABLE');
  return new Uint8Array(await response.arrayBuffer());
}

export class PdfCMaps {
  async fetch({ name }: { name: string }) {
    return { cMapData: await readAsset(`${name}.bcmap`), isCompressed: true };
  }
}

export class PdfFonts {
  fetch({ filename }: { filename: string }) {
    return readAsset(filename);
  }
}
