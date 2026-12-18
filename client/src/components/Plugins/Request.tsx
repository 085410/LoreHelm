import { Button } from '@lorehelm/client';
import { AlertCircle, RotateCw, X } from 'lucide-react';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { pluginRequestCode } from '~/data-provider/Plugins/status';
import { pluginReasonKey } from './copy';
import { useLocalize } from '~/hooks';

export default function RequestNotice({
  error,
  pending,
  retry,
  label,
  dismiss = false,
}: {
  error: unknown;
  pending?: boolean;
  retry: () => void;
  label?: TranslationKeys;
  dismiss?: boolean;
}) {
  const localize = useLocalize();
  if (!error || pending) return null;
  const ActionIcon = dismiss ? X : RotateCw;
  return (
    <div
      role="alert"
      className="bg-surface-primary/70 my-3 flex flex-wrap items-center gap-3 rounded-xl border border-border-light px-4 py-3 text-sm"
    >
      <AlertCircle className="size-4 shrink-0 text-amber-600" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-text-secondary">
        {label ? (
          <span className="mr-2 font-medium text-text-primary">{localize(label)}</span>
        ) : null}
        {localize(pluginReasonKey(pluginRequestCode(error)))}
      </div>
      <Button variant="ghost" size="sm" onClick={retry}>
        <ActionIcon className="mr-1.5 size-3.5" aria-hidden="true" />
        {localize(dismiss ? 'com_ui_close' : 'com_ui_plugins_retry')}
      </Button>
    </div>
  );
}
