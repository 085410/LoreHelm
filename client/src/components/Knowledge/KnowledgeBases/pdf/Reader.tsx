import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { getDocument } from 'pdfjs-dist';
import { Button, Spinner } from '@lorehelm/client';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { useLocalize } from '~/hooks';
import { PdfCMaps, PdfFonts } from './assets';

export default function KnowledgePdfReader({ file }: { file: Blob }) {
  const localize = useLocalize();
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | undefined;
    void file
      .arrayBuffer()
      .then(async (data) => {
        if (cancelled) return;
        task = getDocument({
          data,
          CMapReaderFactory: PdfCMaps,
          StandardFontDataFactory: PdfFonts,
          WasmFactory: PdfFonts,
          useWorkerFetch: false,
          isEvalSupported: false,
          enableXfa: false,
        });
        const document = await task.promise;
        if (!cancelled) setPdf(document);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
      void task?.destroy().catch(() => undefined);
    };
  }, [file]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!pdf || !element || !width) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    setRendering(true);
    setError(false);
    void pdf
      .getPage(pageNumber)
      .then(async (page) => {
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min((Math.max(width - 40, 120) / base.width) * zoom, 4);
        const pageViewport = page.getViewport({ scale });
        const density = Math.min(
          window.devicePixelRatio || 1,
          2,
          4096 / Math.max(pageViewport.width, pageViewport.height),
          Math.sqrt(16_000_000 / (pageViewport.width * pageViewport.height)),
        );
        element.width = Math.ceil(pageViewport.width * density);
        element.height = Math.ceil(pageViewport.height * density);
        element.style.width = `${pageViewport.width}px`;
        element.style.height = `${pageViewport.height}px`;
        task = page.render({
          canvas: element,
          viewport: pageViewport,
          transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
        });
        await task.promise;
        if (!cancelled) setRendering(false);
      })
      .catch(() => {
        if (!cancelled) {
          setRendering(false);
          setError(true);
        }
      });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, zoom, width]);

  const movePage = (next: number) => {
    setPageNumber(next);
    viewport.current?.scrollTo({ top: 0, left: 0 });
  };
  const pageLabel = localize('com_ui_kb_preview_page', { defaultValue: '页码', fallbackLng: [] });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-light bg-surface-secondary px-4 py-2.5">
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            className="size-8 rounded-lg"
            aria-label={localize('com_ui_kb_preview_previous', {
              defaultValue: '上一页',
              fallbackLng: [],
            })}
            disabled={!pdf || pageNumber === 1}
            onClick={() => movePage(pageNumber - 1)}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <label className="flex items-center gap-1.5 text-xs tabular-nums text-text-secondary">
            <span className="sr-only">{pageLabel}</span>
            <input
              type="number"
              aria-label={pageLabel}
              min={1}
              max={pdf?.numPages ?? 1}
              value={pageNumber}
              disabled={!pdf}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (pdf && Number.isInteger(next) && next >= 1 && next <= pdf.numPages)
                  movePage(next);
              }}
              className="h-7 w-12 rounded-md border border-border-light bg-background text-center text-xs text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            />
            <span
              aria-label={localize('com_ui_kb_preview_pages', {
                defaultValue: '共 {{count}} 页',
                count: pdf?.numPages ?? 0,
                fallbackLng: [],
              })}
            >
              / {pdf?.numPages ?? '—'}
            </span>
          </label>
          <Button
            size="icon"
            variant="ghost"
            className="size-8 rounded-lg"
            aria-label={localize('com_ui_kb_preview_next', {
              defaultValue: '下一页',
              fallbackLng: [],
            })}
            disabled={!pdf || pageNumber === pdf.numPages}
            onClick={() => movePage(pageNumber + 1)}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
        <div className="flex items-center gap-1 text-xs tabular-nums text-text-secondary">
          <Button
            size="icon"
            variant="ghost"
            className="size-8 rounded-lg"
            aria-label={localize('com_ui_kb_preview_zoom_out', {
              defaultValue: '缩小',
              fallbackLng: [],
            })}
            disabled={!pdf || zoom <= 0.5}
            onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}
          >
            <ZoomOut className="size-4" />
          </Button>
          <span className="min-w-10 text-center">{Math.round(zoom * 100)}%</span>
          <Button
            size="icon"
            variant="ghost"
            className="size-8 rounded-lg"
            aria-label={localize('com_ui_kb_preview_zoom_in', {
              defaultValue: '放大',
              fallbackLng: [],
            })}
            disabled={!pdf || zoom >= 2}
            onClick={() => setZoom(Math.min(2, zoom + 0.25))}
          >
            <ZoomIn className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-8 rounded-lg"
            aria-label={localize('com_ui_kb_preview_fit', {
              defaultValue: '适应宽度',
              fallbackLng: [],
            })}
            title={localize('com_ui_kb_preview_fit', { defaultValue: '适应宽度', fallbackLng: [] })}
            disabled={!pdf}
            onClick={() => setZoom(1)}
          >
            <RotateCcw className="size-3.5" />
          </Button>
        </div>
      </div>
      <div ref={viewport} className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
        <div className="flex min-h-full w-fit min-w-full items-start justify-center p-5">
          <canvas
            ref={canvas}
            className="shrink-0 bg-white shadow-md"
            style={{ visibility: rendering || error ? 'hidden' : 'visible' }}
            aria-label={localize('com_ui_kb_preview_canvas', {
              defaultValue: 'PDF 第 {{page}} 页',
              page: pageNumber,
              fallbackLng: [],
            })}
          />
        </div>
        {rendering && !error ? (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-text-secondary"
          >
            <Spinner className="size-5" />
            {localize('com_ui_kb_preview_rendering', {
              defaultValue: '正在绘制页面…',
              fallbackLng: [],
            })}
          </div>
        ) : null}
        {error ? (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center text-sm text-text-secondary"
          >
            <p>
              {localize('com_ui_kb_preview_invalid', {
                defaultValue: '这份 PDF 暂时无法显示，可能已损坏或受到密码保护。',
                fallbackLng: [],
              })}
            </p>
            <p className="text-xs">
              {localize('com_ui_kb_preview_invalid_help', {
                defaultValue: '请关闭预览并检查原文件，或联系上传者。',
                fallbackLng: [],
              })}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
