import React, { memo, useState } from 'react';
import PollutantText from './PollutantText';

export type MarkdownImageProps = {
  src?: string;
  alt?: string;
  title?: string;
  className?: string;
  style?: React.CSSProperties;
  baseURL?: string;
  fallback: string;
};

/** Only known prose placeholders are captions; other resource formats remain unchanged. */
export function isImagePlaceholder(src?: string): boolean {
  if (!src) return false;
  let destination = src;
  try {
    destination = decodeURIComponent(src);
  } catch {
    return false;
  }
  return /^(?:见下方图表|如下图|图表见下)[。:：]?$/.test(
    destination.normalize('NFKC').replace(/\s+/g, ''),
  );
}

const MarkdownImage = memo(function MarkdownImage({
  src,
  alt,
  title,
  className,
  style,
  baseURL = '',
  fallback,
}: MarkdownImageProps) {
  const fixedSrc = src?.startsWith('/images/') ? `${baseURL}${src}` : src;
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!fixedSrc || isImagePlaceholder(src) || failedSrc === fixedSrc) {
    return (
      <span className={className} style={style} title={title}>
        <PollutantText>{alt || title || fallback}</PollutantText>
      </span>
    );
  }
  return (
    <img
      src={fixedSrc}
      alt={alt}
      title={title}
      className={className}
      style={style}
      onError={() => setFailedSrc(fixedSrc)}
    />
  );
});

export default MarkdownImage;
