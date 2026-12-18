import { useEffect, useRef, useState } from 'react';
import { useToastContext } from '@lorehelm/client';
import { useUploadAvatarMutation } from '~/data-provider';
import MCPIcon from '~/components/SidePanel/Agents/MCPIcon';
import { useLocalize } from '~/hooks';

type Props = {
  value?: string;
  appearance?: 'icon' | 'avatar';
  uploadLabel?: string;
  defaultIcon?: string;
  layout?: 'inline' | 'stacked';
  onChange: (url: string) => void;
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean;
};

function readImageDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
        return;
      }
      reject(new Error('Failed to read image'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

export default function MCPServiceIconField({
  value,
  onChange,
  onUploadingChange,
  disabled,
  appearance,
  uploadLabel,
  defaultIcon,
  layout,
}: Props) {
  const upload = useUploadAvatarMutation();
  const { showToast } = useToastContext();
  const localize = useLocalize();
  const [preview, setPreview] = useState('');
  const lastUploadedUrl = useRef<string | undefined>();

  useEffect(() => {
    if (!value) {
      lastUploadedUrl.current = undefined;
      setPreview('');
      return;
    }
    if (value !== lastUploadedUrl.current) {
      setPreview('');
    }
  }, [value]);

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    onUploadingChange?.(true);
    try {
      setPreview(await readImageDataUrl(file));
      const formData = new FormData();
      formData.append('file', file);
      formData.append('manual', 'false');
      const result = await upload.mutateAsync(formData);
      lastUploadedUrl.current = result.url;
      onChange(result.url);
    } catch {
      setPreview('');
      showToast({ status: 'error', message: localize('com_ui_upload_error') });
    } finally {
      onUploadingChange?.(false);
    }
  };

  return (
    <MCPIcon
      appearance={appearance}
      uploadLabel={uploadLabel}
      defaultIcon={defaultIcon}
      layout={layout}
      icon={preview || value}
      disabled={disabled || upload.isLoading}
      onIconChange={handleFile}
      onIconRemove={() => {
        lastUploadedUrl.current = undefined;
        setPreview('');
        onChange('');
      }}
    />
  );
}
