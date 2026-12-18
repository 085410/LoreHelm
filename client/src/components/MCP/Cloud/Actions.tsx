import { useRef } from 'react';
import {
  Settings2,
  Pause,
  Play,
  Unplug,
  PlugZap,
  Trash2,
  KeyRound,
  LoaderCircle,
  Ellipsis,
} from 'lucide-react';
import {
  Switch,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@lorehelm/client';
import type { ButtonHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { CloudConnection } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

type ConnectionAction = 'enable' | 'disable' | 'disconnect' | 'reconnect';
type ConnectionActionsProps = {
  connection: CloudConnection;
  busy: boolean;
  onManage?: () => void;
  onAction: (action: ConnectionAction) => void;
  onRemove: (trigger?: HTMLButtonElement | null) => void;
  onAuthorize?: () => void;
  detail?: boolean;
};

export function CloudButton({
  icon: Icon,
  tone = 'secondary',
  pending = false,
  className = '',
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon;
  tone?: 'primary' | 'secondary' | 'danger';
  pending?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={`cloud-action-button cloud-action-${tone} ${className}`}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
    >
      {pending && <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />}
      {!pending && Icon && <Icon size={15} aria-hidden="true" />}
      {children}
    </button>
  );
}

export default function ConnectionActions({
  connection,
  busy,
  onManage,
  onAction,
  onRemove,
  onAuthorize,
  detail = false,
}: ConnectionActionsProps) {
  const t = useLocalize();
  const needsConfiguration =
    connection.authentication === 'REVOKED' ||
    connection.reason === 'CLOUD_CONFIGURATION_REQUIRED' ||
    (connection.auth === 'fields' && connection.reason === 'CLOUD_AUTHORIZATION_REQUIRED');
  const needsAuthorization =
    !needsConfiguration &&
    connection.auth !== 'fields' &&
    connection.reason === 'CLOUD_AUTHORIZATION_REQUIRED';
  const canResume = !needsConfiguration && !needsAuthorization;
  if (!detail)
    return (
      <CardActions
        connection={connection}
        busy={busy}
        onManage={onManage}
        onAction={onAction}
        onRemove={onRemove}
        canResume={canResume}
      />
    );
  return (
    <div className={detail ? 'cloud-detail-actions' : 'cloud-connection-actions'}>
      {onManage && (
        <CloudButton
          icon={Settings2}
          disabled={busy}
          tone={needsConfiguration ? 'primary' : 'secondary'}
          onClick={onManage}
        >
          {t(detail ? 'com_ui_cloud_edit_connection' : 'com_ui_cloud_manage_connection')}
        </CloudButton>
      )}
      {needsAuthorization && onAuthorize && (
        <CloudButton icon={KeyRound} tone="primary" disabled={busy} onClick={onAuthorize}>
          {t('com_ui_cloud_authorize')}
        </CloudButton>
      )}
      {canResume && !connection.disconnected && (
        <CloudButton
          icon={connection.enabled ? Pause : Play}
          disabled={busy}
          tone={connection.enabled ? 'secondary' : 'primary'}
          onClick={() => onAction(connection.enabled ? 'disable' : 'enable')}
        >
          {t(connection.enabled ? 'com_ui_cloud_disable' : 'com_ui_cloud_enable')}
        </CloudButton>
      )}
      {(!connection.disconnected || canResume) && (
        <CloudButton
          icon={connection.disconnected ? PlugZap : Unplug}
          disabled={busy}
          tone={connection.disconnected ? 'primary' : 'secondary'}
          onClick={() => onAction(connection.disconnected ? 'reconnect' : 'disconnect')}
        >
          {t(connection.disconnected ? 'com_ui_cloud_reconnect' : 'com_ui_cloud_disconnect')}
        </CloudButton>
      )}
      <CloudButton
        icon={Trash2}
        tone="danger"
        disabled={busy}
        onClick={(event) => onRemove(event.currentTarget)}
        aria-label={t('com_ui_cloud_remove_named', { name: connection.name })}
      >
        {t('com_ui_delete')}
      </CloudButton>
    </div>
  );
}

function CardActions({
  connection,
  busy,
  onManage,
  onAction,
  onRemove,
  canResume,
}: ConnectionActionsProps & { canResume: boolean }) {
  const t = useLocalize();
  const trigger = useRef<HTMLButtonElement>(null);
  const opensDialog = useRef(false);
  return (
    <div className="cloud-connection-actions">
      {onManage && (
        <button
          className="cloud-connection-manage"
          type="button"
          disabled={busy}
          onClick={onManage}
        >
          <Settings2 size={14} aria-hidden="true" />
          {t('com_ui_cloud_manage_connection')}
        </button>
      )}
      <div className="cloud-connection-quick">
        {canResume && !connection.disconnected && (
          <label className="cloud-connection-toggle-control">
            <span>{t(connection.enabled ? 'com_ui_cloud_enabled' : 'com_ui_cloud_disabled')}</span>
            <Switch
              className="cloud-connection-toggle"
              checked={connection.enabled}
              disabled={busy}
              aria-label={t('com_ui_cloud_toggle_named', { name: connection.name })}
              onCheckedChange={(enabled) => onAction(enabled ? 'enable' : 'disable')}
            />
          </label>
        )}
        {canResume && connection.disconnected && (
          <button
            className="cloud-connection-resume"
            type="button"
            disabled={busy}
            onClick={() => onAction('reconnect')}
          >
            <PlugZap size={14} aria-hidden="true" />
            {t('com_ui_cloud_reconnect')}
          </button>
        )}
        <DropdownMenu
          modal={false}
          onOpenChange={(open) => {
            if (open) opensDialog.current = false;
          }}
        >
          <DropdownMenuTrigger asChild>
            <button
              ref={trigger}
              className="cloud-connection-more"
              type="button"
              disabled={busy}
              aria-label={t('com_ui_cloud_more_named', { name: connection.name })}
              title={t('com_ui_cloud_advanced')}
            >
              <Ellipsis size={18} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="cloud-connection-menu"
            align="end"
            sideOffset={7}
            onCloseAutoFocus={(event) => {
              if (opensDialog.current) event.preventDefault();
            }}
          >
            {!connection.disconnected && (
              <>
                <DropdownMenuItem disabled={busy} onSelect={() => onAction('disconnect')}>
                  <Unplug size={15} aria-hidden="true" />
                  {t('com_ui_cloud_disconnect')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              variant="destructive"
              disabled={busy}
              onSelect={() => {
                opensDialog.current = true;
                onRemove(trigger.current);
              }}
              aria-label={t('com_ui_cloud_remove_named', { name: connection.name })}
            >
              <Trash2 size={15} aria-hidden="true" />
              {t('com_ui_cloud_remove')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
