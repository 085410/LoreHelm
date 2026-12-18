import { forwardRef, useEffect, useState } from 'react';
import { Eye, EyeOff, Check, Pencil, Trash2, Undo2 } from 'lucide-react';
import { SecretInput, useToastContext } from '@lorehelm/client';
import type { ComponentPropsWithoutRef } from 'react';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type WriteOnlySecretInputProps = ComponentPropsWithoutRef<typeof SecretInput> & {
  configured: boolean;
  resetKey?: string;
  onReveal?: () => Promise<string>;
  onCancelReplace?: () => void;
  operation?: 'KEEP' | 'REPLACE' | 'DELETE';
  onOperationChange?: (operation: 'KEEP' | 'REPLACE' | 'DELETE') => void;
};

const MASKED_SECRET = '••••••••••••';

const WriteOnlySecretInput = forwardRef<HTMLInputElement, WriteOnlySecretInputProps>(
  (
    {
      configured,
      resetKey,
      id,
      onReveal,
      onCancelReplace,
      operation,
      onOperationChange,
      onChange,
      ...inputProps
    },
    ref,
  ) => {
    const localize = useLocalize();
    const { showToast } = useToastContext();
    const [isReplacing, setIsReplacing] = useState(!configured);
    const [revealedSecret, setRevealedSecret] = useState('');
    const [isRevealed, setIsRevealed] = useState(false);
    const [isRevealing, setIsRevealing] = useState(false);

    useEffect(() => {
      setIsReplacing(!configured);
      setRevealedSecret('');
      setIsRevealed(false);
      setIsRevealing(false);
    }, [configured, resetKey]);

    const toggleReveal = async () => {
      if (isRevealed) {
        setIsRevealed(false);
        return;
      }
      if (revealedSecret) {
        setIsRevealed(true);
        return;
      }
      if (!onReveal || isRevealing) {
        return;
      }
      setIsRevealing(true);
      try {
        const secret = await onReveal();
        if (!secret) {
          throw new Error('Secret is empty');
        }
        setRevealedSecret(secret);
        setIsRevealed(true);
      } catch {
        showToast({
          status: 'error',
          message: localize('com_ui_mcp_secret_reveal_failed'),
        });
      } finally {
        setIsRevealing(false);
      }
    };

    const actionClass =
      'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-heavy disabled:opacity-50';

    if (configured && operation === 'DELETE') {
      return (
        <div
          data-secret-state="pending-delete"
          className="flex flex-wrap items-start gap-3 rounded-lg bg-surface-secondary px-3 py-3"
        >
          <Trash2 aria-hidden="true" className="size-4 shrink-0 text-text-secondary" />
          <div className="min-w-0 flex-1 basis-40 space-y-1">
            <p className="text-sm font-medium text-text-primary">
              {localize('com_ui_mcp_secret_pending_delete')}
            </p>
            <p className="text-xs leading-5 text-text-secondary">
              {localize('com_ui_mcp_secret_pending_delete_hint')}
            </p>
          </div>
          <button
            type="button"
            className={`${actionClass} ml-auto self-center`}
            onClick={() => {
              setIsReplacing(false);
              onOperationChange?.('KEEP');
            }}
          >
            <Undo2 aria-hidden="true" className="size-3.5" />
            {localize('com_ui_mcp_undo_secret_delete')}
          </button>
        </div>
      );
    }

    if (configured && !isReplacing && operation !== 'REPLACE') {
      return (
        <div className="space-y-2">
          <div className="lorehelm-secret-control flex min-w-0 items-center gap-1 rounded-lg border border-border-light bg-transparent px-1.5 transition-colors hover:border-border-medium">
            <input
              id={id}
              aria-label={inputProps['aria-label']}
              type="text"
              value={isRevealed ? revealedSecret : MASKED_SECRET}
              readOnly
              autoComplete="off"
              data-secret-state={isRevealed ? 'revealed' : 'configured'}
              className="lorehelm-secret-value h-10 min-w-0 flex-1 border-0 bg-transparent px-1.5 text-sm tracking-wider text-text-secondary"
            />
            {onReveal ? (
              <button
                type="button"
                disabled={isRevealing}
                aria-busy={isRevealing}
                aria-label={localize(
                  isRevealed ? 'com_ui_mcp_hide_saved_secret' : 'com_ui_mcp_reveal_saved_secret',
                )}
                className={actionClass}
                onClick={toggleReveal}
              >
                {isRevealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            ) : null}
            <button
              type="button"
              className={actionClass}
              onClick={() => {
                setRevealedSecret('');
                setIsRevealed(false);
                setIsReplacing(true);
              }}
            >
              <Pencil aria-hidden="true" className="size-3.5" />
              {localize('com_ui_mcp_replace_secret')}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-0.5">
            <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
              <Check aria-hidden="true" className="size-3.5" />
              {localize('com_ui_mcp_secret_configured_status')}
            </span>
            {onOperationChange ? (
              <button
                type="button"
                className={`${actionClass} text-text-destructive`}
                onClick={() => {
                  setRevealedSecret('');
                  setIsRevealed(false);
                  setIsReplacing(false);
                  onOperationChange('DELETE');
                }}
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
                {localize('com_ui_mcp_delete_secret')}
              </button>
            ) : null}
          </div>
        </div>
      );
    }

    return (
      <div data-secret-state={configured ? 'replacing' : 'empty'} className="space-y-2">
        <SecretInput
          id={id}
          ref={ref}
          placeholder={localize('com_ui_mcp_secret_placeholder')}
          {...inputProps}
          className={cn('lorehelm-soft-input', inputProps.className)}
          containerClassName={cn('lorehelm-soft-focus', inputProps.containerClassName)}
          onChange={(event) => {
            onChange?.(event);
            onOperationChange?.(event.target.value ? 'REPLACE' : 'KEEP');
          }}
        />
        {configured ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <p className="text-xs leading-5 text-text-secondary">
              {localize('com_ui_mcp_secret_replacing_hint')}
            </p>
            <button
              type="button"
              className={`${actionClass} ml-auto`}
              onClick={() => {
                onCancelReplace?.();
                onOperationChange?.('KEEP');
                setIsReplacing(false);
              }}
            >
              {localize('com_ui_mcp_cancel_replace_secret')}
            </button>
          </div>
        ) : null}
      </div>
    );
  },
);

WriteOnlySecretInput.displayName = 'WriteOnlySecretInput';

export default WriteOnlySecretInput;
