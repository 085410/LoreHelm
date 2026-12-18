import { useState } from 'react';
import { Bot } from 'lucide-react';
import { Skeleton } from '@lorehelm/client';
import type { ReactNode } from 'react';

const portraitPositions: Record<string, string> = {
  '/assets/agent-presets/rateweave.png': 'left center',
  '/assets/agent-presets/workflow.png': 'right center',
};

export default function ResourceAvatar({
  src,
  fallbackSrc,
  fallback,
  alt,
  className = 'size-20',
  shape = 'circle',
  fit = 'cover',
  loading = 'lazy',
}: {
  src?: string | null;
  fallbackSrc?: string;
  fallback?: ReactNode;
  alt: string;
  className?: string;
  shape?: 'circle' | 'rounded';
  fit?: 'cover' | 'contain';
  loading?: 'eager' | 'lazy';
}) {
  const [failedSources, setFailedSources] = useState<string[]>([]);
  const [loadedSource, setLoadedSource] = useState<string>();
  const source = [src, fallbackSrc].find(
    (candidate): candidate is string =>
      typeof candidate === 'string' && candidate.length > 0 && !failedSources.includes(candidate),
  );
  const loaded = loadedSource === source;

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden align-middle ${shape === 'circle' ? 'rounded-full' : 'rounded-xl'} ${className}`}
    >
      {source ? (
        <img
          key={source}
          src={source}
          alt={alt}
          draggable={false}
          loading={loading}
          decoding="async"
          className={`size-full select-none ${fit === 'cover' ? 'object-cover' : 'object-contain'}`}
          onLoad={() => setLoadedSource(source)}
          onError={() => setFailedSources((previous) => [...previous, source])}
          style={{
            objectPosition: portraitPositions[source],
            opacity: loaded ? 1 : 0,
            transition: 'opacity 0.2s ease-in-out',
          }}
        />
      ) : (
        (fallback ?? <Bot className="size-2/3 text-text-secondary" aria-hidden="true" />)
      )}
      {source && !loaded && (
        <Skeleton className="absolute inset-0 rounded-[inherit]" aria-hidden="true" />
      )}
    </span>
  );
}
