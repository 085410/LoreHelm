import { useRef } from 'react';
import { Plus, LoaderCircle } from 'lucide-react';
import { useToastContext } from '@lorehelm/client';
import {
  agentAvatarPresetPath,
  mergeFileConfig,
  fileConfig as defaultFileConfig,
} from '@lorehelm/data-provider';
import type { AgentWorkbenchConfig } from '@lorehelm/data-provider';
import { useGetFileConfig, useUploadAgentPortraitMutation } from '~/data-provider';
import ResourceAvatar from '~/components/ui/ResourceAvatar';
import { useLocalize } from '~/hooks';
import { getAgentAvatarUrl } from '~/utils/agents';
import type { AgentAvatarData } from '~/utils/agents';
import './style.css';

export default function Avatar({
  agent,
  value,
  onChange,
  onBusyChange,
  disabled = false,
  compact = false,
}: {
  agent: AgentAvatarData;
  value: AgentWorkbenchConfig['avatar'];
  publicationRequired?: boolean;
  onChange: (avatar: AgentWorkbenchConfig['avatar']) => void;
  onBusyChange?: (busy: boolean) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const input = useRef<HTMLInputElement>(null);
  const upload = useUploadAgentPortraitMutation();
  const { data: config = defaultFileConfig } = useGetFileConfig({ select: mergeFileConfig });
  const locked = disabled || upload.isLoading;
  const source =
    value.kind === 'preset' ? agentAvatarPresetPath(value.key) : getAgentAvatarUrl(agent);
  const src = value.kind === 'upload' ? value.filepath : source;
  const choose = async (file?: File) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      showToast({ status: 'error', message: localize('com_ui_avatar_image_required') });
      return;
    }
    if (config.avatarSizeLimit && file.size > config.avatarSizeLimit) {
      showToast({
        status: 'error',
        message: localize('com_ui_upload_invalid_var', {
          0: Number((config.avatarSizeLimit / 1024 / 1024).toFixed(1)),
        }),
      });
      return;
    }
    onBusyChange?.(true);
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      onChange(await upload.mutateAsync(form));
    } catch {
      showToast({ status: 'error', message: localize('com_ui_avatar_upload_failed') });
    } finally {
      onBusyChange?.(false);
    }
  };
  return (
    <div className={`rate-avatar-picker ${compact ? 'rate-avatar-picker-compact' : ''}`}>
      <button
        type="button"
        className="rate-avatar-trigger"
        aria-label={localize('com_ui_upload_agent_avatar_label')}
        title={localize('com_ui_agent_change_avatar')}
        disabled={locked}
        onClick={() => input.current?.click()}
      >
        <ResourceAvatar
          src={src}
          alt={agent.name ?? ''}
          className={compact ? 'size-10' : 'size-[72px]'}
          loading="eager"
        />
        <span className="rate-avatar-add" aria-hidden="true">
          {upload.isLoading ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <Plus className="size-3" />
          )}
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        tabIndex={-1}
        aria-label={localize('com_ui_upload_agent_avatar_label')}
        disabled={locked}
        onChange={(event) => {
          void choose(event.target.files?.[0]);
          event.currentTarget.value = '';
        }}
      />
    </div>
  );
}
