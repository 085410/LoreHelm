import HostedForm from './HostedForm';
import Market from './Market';
import { admissionKey, admissionDescription } from './Status';
import CloudDetail, { CloudConnectionImage } from './Document';
import ConnectionActions, { CloudButton } from './Actions';
import ConnectionTools from './Tools';
import CloudDialog from './Dialog';
import { useSearchParams } from 'react-router-dom';
import { useEffect, useState, useRef, useId } from 'react';
import {
  ArrowDownToLine,
  LoaderCircle,
  Plus,
  Plug,
  ExternalLink,
  CheckCircle2,
  CirclePause,
  Save,
  X,
  Trash2,
  ShieldX,
} from 'lucide-react';
import { dataService } from '@lorehelm/data-provider';
import type {
  CloudCatalogEntry,
  CloudListing,
  CloudConnection,
  CloudField,
} from '@lorehelm/data-provider';
import { useCloudConnections, useCloudMutation, useCloudDetail } from '~/data-provider/Cloud';
import './market.css';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks/useLocalize';

const statusKey = (row: CloudConnection): TranslationKeys => {
  if (row.disconnected) return 'com_ui_cloud_disconnected';
  if (row.authentication === 'REVOKED') return 'com_ui_cloud_revoked';
  if (row.reason === 'CLOUD_SESSION_SCHEMA_CHANGED') return 'com_ui_cloud_schema_changed';
  if (row.reason === 'CLOUD_REMOTE_GONE') return 'com_ui_cloud_gone';
  if (row.reason === 'CLOUD_CONFIGURATION_REQUIRED') return 'com_ui_cloud_configure';
  if (row.reason === 'CLOUD_AUTHORIZATION_REQUIRED')
    return row.fields.length ? 'com_ui_cloud_credentials_check' : 'com_ui_cloud_authorize';
  if (row.reason === 'CLOUD_REMOTE_RATE_LIMITED') return 'com_ui_cloud_rate_limited';
  if (row.reason === 'CLOUD_TARGET_BLOCKED') return 'com_ui_cloud_address_blocked';
  if (!row.enabled && row.health === 'READY') return 'com_ui_cloud_disabled';
  if (row.discovery === 'PARTIAL') return 'com_ui_cloud_partial';
  if (row.health !== 'READY') return 'com_ui_cloud_offline';
  return row.enabled ? 'com_ui_cloud_ready' : 'com_ui_cloud_disabled';
};
export default function CloudHub({ installed = false }: { installed?: boolean }) {
  const t = useLocalize();
  const [manual, setManual] = useState(false);
  const [selectedItem, setSelected] = useState<
    CloudCatalogEntry | CloudListing | CloudConnection
  >();
  const [values, setValues] = useState<Record<string, string>>({});
  const [connectionName, setConnectionName] = useState('');
  const [authorization, setAuthorization] = useState(false);
  const [error, setError] = useState(false);
  const [existing, setExisting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    row: CloudConnection;
    action: 'remove' | 'revoke';
  }>();
  const [confirmationError, setConfirmationError] = useState(false);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const toolListRef = useRef<HTMLDivElement>(null);
  const toolListId = useId();
  const selectionRevision = useRef(0);
  const submitting = useRef(false);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const confirmationTrigger = useRef<HTMLButtonElement | null>(null);
  const connections = useCloudConnections();
  const mutation = useCloudMutation();
  const { refetch } = connections;
  const current = connections.data?.find((item) => item.id === selectedItem?.id);
  const selected =
    selectedItem &&
    'configRevision' in selectedItem &&
    current &&
    current.configRevision >= selectedItem.configRevision
      ? current
      : selectedItem;
  const [searchParams, setSearchParams] = useSearchParams();
  const completion = searchParams.get('cloud_oauth');
  const attemptedCompletion = useRef<string>();
  useEffect(() => {
    if (!completion || attemptedCompletion.current === completion) return;
    attemptedCompletion.current = completion;
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(completion)) {
      setError(true);
      return;
    }
    setAuthorization(true);
    void dataService
      .completeCloudMCPOAuth(completion)
      .then(async () => {
        await refetch();
        setSearchParams({ scope: 'cloud-installed' }, { replace: true });
      })
      .catch(() => setError(true))
      .finally(() => setAuthorization(false));
  }, [completion, refetch, setSearchParams]);
  useEffect(() => {
    setSelected(undefined);
    setValues({});
    setEditing(false);
  }, [installed]);
  const close = () => {
    selectionRevision.current++;
    setSelected(undefined);
    setValues({});
    setConnectionName('');
    setError(false);
    setInvalid({});
    setEditing(false);
    setAuthorization(false);
    mutation.reset();
  };
  const open = (row: CloudCatalogEntry | CloudListing | CloudConnection) => {
    selectionRevision.current++;
    if (!selectedItem && document.activeElement instanceof HTMLButtonElement)
      detailTrigger.current = document.activeElement;
    const matches =
      'configRevision' in row
        ? []
        : (connections.data?.filter((connection) => connection.listingId === row.id) ?? []);
    const existingConnection =
      matches.find((connection) => connection.enabled && !connection.disconnected) ?? matches[0];
    setSelected(existingConnection ?? row);
    setExisting(false);
    setValues({});
    setConnectionName(row.name);
    setError(false);
    setInvalid({});
    setEditing(false);
    mutation.reset();
  };
  const detail = useCloudDetail(
    selected?.provider === 'modelscope' && !('configRevision' in selected)
      ? selected.id
      : undefined,
  );
  const resolved =
    selected && !('configRevision' in selected) ? (detail.data?.listing ?? selected) : selected;
  const fields: CloudField[] = resolved?.fields ?? [];
  const isConnection = selected != null && 'configRevision' in selected;
  const installable =
    selected &&
    (isConnection ||
      (resolved && (!('availability' in resolved) || resolved.availability === 'CONNECTABLE')));
  const change = (
    row: CloudConnection,
    action: 'enable' | 'disable' | 'disconnect' | 'reconnect' | 'revoke',
  ) => {
    const revision = selectionRevision.current;
    mutation.mutate(
      { id: row.id, change: { action, configRevision: row.configRevision } },
      {
        onSuccess: (result) => {
          if (revision !== selectionRevision.current || !('configRevision' in result)) return;
          setSelected((previous) => (previous?.id === row.id ? result : previous));
        },
      },
    );
  };
  const editConnection = () => {
    setEditing(true);
    setValues({});
    setInvalid({});
    setError(false);
    mutation.reset();
  };
  const confirmAction = (
    row: CloudConnection,
    action: 'remove' | 'revoke',
    trigger?: HTMLButtonElement | null,
  ) => {
    confirmationTrigger.current =
      trigger ??
      (document.activeElement instanceof HTMLButtonElement ? document.activeElement : null);
    setConfirmation({ row, action });
    setConfirmationError(false);
  };
  const applyConfirmation = async () => {
    if (!confirmation || mutation.isLoading || submitting.current) return;
    submitting.current = true;
    setConfirmationError(false);
    const revision = selectionRevision.current;
    const { row, action } = confirmation;
    try {
      const result = await mutation.mutateAsync(
        action === 'remove'
          ? { remove: row.id }
          : { id: row.id, change: { action, configRevision: row.configRevision } },
      );
      if (revision === selectionRevision.current && selected?.id === row.id && isConnection) {
        if (action === 'remove') close();
        else if ('configRevision' in result) {
          setSelected(result);
          setEditing(false);
          setValues({});
        }
      }
      setConfirmation(undefined);
    } catch {
      setConfirmationError(true);
    } finally {
      submitting.current = false;
    }
  };
  const submit = async () => {
    if (!selected || mutation.isLoading || submitting.current) return;
    if (isConnection && !Object.values(values).some((value) => value.trim())) return;
    const next: Record<string, boolean> = {};
    if (!isConnection && !connectionName.trim()) next.name = true;
    for (const field of fields)
      if (field.required && !values[field.key]?.trim()) next[field.key] = true;
    setInvalid(next);
    if (Object.keys(next).length) {
      formRef.current?.querySelector<HTMLInputElement>('input:invalid')?.focus();
      return;
    }
    const revision = selectionRevision.current;
    submitting.current = true;
    try {
      const result = await mutation.mutateAsync(
        isConnection
          ? {
              id: selected.id,
              change: {
                action: 'configure',
                configRevision: (selected as CloudConnection).configRevision,
                endpoint: values.endpoint || undefined,
                values: Object.fromEntries(
                  Object.entries(values).filter(([key]) => key !== 'endpoint'),
                ),
              },
            }
          : { install: { listingId: selected.id, values, name: connectionName } },
      );
      if (revision === selectionRevision.current && 'configRevision' in result) {
        setSelected(result);
        setValues({});
        setEditing(false);
      }
    } catch {
      if (revision === selectionRevision.current) setError(true);
    } finally {
      submitting.current = false;
    }
  };
  const authorize = async () => {
    if (!selected) return;
    setAuthorization(true);
    setError(false);
    try {
      const result = await dataService.authorizeCloudMCP(selected.id);
      window.location.assign(result.url);
    } catch {
      setError(true);
      setAuthorization(false);
    }
  };
  const providerLabel = (provider: string) =>
    ({
      modelscope: 'ModelScope',
      manual: t('com_ui_cloud_provider_manual'),
    })[provider];
  let submitKey: TranslationKeys = isConnection
    ? 'com_ui_cloud_save_verify'
    : 'com_ui_cloud_install';
  if (mutation.isLoading) submitKey = 'com_ui_cloud_checking';
  const connectionDetail = selected ? (
    <CloudDetail row={resolved ?? selected} onClose={close} triggerRef={detailTrigger}>
      {isConnection && (
        <div className="cloud-connection-overview">
          <div
            className="cloud-connection-banner"
            data-ready={
              (selected as CloudConnection).enabled &&
              !(selected as CloudConnection).disconnected &&
              (selected as CloudConnection).health === 'READY'
            }
            role="status"
          >
            {(selected as CloudConnection).enabled &&
            !(selected as CloudConnection).disconnected &&
            (selected as CloudConnection).health === 'READY' ? (
              <CheckCircle2 size={22} aria-hidden="true" />
            ) : (
              <CirclePause size={22} aria-hidden="true" />
            )}
            <div>
              <p className="font-semibold">{t(statusKey(selected as CloudConnection))}</p>
              {(selected as CloudConnection).health === 'READY' &&
                (selected as CloudConnection).enabled &&
                !(selected as CloudConnection).disconnected && (
                  <p className="mt-1 text-xs">{t('com_ui_cloud_ready_note')}</p>
                )}
            </div>
          </div>
          <dl className="cloud-connection-facts">
            <div>
              <dt>{t('com_ui_cloud_installed_label')}</dt>
              <dd>{t('com_ui_cloud_installed_yes')}</dd>
            </div>
            <div>
              <dt>{t('com_ui_cloud_authentication')}</dt>
              <dd>
                {t(
                  `com_ui_cloud_auth_${(selected as CloudConnection).authentication}` as TranslationKeys,
                )}
              </dd>
            </div>
            <div className="cloud-connection-discovery">
              <dt>{t('com_ui_cloud_discovery_label')}</dt>
              <dd>
                <span>
                  {t(
                    `com_ui_cloud_discovery_${(selected as CloudConnection).discovery}` as TranslationKeys,
                  )}
                </span>
                <CloudButton
                  className="cloud-discovered-link"
                  aria-controls={toolListId}
                  disabled={editing}
                  onClick={() => {
                    toolListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    toolListRef.current?.querySelector('input')?.focus({ preventScroll: true });
                  }}
                >
                  {t('com_ui_cloud_view_tools', { count: (selected as CloudConnection).toolCount })}
                  <ArrowDownToLine size={12} aria-hidden="true" />
                </CloudButton>
              </dd>
            </div>
          </dl>
          {!editing && (
            <ConnectionActions
              connection={selected as CloudConnection}
              detail
              busy={mutation.isLoading || authorization}
              onManage={fields.length ? editConnection : undefined}
              onAction={(action) => change(selected as CloudConnection, action)}
              onRemove={(trigger) => confirmAction(selected as CloudConnection, 'remove', trigger)}
              onAuthorize={() => void authorize()}
            />
          )}
          {!editing &&
            fields.length > 0 &&
            (selected as CloudConnection).authentication !== 'REVOKED' && (
              <p className="cloud-saved-note">{t('com_ui_cloud_saved_configuration')}</p>
            )}
          {!editing && (
            <div ref={toolListRef} id={toolListId}>
              <ConnectionTools key={selected.id} connection={selected as CloudConnection} />
            </div>
          )}
        </div>
      )}
      {!installable && (
        <>
          <div className="cloud-connection-unavailable" role={detail.isError ? 'alert' : 'status'}>
            {detail.isLoading ? (
              <LoaderCircle className="animate-spin" size={22} />
            ) : (
              <Plug size={22} />
            )}
            <h4>{t(detail.isLoading ? 'com_ui_loading' : admissionKey(resolved))}</h4>
            {!detail.isLoading && <p>{t(admissionDescription(resolved))}</p>}
            {resolved?.provider === 'modelscope' &&
              'availability' in resolved &&
              resolved.availability === 'EXTERNAL_SETUP' && (
                <a
                  href={resolved.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cloud-provider-setup-link"
                >
                  {t('com_ui_cloud_get_personal_endpoint')}
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
              )}
            {(detail.isError ||
              (resolved &&
                'admissionReason' in resolved &&
                resolved.admissionReason === 'DETAIL_UNAVAILABLE')) && (
              <CloudButton className="mt-3" onClick={() => void detail.refetch()}>
                {t('com_ui_retry')}
              </CloudButton>
            )}
            {!detail.isLoading &&
              !detail.isError &&
              resolved &&
              'availability' in resolved &&
              !['LOCAL_ONLY', 'LEGACY_SSE'].includes(resolved.availability) && (
                <CloudButton
                  tone="primary"
                  icon={Plug}
                  className="mt-4"
                  onClick={() => setExisting(true)}
                >
                  {t('com_ui_cloud_existing_instance')}
                </CloudButton>
              )}
          </div>
          {existing && (
            <HostedForm
              key={selected.id}
              listing={{ id: selected.id, name: selected.name }}
              onSaved={open}
              onClose={() => setExisting(false)}
            />
          )}
        </>
      )}
      {installable && (!isConnection || editing) && (
        <form
          ref={formRef}
          noValidate
          className="cloud-connect-form mt-5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {isConnection && (
            <div className="cloud-form-wide cloud-edit-heading">
              <h4>{t('com_ui_cloud_edit_connection')}</h4>
              <p>{t('com_ui_cloud_edit_note')}</p>
            </div>
          )}
          {!isConnection && (
            <label className="block text-sm">
              {t('com_ui_cloud_connection_name')}
              <input
                value={connectionName}
                required
                aria-invalid={!!invalid.name}
                maxLength={160}
                onChange={(event) => {
                  setConnectionName(event.target.value);
                  setInvalid((current) => ({ ...current, name: false }));
                }}
                className="mt-1 w-full rounded-lg border border-border-light bg-transparent p-2"
              />
              {invalid.name && (
                <span className="cloud-field-error" role="alert">
                  {t('com_ui_cloud_name_required')}
                </span>
              )}
            </label>
          )}
          {fields.map((field) => (
            <label key={field.key} className="block text-sm">
              {t(
                field.location === 'endpoint' ? 'com_ui_cloud_endpoint' : 'com_ui_cloud_key_label',
              )}
              {fields.length > 1 ? ` · ${field.label}` : ''}
              {field.required ? ' *' : ''}
              <input
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                required={field.required}
                aria-invalid={!!invalid[field.key]}
                value={values[field.key] ?? ''}
                onChange={(event) => {
                  setValues((current) => ({ ...current, [field.key]: event.target.value }));
                  setInvalid((current) => ({ ...current, [field.key]: false }));
                }}
                className="mt-1 w-full rounded-lg border border-border-light bg-transparent p-2"
              />
              {invalid[field.key] && (
                <span className="cloud-field-error" role="alert">
                  {t(
                    field.location === 'endpoint'
                      ? 'com_ui_cloud_endpoint_required'
                      : 'com_ui_cloud_secret_required',
                  )}
                </span>
              )}
            </label>
          ))}
          {fields.some((field) => field.location !== 'endpoint') && (
            <p className="cloud-form-wide text-xs leading-5 text-text-secondary">
              {t('com_ui_cloud_personal_key')}
            </p>
          )}
          {(error || mutation.isError) && (
            <p role="alert" className="cloud-form-wide text-sm text-red-600">
              {t('com_ui_cloud_operation_failed')}
            </p>
          )}
          <div className="cloud-connect-actions cloud-form-wide">
            {isConnection && (
              <CloudButton
                icon={X}
                disabled={mutation.isLoading}
                onClick={() => {
                  setEditing(false);
                  setValues({});
                  setInvalid({});
                  setError(false);
                  mutation.reset();
                }}
              >
                {t('com_ui_cancel')}
              </CloudButton>
            )}
            <CloudButton
              type="submit"
              icon={isConnection ? Save : ArrowDownToLine}
              tone="primary"
              pending={mutation.isLoading}
              disabled={isConnection && !Object.values(values).some((value) => value.trim())}
            >
              {t(submitKey)}
            </CloudButton>
          </div>
        </form>
      )}
      {isConnection &&
        !editing &&
        (selected as CloudConnection).authentication !== 'REVOKED' &&
        (fields.length > 0 || (selected as CloudConnection).authentication === 'AUTHENTICATED') && (
          <details className="cloud-connection-advanced">
            <summary>{t('com_ui_cloud_advanced')}</summary>
            {(selected as CloudConnection).authentication === 'AUTHENTICATED' && (
              <p>{t('com_ui_cloud_external_principal_note')}</p>
            )}
            <p>{t('com_ui_cloud_revoke_note')}</p>
            <CloudButton
              icon={ShieldX}
              tone="danger"
              disabled={mutation.isLoading}
              onClick={() => confirmAction(selected as CloudConnection, 'revoke')}
            >
              {t('com_ui_cloud_revoke')}
            </CloudButton>
          </details>
        )}
      <details className="cloud-connect-notes">
        <summary>{t('com_ui_cloud_connection_notes')}</summary>
        <p>{t('com_ui_cloud_unspecified_terms')}</p>
        <p>{t('com_ui_cloud_status_note')}</p>
      </details>
    </CloudDetail>
  ) : null;
  return (
    <section className="cloud-hub" data-testid="cloud-mcp-hub">
      {connectionDetail}
      {confirmation && (
        <CloudDialog
          title={t(
            confirmation.action === 'remove' ? 'com_ui_cloud_remove' : 'com_ui_cloud_revoke',
          )}
          description={t(
            confirmation.action === 'remove'
              ? 'com_ui_cloud_remove_note'
              : 'com_ui_cloud_revoke_note',
          )}
          className="cloud-confirm-dialog"
          triggerRef={confirmationTrigger}
          busy={mutation.isLoading}
          leading={
            <span className="cloud-confirm-icon">
              <Trash2 size={22} aria-hidden="true" />
            </span>
          }
          onClose={() => {
            if (!mutation.isLoading) setConfirmation(undefined);
          }}
        >
          <div className="cloud-confirm-content">
            <p className="cloud-confirm-name">{confirmation.row.name}</p>
            <p className="cloud-confirm-status">{t(statusKey(confirmation.row))}</p>
            <p>
              {t(
                confirmation.action === 'remove'
                  ? 'com_ui_cloud_remove_note'
                  : 'com_ui_cloud_revoke_note',
              )}
            </p>
            {confirmationError && (
              <p role="alert" className="cloud-field-error">
                {t('com_ui_cloud_operation_failed')}
              </p>
            )}
            <div className="cloud-confirm-actions">
              <CloudButton disabled={mutation.isLoading} onClick={() => setConfirmation(undefined)}>
                {t('com_ui_cancel')}
              </CloudButton>
              <CloudButton
                icon={confirmation.action === 'remove' ? Trash2 : ShieldX}
                tone="danger"
                pending={mutation.isLoading}
                onClick={() => void applyConfirmation()}
              >
                {t(
                  confirmation.action === 'remove' ? 'com_ui_cloud_remove' : 'com_ui_cloud_revoke',
                )}
              </CloudButton>
            </div>
          </div>
        </CloudDialog>
      )}
      {manual && (
        <HostedForm
          onClose={() => setManual(false)}
          onSaved={(row) => {
            setManual(false);
            open(row);
          }}
        />
      )}
      {authorization && (
        <p role="status" className="mb-3 text-sm">
          {t('com_ui_cloud_checking')}
        </p>
      )}
      {!installed ? (
        <Market
          connections={connections.data ?? []}
          onOpen={open}
          onHosted={() => setManual((value) => !value)}
        />
      ) : (
        <>
          <div className="cloud-connections-heading">
            <p>{t('com_ui_cloud_connections_intro')}</p>
            <button
              type="button"
              className="cloud-hosted-button"
              onClick={() => setManual((value) => !value)}
            >
              <Plus size={15} />
              {t('com_ui_cloud_hosted_short')}
            </button>
          </div>
          {connections.isLoading && (
            <p role="status" className="flex gap-2 p-6">
              <LoaderCircle className="animate-spin" />
              {t('com_ui_loading')}
            </p>
          )}
          {connections.isError && (
            <p role="alert" className="cloud-market-notice">
              {t('com_ui_cloud_unavailable')}
            </p>
          )}
          <div className="cloud-connections-grid">
            {connections.data?.map((row) => (
              <article key={row.id} className="cloud-connection-card" data-connection-id={row.id}>
                <button
                  type="button"
                  disabled={mutation.isLoading}
                  onClick={() => open(row)}
                  className="cloud-connection-title"
                >
                  <CloudConnectionImage connection={row} />
                  <h3>{row.name}</h3>
                </button>
                <div className="cloud-connection-meta">
                  <span>{providerLabel(row.provider)}</span>
                  <span>{t('com_ui_cloud_tool_count', { count: row.toolCount })}</span>
                </div>
                <p className="cloud-connection-status" data-testid="cloud-connection-status">
                  {t(statusKey(row))}
                </p>
                <ConnectionActions
                  connection={row}
                  busy={mutation.isLoading}
                  onManage={() => open(row)}
                  onAction={(action) => change(row, action)}
                  onRemove={(trigger) => confirmAction(row, 'remove', trigger)}
                />
              </article>
            ))}
          </div>
          {connections.data?.length === 0 && (
            <p className="cloud-market-empty">{t('com_ui_cloud_none_installed')}</p>
          )}
        </>
      )}
      {(mutation.isError || error) && (
        <p role="alert" className="mt-4">
          {t('com_ui_cloud_operation_failed')}
        </p>
      )}
    </section>
  );
}
