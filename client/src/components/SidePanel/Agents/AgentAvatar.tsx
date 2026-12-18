import { memo, useCallback, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useToastContext } from '@lorehelm/client';
import { useFormContext, useWatch } from 'react-hook-form';
import { mergeFileConfig, fileConfig as defaultFileConfig } from '@lorehelm/data-provider';
import type { AgentAvatar } from '@lorehelm/data-provider';
import type { AgentForm } from '~/common';
import { AgentAvatarRender } from './Images';
import { useGetFileConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

function Avatar({ avatar, compact = false }: { avatar: AgentAvatar | null; compact?: boolean }) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { control, setValue } = useFormContext<AgentForm>();
  const avatarPreview = useWatch({ control, name: 'avatar_preview' }) ?? '';
  const avatarAction = useWatch({ control, name: 'avatar_action' });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { data: fileConfig = defaultFileConfig } = useGetFileConfig({
    select: (data) => mergeFileConfig(data),
  });

  // Derive whether agent has a remote avatar from the avatar prop
  const hasRemoteAvatar = Boolean(avatar?.filepath);

  useEffect(() => {
    if (avatarAction) {
      return;
    }

    if (avatar?.filepath && avatarPreview !== avatar.filepath) {
      setValue('avatar_preview', avatar.filepath);
    }

    if (!avatar?.filepath && avatarPreview !== '') {
      setValue('avatar_preview', '');
    }
  }, [avatar?.filepath, avatarAction, avatarPreview, setValue]);

  const handleFileChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      const sizeLimit = fileConfig.avatarSizeLimit ?? 0;

      if (!file) {
        return;
      }

      if (sizeLimit && file.size > sizeLimit) {
        const limitInMb = sizeLimit / (1024 * 1024);
        const displayLimit = Number.isInteger(limitInMb)
          ? limitInMb
          : parseFloat(limitInMb.toFixed(1));
        showToast({
          message: localize('com_ui_upload_invalid_var', { 0: displayLimit }),
          status: 'error',
        });
        return;
      }

      const reader = new FileReader();
      reader.onloadend = () => {
        setValue('avatar_file', file, { shouldDirty: true });
        setValue('avatar_preview', (reader.result as string) ?? '', { shouldDirty: true });
        setValue('avatar_action', 'upload', { shouldDirty: true });
      };
      reader.readAsDataURL(file);
    },
    [fileConfig.avatarSizeLimit, localize, setValue, showToast],
  );

  const handleReset = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    const remoteAvatarExists = Boolean(avatar?.filepath);
    setValue('avatar_preview', '', { shouldDirty: true });
    setValue('avatar_file', null, { shouldDirty: true });
    setValue('avatar_action', remoteAvatarExists ? 'reset' : null, { shouldDirty: true });
  }, [avatar?.filepath, setValue]);

  const openFilePicker = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  }, []);

  const hasIcon = Boolean(avatarPreview) || hasRemoteAvatar;
  const canReset = hasIcon && avatarAction !== 'reset';

  return (
    <>
      <div
        className={cn(
          'flex',
          compact ? 'w-auto flex-col items-start' : 'w-full items-center justify-center gap-4',
        )}
      >
        {compact && (
          <span className="mb-2 block min-h-5 text-sm font-semibold text-text-primary">
            {localize('com_ui_avatar')}
          </span>
        )}
        <div className="relative shrink-0">
          <button
            type="button"
            className="h-20 w-20 cursor-pointer rounded-full outline-none ring-offset-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={localize('com_ui_upload_agent_avatar_label')}
            onClick={openFilePicker}
          >
            <AgentAvatarRender url={avatarPreview} />
          </button>
          {canReset ? (
            <button
              type="button"
              className="absolute -bottom-1 -right-1 flex size-7 items-center justify-center rounded-full border border-border-light bg-surface-primary text-text-secondary shadow-sm hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={localize('com_ui_reset_var', { 0: localize('com_ui_avatar') })}
              onClick={handleReset}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          ) : null}
          <input
            ref={fileInputRef}
            accept="image/png,.png,image/jpeg,.jpg,.jpeg,image/gif,.gif,image/webp,.webp"
            multiple={false}
            type="file"
            className="hidden"
            tabIndex={-1}
            onChange={(event) => {
              handleFileChange(event);
              event.currentTarget.value = '';
            }}
          />
        </div>
      </div>
    </>
  );
}

const MemoizedAvatar = memo(
  Avatar,
  (prevProps, nextProps) => prevProps.avatar?.filepath === nextProps.avatar?.filepath,
);
MemoizedAvatar.displayName = 'Avatar';

export default MemoizedAvatar;
