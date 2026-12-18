import type { PluginInstallationView } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { pluginReasonKey } from './copy';

export default function PluginStatus({ installation }: { installation: PluginInstallationView }) {
  const localize = useLocalize();
  let readiness:
    | 'com_ui_plugins_execution_ready'
    | 'com_ui_plugins_instructions_ready'
    | 'com_ui_plugins_execution_not_ready' = 'com_ui_plugins_execution_not_ready';
  if (installation.runtimeStatus === 'EXECUTION_READY')
    readiness = 'com_ui_plugins_execution_ready';
  if (installation.runtimeStatus === 'INSTRUCTIONS_READY')
    readiness = 'com_ui_plugins_instructions_ready';
  return (
    <dl className="mt-3 grid gap-1 text-xs text-text-secondary">
      <div>
        <dt className="inline">{localize('com_ui_plugins_installation')}: </dt>
        <dd className="inline">
          {localize('com_ui_plugins_installed')} · {installation.version}
        </dd>
      </div>
      <div>
        <dt className="inline">{localize('com_ui_plugins_user_state')}: </dt>
        <dd className="inline">
          {localize(installation.enabled ? 'com_ui_plugins_enabled' : 'com_ui_plugins_disabled')}
        </dd>
      </div>
      <div>
        <dt className="inline">{localize('com_ui_plugins_readiness')}: </dt>
        <dd className="inline">{localize(readiness)}</dd>
      </div>
      {installation.runtimeStatus === 'EXECUTION_READY' &&
      !installation.backend.codeExecutionAllowed ? (
        <div>{localize('com_ui_plugins_execution_denied')}</div>
      ) : null}
      {installation.runtimeStatus === 'BLOCKED' ? (
        <div role="status">
          {[...new Set(installation.requirements.reasons)].slice(0, 3).map((reason) => (
            <p key={reason}>{localize(pluginReasonKey(reason))}</p>
          ))}
        </div>
      ) : null}
    </dl>
  );
}
