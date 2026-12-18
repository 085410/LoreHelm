interface CropOptions {
  aspectRatio?: number;
  objectPosition?: string;
  objectFit?: string;
}

function position(token: string | undefined): number {
  if (token === 'left' || token === 'top') return 0;
  if (token === 'right' || token === 'bottom') return 1;
  if (!token?.endsWith('%')) return 0.5;
  const percentage = Number.parseFloat(token);
  return Number.isFinite(percentage) ? Math.max(0, Math.min(1, percentage / 100)) : 0.5;
}

export function resourceCardSampleCrop(
  naturalWidth: number,
  naturalHeight: number,
  { aspectRatio = 1, objectPosition = 'center', objectFit = 'cover' }: CropOptions = {},
) {
  if (objectFit !== 'cover') {
    return { x: 0, y: 0, width: naturalWidth, height: naturalHeight };
  }
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const width = Math.min(naturalWidth, naturalHeight * ratio);
  const height = width / ratio;
  const tokens = objectPosition.trim().toLowerCase().split(/\s+/);
  const verticalFirst =
    tokens[0] === 'top' || tokens[0] === 'bottom' || tokens[1] === 'left' || tokens[1] === 'right';
  const x = position(verticalFirst ? tokens[1] : tokens[0]);
  const y = position(verticalFirst ? tokens[0] : tokens[1]);
  return {
    x: (naturalWidth - width) * x,
    y: (naturalHeight - height) * y,
    width,
    height,
  };
}
