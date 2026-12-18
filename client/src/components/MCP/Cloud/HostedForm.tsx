import { useEffect, useId, useRef, useState } from 'react';
import { Plug, ArrowDownToLine, X } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import { Select, SelectValue, SelectTrigger, SelectContent, SelectItem } from '@lorehelm/client';
import type { CloudHostedInstall, CloudConnection } from '@lorehelm/data-provider';
import CloudDialog from './Dialog';
import { CloudButton } from './Actions';
import { useLocalize } from '~/hooks';

export default function HostedForm({
  onSaved,
  onClose,
  listing,
}: {
  listing?: { id: string; name: string };
  onSaved: (row: CloudConnection) => void;
  onClose: () => void;
}) {
  const t = useLocalize();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const client = useQueryClient();
  const [input, setInput] = useState<CloudHostedInstall>({
    listingId: listing?.id,
    name: listing?.name ?? '',
    endpoint: '',
    transport: 'streamable-http',
    authentication: 'anonymous',
    secret: '',
  });
  const [errors, setErrors] = useState<Partial<Record<'name' | 'endpoint' | 'secret', string>>>({});
  const mutation = useMutation(dataService.installHostedCloudMCP, {
    onSuccess: (row) => {
      void client.invalidateQueries([QueryKeys.cloudConnections]);
      if (active.current) onSaved(row);
    },
  });
  const close = () => {
    active.current = false;
    onClose();
  };
  const update = (field: 'name' | 'endpoint' | 'secret', value: string) => {
    setInput((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };
  const submit = () => {
    if (mutation.isLoading) return;
    const next: typeof errors = {};
    if (!input.name.trim()) next.name = t('com_ui_cloud_name_required');
    if (!input.endpoint.trim()) next.endpoint = t('com_ui_cloud_endpoint_required');
    else {
      try {
        const url = new URL(input.endpoint.trim());
        if (url.protocol !== 'https:' || url.username || url.password || url.hash)
          next.endpoint = t('com_ui_cloud_endpoint_invalid');
      } catch {
        next.endpoint = t('com_ui_cloud_endpoint_invalid');
      }
    }
    if (input.authentication !== 'anonymous' && !input.secret?.trim())
      next.secret = t('com_ui_cloud_secret_required');
    setErrors(next);
    if (Object.keys(next).length) {
      const field = Object.keys(next)[0];
      formRef.current?.querySelector<HTMLInputElement>(`[name="${field}"]`)?.focus();
      return;
    }
    mutation.mutate({ ...input, name: input.name.trim(), endpoint: input.endpoint.trim() });
  };
  return (
    <CloudDialog
      title={t('com_ui_cloud_hosted')}
      description={t('com_ui_cloud_hosted_note')}
      leading={
        <span className="cloud-hosted-logo">
          <Plug size={23} />
        </span>
      }
      onClose={close}
      className="cloud-hosted-dialog"
    >
      <form
        ref={formRef}
        className="cloud-hosted-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="cloud-hosted-intro">{t('com_ui_cloud_hosted_note')}</p>
        <label className="cloud-hosted-wide" htmlFor={`${id}-name`}>
          {t('com_ui_cloud_connection_name')}
          <input
            id={`${id}-name`}
            name="name"
            required
            maxLength={160}
            value={input.name}
            onChange={(event) => update('name', event.target.value)}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? `${id}-name-error` : undefined}
          />
          {errors.name && (
            <span id={`${id}-name-error`} className="cloud-field-error" role="alert">
              {errors.name}
            </span>
          )}
        </label>
        <label className="cloud-hosted-wide" htmlFor={`${id}-endpoint`}>
          {t('com_ui_cloud_endpoint')}
          <input
            id={`${id}-endpoint`}
            name="endpoint"
            required
            autoComplete="off"
            type="password"
            value={input.endpoint}
            onChange={(event) => update('endpoint', event.target.value)}
            aria-invalid={!!errors.endpoint}
            aria-describedby={errors.endpoint ? `${id}-endpoint-error` : undefined}
          />
          {errors.endpoint && (
            <span id={`${id}-endpoint-error`} className="cloud-field-error" role="alert">
              {errors.endpoint}
            </span>
          )}
        </label>
        <div className="cloud-hosted-choice">
          <label htmlFor={`${id}-transport`}>{t('com_ui_cloud_transport')}</label>
          <Select value={input.transport}>
            <SelectTrigger
              id={`${id}-transport`}
              className="cloud-auth-trigger"
              aria-label={t('com_ui_cloud_transport')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="cloud-auth-menu">
              <SelectItem value="streamable-http">{'Streamable HTTP'}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="cloud-hosted-choice">
          <label htmlFor={`${id}-auth`}>{t('com_ui_cloud_authentication')}</label>
          <Select
            value={input.authentication}
            onValueChange={(value) => {
              setInput((current) => ({
                ...current,
                authentication: value as CloudHostedInstall['authentication'],
                secret: '',
              }));
              setErrors((current) => ({ ...current, secret: undefined }));
            }}
          >
            <SelectTrigger
              id={`${id}-auth`}
              className="cloud-auth-trigger"
              aria-label={t('com_ui_cloud_authentication')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="cloud-auth-menu">
              <SelectItem value="anonymous">{t('com_ui_cloud_anonymous_oauth')}</SelectItem>
              <SelectItem value="bearer">{t('com_ui_cloud_bearer_token')}</SelectItem>
              <SelectItem value="api-key">{t('com_ui_cloud_api_key_header')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {input.authentication !== 'anonymous' && (
          <label className="cloud-hosted-wide" htmlFor={`${id}-secret`}>
            {t('com_ui_cloud_key_label')}
            <input
              id={`${id}-secret`}
              name="secret"
              required
              autoComplete="off"
              type="password"
              value={input.secret}
              onChange={(event) => update('secret', event.target.value)}
              aria-invalid={!!errors.secret}
              aria-describedby={errors.secret ? `${id}-secret-error` : undefined}
            />
            {errors.secret && (
              <span id={`${id}-secret-error`} className="cloud-field-error" role="alert">
                {errors.secret}
              </span>
            )}
          </label>
        )}
        {mutation.isError && (
          <p role="alert" className="cloud-hosted-wide cloud-field-error">
            {t('com_ui_cloud_operation_failed')}
          </p>
        )}
        <div className="cloud-hosted-actions cloud-hosted-wide">
          <CloudButton icon={X} onClick={close}>
            {t('com_ui_cancel')}
          </CloudButton>
          <CloudButton
            pending={mutation.isLoading}
            tone="primary"
            type="submit"
            icon={ArrowDownToLine}
          >
            {t(mutation.isLoading ? 'com_ui_cloud_checking' : 'com_ui_cloud_install')}
          </CloudButton>
        </div>
      </form>
    </CloudDialog>
  );
}
