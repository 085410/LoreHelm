import { useRef } from 'react';
import { SquirclePlusIcon } from '@lorehelm/client';
import { Plus, X } from 'lucide-react';
import { cn } from '~/utils';
import { useLocalize } from '~/hooks';
import ResourceAvatar from '~/components/ui/ResourceAvatar';

interface MCPIconProps {
  icon?: string;
  appearance?: 'icon' | 'avatar';
  uploadLabel?: string;
  defaultIcon?: string;
  layout?: 'inline' | 'stacked';
  onIconChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onIconRemove?: () => void;
  disabled?: boolean;
}

export default function MCPIcon({
  icon,
  onIconChange,
  onIconRemove,
  disabled,
  appearance = 'icon',
  uploadLabel,
  defaultIcon,
  layout,
}: MCPIconProps) {
  const avatar = appearance === 'avatar';
  const stacked = layout ? layout === 'stacked' : avatar;
  const previewUrl = icon || defaultIcon;
  const hasCustomIcon = Boolean(icon && icon !== defaultIcon);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const localize = useLocalize();

  const handleClick = () => {
    if (!disabled && fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const placeholder = avatar ? (
    <Plus className="size-9" strokeWidth={1.5} aria-hidden="true" />
  ) : (
    <SquirclePlusIcon />
  );

  return (
    <div className={cn('flex', stacked ? 'flex-col items-start gap-1.5' : 'items-center gap-3')}>
      {stacked && (
        <span className="min-h-5 text-sm font-semibold text-text-primary">
          {localize(avatar ? 'com_ui_avatar' : 'com_ui_icon')}
        </span>
      )}
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled}
        aria-label={
          uploadLabel ??
          localize(avatar ? 'com_ui_upload_agent_avatar_label' : 'com_ui_upload_icon')
        }
        className={cn(
          'flex shrink-0 cursor-pointer items-center justify-center overflow-hidden border-border-medium bg-surface-primary text-text-secondary transition-colors hover:border-border-heavy hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-heavy disabled:cursor-not-allowed disabled:opacity-60',
          previewUrl ? 'border shadow-sm' : 'border-2 border-dashed',
          avatar || stacked ? 'size-20' : 'size-16',
          avatar
            ? 'rounded-full border-[color-mix(in_srgb,var(--rate-accent)_30%,var(--border-light))] hover:border-[var(--rate-accent)] focus-visible:ring-[var(--rate-accent)]'
            : 'rounded-xl',
        )}
      >
        {previewUrl ? (
          <ResourceAvatar
            src={previewUrl}
            fallbackSrc={defaultIcon}
            fallback={placeholder}
            className="size-full"
            shape={avatar ? 'circle' : 'rounded'}
            alt=""
            loading="eager"
          />
        ) : (
          placeholder
        )}
      </button>
      <div className="flex flex-col gap-1">
        {!stacked && (
          <span className="token-text-secondary text-sm">
            {localize(avatar ? 'com_ui_avatar' : 'com_ui_icon')}
          </span>
        )}
        {!avatar && (
          <span className="text-xs text-text-secondary">
            {localize('com_agents_mcp_icon_size')}
          </span>
        )}
        {hasCustomIcon && onIconRemove ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onIconRemove}
            className="mt-1 inline-flex w-fit items-center gap-1 text-xs text-text-destructive hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-border-heavy disabled:cursor-not-allowed disabled:opacity-60"
          >
            <X className="size-3.5" aria-hidden="true" />
            {localize('com_ui_remove_icon')}
          </button>
        ) : null}
      </div>
      <input
        accept="image/png,.png,image/jpeg,.jpg,.jpeg,image/gif,.gif,image/webp,.webp"
        multiple={false}
        type="file"
        style={{ display: 'none' }}
        onChange={onIconChange}
        ref={fileInputRef}
        disabled={disabled}
      />
    </div>
  );
}
