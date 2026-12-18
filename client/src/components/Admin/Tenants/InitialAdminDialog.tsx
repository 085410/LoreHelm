import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { dataService } from '@lorehelm/data-provider';
import { Button, CloseButton, OGDialog, OGDialogTemplate, Spinner } from '@lorehelm/client';
import type { TInitialTenantAdminCredentials, TTenant } from '@lorehelm/data-provider';
import { copyTextToClipboard } from '~/utils/clipboard';
import { useLocalize } from '~/hooks';
import { getResponseStatus } from '~/utils';
import { useTenantAdminCopy } from './tenantAdminCopy';

export default function InitialAdminDialog({
  tenant,
  account,
  onClose,
}: {
  tenant: TTenant;
  account?: string;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const copy = useTenantAdminCopy();
  const [credentials, setCredentials] = useState<TInitialTenantAdminCredentials>();
  const [loading, setLoading] = useState(true);
  const [errorStatus, setErrorStatus] = useState<number>();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmingClose, setConfirmingClose] = useState(false);
  const request = useRef(0);
  const dialog = useRef<HTMLDivElement>(null);
  const priorFocus = useRef<HTMLElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);

  const loadCredentials = useCallback(async () => {
    const attempt = ++request.current;
    setLoading(true);
    setErrorStatus(undefined);
    try {
      const result = await dataService.getInitialTenantAdmin(tenant._id);
      if (attempt === request.current) setCredentials(result);
    } catch (error) {
      if (attempt === request.current) setErrorStatus(getResponseStatus(error) ?? 500);
    } finally {
      if (attempt === request.current) setLoading(false);
    }
  }, [tenant._id]);

  useEffect(() => {
    void loadCredentials();
    return () => {
      request.current += 1;
    };
  }, [loadCredentials]);

  useLayoutEffect(() => {
    if (confirmingClose) {
      backButton.current?.focus({ preventScroll: true });
    } else if (priorFocus.current) {
      const target = dialog.current?.contains(priorFocus.current)
        ? priorFocus.current
        : closeButton.current;
      target?.focus({ preventScroll: true });
      priorFocus.current = null;
    }
  }, [confirmingClose]);

  const copyAccount = async () => {
    if (!credentials || !dialog.current) return;
    const text = [
      `${localize('com_auth_tenant')}: ${tenant.slug}`,
      `${localize('com_auth_account')}: ${credentials.account}`,
      `${localize('com_auth_password')}: ${credentials.password}`,
    ].join('\n');
    const copied = await copyTextToClipboard(text, dialog.current);
    setCopyState(copied ? 'copied' : 'failed');
  };

  const requestClose = () => {
    const active = document.activeElement;
    priorFocus.current = active instanceof HTMLElement ? active : null;
    setConfirmingClose(true);
  };

  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (confirmingClose) setConfirmingClose(false);
        else requestClose();
      }}
    >
      <OGDialogTemplate
        ref={dialog}
        title={
          confirmingClose
            ? localize(
                'com_ui_tenant_admin_credentials_confirm_close',
                copy.confirmClose
                  ? { defaultValue: copy.confirmClose, fallbackLng: [] }
                  : undefined,
              )
            : localize(
                'com_ui_tenant_admin_credentials_title',
                copy.title ? { defaultValue: copy.title, fallbackLng: [] } : undefined,
              )
        }
        description={
          confirmingClose
            ? localize('com_ui_tenant_admin_credentials_confirm_recorded', {
                tenant: tenant.name,
                ...(copy.confirmRecorded && {
                  defaultValue: copy.confirmRecorded,
                  fallbackLng: [],
                }),
              })
            : tenant.name
        }
        showCancelButton={false}
        className={`lorehelm-dialog-atmosphere w-[calc(100%-2rem)] ${confirmingClose ? 'max-w-sm' : 'max-w-md'}`}
        headerClassName="break-words text-left"
        main={
          !confirmingClose && (
            <div className="space-y-4">
              <CloseButton
                ref={closeButton}
                aria-label={localize('com_ui_close')}
                className="absolute right-4 top-4"
                onClick={requestClose}
              />
              <div className="flex items-start gap-3 rounded-xl border border-border-light bg-surface-secondary p-4">
                <KeyRound
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-[var(--rate-accent)]"
                />
                <p className="text-sm leading-5 text-text-secondary">
                  {localize(
                    'com_ui_tenant_admin_credentials_record',
                    copy.record ? { defaultValue: copy.record, fallbackLng: [] } : undefined,
                  )}
                </p>
              </div>
              <dl className="space-y-3">
                <div>
                  <dt className="text-xs text-text-secondary">{localize('com_auth_tenant')}</dt>
                  <dd className="mt-1 break-all font-mono text-sm">{tenant.slug}</dd>
                </div>
                {(credentials?.account ?? account) && (
                  <div>
                    <dt className="text-xs text-text-secondary">{localize('com_auth_account')}</dt>
                    <dd className="mt-1 break-all font-mono text-sm">
                      {credentials?.account ?? account}
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="mb-1 text-xs text-text-secondary">
                    {localize(
                      'com_ui_tenant_admin_credentials_password',
                      copy.initial ? { defaultValue: copy.initial, fallbackLng: [] } : undefined,
                    )}
                  </dt>
                  <dd className="flex min-h-10 items-center rounded-xl border border-border-light px-3 py-2">
                    {loading ? (
                      <span
                        role="status"
                        className="inline-flex items-center gap-2 text-sm text-text-secondary"
                      >
                        <Spinner className="size-4" />
                        {localize('com_ui_loading')}
                      </span>
                    ) : (
                      <span className="min-w-0 select-text break-all font-mono text-sm">
                        {credentials?.password ?? '—'}
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
              {credentials && (
                <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                  {copyState === 'failed' && (
                    <p role="alert" className="mr-auto text-sm text-text-secondary">
                      {localize('com_ui_copy_failed')}
                    </p>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-w-28"
                    onClick={() => void copyAccount()}
                  >
                    {copyState === 'copied' ? (
                      <Check className="size-4" aria-hidden="true" />
                    ) : (
                      <Copy className="size-4" aria-hidden="true" />
                    )}
                    <span aria-live="polite">
                      {copyState === 'copied'
                        ? localize('com_ui_copied')
                        : localize(
                            'com_ui_tenant_admin_credentials_copy_account',
                            copy.copyAccount
                              ? { defaultValue: copy.copyAccount, fallbackLng: [] }
                              : undefined,
                          )}
                    </span>
                  </Button>
                </div>
              )}
              {errorStatus && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p role="alert" className="text-sm text-text-secondary">
                    {errorStatus === 404
                      ? localize(
                          'com_ui_tenant_admin_credentials_unavailable',
                          copy.unavailable
                            ? { defaultValue: copy.unavailable, fallbackLng: [] }
                            : undefined,
                        )
                      : localize(
                          'com_ui_tenant_admin_credentials_failed',
                          copy.failed ? { defaultValue: copy.failed, fallbackLng: [] } : undefined,
                        )}
                  </p>
                  {errorStatus !== 404 && (
                    <Button variant="outline" size="sm" onClick={() => void loadCredentials()}>
                      {localize('com_ui_retry')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )
        }
        mainClassName={confirmingClose ? 'hidden' : undefined}
        footerClassName="flex-row justify-end gap-2 sm:space-x-0"
        buttons={
          confirmingClose && (
            <>
              <Button ref={backButton} variant="outline" onClick={() => setConfirmingClose(false)}>
                {localize(
                  'com_ui_tenant_admin_credentials_back',
                  copy.back ? { defaultValue: copy.back, fallbackLng: [] } : undefined,
                )}
              </Button>
              <Button variant="submit" onClick={onClose}>
                {localize('com_ui_confirm')}
              </Button>
            </>
          )
        }
      />
    </OGDialog>
  );
}
