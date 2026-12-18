import { memo, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { ResourceCardPreset } from './resourceCards/palette';
import { useResourceCardPalette } from './resourceCards/hook';

export interface ResourceCardBackdropProps {
  avatar?: string;
  preset?: ResourceCardPreset;
  className?: string;
}

interface PaletteStyle extends CSSProperties {
  '--resource-card-hue': number;
  '--resource-card-saturation': string;
}

export const ResourceCardBackdrop = memo(function ResourceCardBackdrop({
  avatar,
  preset,
  className = '',
}: ResourceCardBackdropProps) {
  const ref = useRef<HTMLDivElement>(null);
  const palette = useResourceCardPalette(ref, avatar, preset);
  const style: PaletteStyle = {
    '--resource-card-hue': palette.hue,
    '--resource-card-saturation': `${palette.saturation}%`,
  };
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-resource-card-tone={palette.tone}
      className={`resource-card-backdrop ${className}`}
      style={style}
    >
      <div className="resource-card-backdrop__art" />
      <div className="resource-card-backdrop__veil" />
      <div className="resource-card-backdrop__edge" />
    </div>
  );
});

export default ResourceCardBackdrop;
