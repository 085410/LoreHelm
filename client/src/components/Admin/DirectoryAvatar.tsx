import { useState } from 'react';

export default function DirectoryAvatar({ name, src }: { name: string; src?: string }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  const label = name.trim();
  const initial = Array.from(label)[0] ?? '?';

  if (src && src !== failedSrc) {
    return (
      <img
        src={src}
        alt=""
        draggable={false}
        onError={() => setFailedSrc(src)}
        className="size-9 shrink-0 select-none rounded-full object-cover ring-1 ring-border-light"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--rate-accent)_14%,white)] text-sm font-semibold text-text-primary ring-1 ring-[color-mix(in_srgb,var(--rate-accent)_28%,var(--border-light))]"
    >
      {initial}
    </span>
  );
}
