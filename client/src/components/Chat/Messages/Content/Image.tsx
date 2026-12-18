import React, { useState, useRef, useMemo, useEffect } from 'react';
import { ImageOff, RotateCcw } from 'lucide-react';
import { Button, Skeleton } from '@lorehelm/client';
import { apiBaseUrl } from '@lorehelm/data-provider';
import DialogImage from './DialogImage';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** Max display height for chat images (Tailwind JIT class) */
export const IMAGE_MAX_H = 'max-h-[45vh]' as const;
/** Matches the `max-w-lg` Tailwind class on the wrapper button (32rem = 512px at 16px base) */
const IMAGE_MAX_W_PX = 512;
const THUMBNAIL_MAX_PX = 240;

/** Caches image dimensions by src so remounts can reserve space */
const dimensionCache = new Map<string, { width: number; height: number }>();
/** Tracks URLs that have been fully painted — skip skeleton on remount */
const paintedUrls = new Set<string>();

/** Test-only: resets module-level caches */
export function _resetImageCaches(): void {
  dimensionCache.clear();
  paintedUrls.clear();
}

function computeDisplayStyle(w: number, h: number, compact: boolean): React.CSSProperties {
  if (!compact) return { height: `min(45vh, ${(h / w) * 100}vw, ${(h / w) * IMAGE_MAX_W_PX}px)` };
  const thumbnailWidth = Math.min(w, THUMBNAIL_MAX_PX, (w / h) * THUMBNAIL_MAX_PX);
  return { width: `${thumbnailWidth}px`, maxWidth: '100%', aspectRatio: `${w} / ${h}` };
}

const Image = ({
  imagePath,
  altText,
  className,
  args,
  width,
  height,
  compact = false,
}: {
  imagePath: string;
  altText: string;
  className?: string;
  args?: React.ComponentProps<typeof DialogImage>['args'];
  width?: number;
  height?: number;
  compact?: boolean;
}) => {
  const localize = useLocalize();
  const [isOpen, setIsOpen] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string>();
  const [retryVersion, setRetryVersion] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const absoluteImageUrl = useMemo(() => {
    if (!imagePath) return imagePath;

    if (imagePath.startsWith('http') || imagePath.startsWith('data:')) {
      return imagePath;
    }

    // Root-relative server paths (`/images/...` static, `/api/share/...` share
    // routes) are resolved against the API base so they load under a subpath.
    if (imagePath.startsWith('/images/') || imagePath.startsWith('/api/')) {
      return `${apiBaseUrl()}${imagePath}`;
    }

    return imagePath;
  }, [imagePath]);

  const downloadImage = async () => {
    try {
      const response = await fetch(absoluteImageUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch image: ${response.status}`);
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = altText || 'image.png';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Download failed:', error);
      const link = document.createElement('a');
      link.href = absoluteImageUrl;
      link.download = altText || 'image.png';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  useEffect(() => {
    if (width && height && absoluteImageUrl) {
      dimensionCache.set(absoluteImageUrl, { width, height });
    }
  }, [absoluteImageUrl, width, height]);

  const dims = width && height ? { width, height } : dimensionCache.get(absoluteImageUrl);
  const hasDimensions = !!(dims?.width && dims?.height);
  const heightStyle = hasDimensions
    ? computeDisplayStyle(dims.width, dims.height, compact)
    : undefined;
  const showSkeleton = hasDimensions && !paintedUrls.has(absoluteImageUrl);

  if (!absoluteImageUrl || failedSrc === absoluteImageUrl) {
    return (
      <div
        role="status"
        className={cn(
          'my-2 flex w-full max-w-lg items-center gap-3 rounded-xl border border-border-light bg-surface-primary px-3 py-2.5 text-sm text-text-secondary',
          className,
        )}
      >
        <ImageOff
          size={18}
          className="shrink-0"
          style={{ color: 'var(--rate-accent)' }}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          {altText && <p className="truncate font-medium text-text-primary">{altText}</p>}
          <p className="text-xs">{localize('com_ui_preview_failed')}</p>
        </div>
        {absoluteImageUrl && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              paintedUrls.delete(absoluteImageUrl);
              setFailedSrc(undefined);
              setRetryVersion((value) => value + 1);
            }}
          >
            <RotateCcw size={13} aria-hidden="true" />
            {localize('com_ui_retry')}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        aria-label={altText}
        aria-haspopup="dialog"
        onClick={() => setIsOpen(true)}
        className={cn(
          'relative mt-1 cursor-pointer overflow-hidden border border-border-light text-text-secondary-alt transition-shadow',
          compact
            ? 'w-fit max-w-[240px] rounded-xl shadow-sm'
            : 'w-full max-w-lg rounded-lg shadow-md',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary',
          className,
        )}
        style={heightStyle}
      >
        {showSkeleton && <Skeleton className="absolute inset-0" aria-hidden="true" />}
        <img
          key={retryVersion}
          alt={altText}
          src={absoluteImageUrl}
          onLoad={() => paintedUrls.add(absoluteImageUrl)}
          onError={() => setFailedSrc(absoluteImageUrl)}
          className={cn(
            'relative block text-transparent',
            hasDimensions && 'size-full object-contain',
            hasDimensions && compact && 'absolute inset-0',
            !hasDimensions && 'h-auto w-auto max-w-full',
            !hasDimensions && (compact ? 'max-h-[240px] object-contain' : IMAGE_MAX_H),
          )}
        />
      </button>
      <DialogImage
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        src={absoluteImageUrl}
        downloadImage={downloadImage}
        args={args}
        triggerRef={triggerRef}
      />
    </div>
  );
};

export default Image;
