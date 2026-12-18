import { useEffect, useState } from 'react';
import { MCPIcon } from '@lorehelm/client';
import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import { RATE_OFFICIAL_RESOURCE_ICON } from '~/constants/rateAssets';

export const DEFAULT_PLATFORM_MCP_ICON = RATE_OFFICIAL_RESOURCE_ICON;

export default function Icon({
  icon,
  name,
  sourceType,
}: {
  icon?: string;
  name: string;
  sourceType?: TMCPEnablementServer['sourceType'];
}) {
  const fallback = sourceType === 'PLATFORM_MANAGED' ? DEFAULT_PLATFORM_MCP_ICON : undefined;
  const [imageSource, setImageSource] = useState(icon || fallback);

  useEffect(() => {
    setImageSource(icon || fallback);
  }, [fallback, icon]);

  if (imageSource) {
    return (
      <img
        src={imageSource}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="size-full select-none rounded-xl object-cover"
        onError={() => {
          if (fallback && imageSource !== fallback) {
            setImageSource(fallback);
          } else {
            setImageSource(undefined);
          }
        }}
      />
    );
  }

  return (
    <div
      className="flex size-full items-center justify-center rounded-xl bg-surface-tertiary"
      title={name}
    >
      <MCPIcon className="size-5 text-text-secondary" aria-hidden="true" />
    </div>
  );
}
