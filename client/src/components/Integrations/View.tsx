import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import copy from 'copy-to-clipboard';
import { Link, useSearchParams } from 'react-router-dom';
import { DEFAULT_INTEGRATION_TIMEZONE } from '@lorehelm/data-provider';
import { Copy, KeyRound, Plus, Power, Radio, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import {
  Button,
  CloseButton,
  Input,
  OGDialog,
  OGDialogClose,
  OGDialogTemplate,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Textarea,
} from '@lorehelm/client';
import type { IntegrationChannel, IntegrationCredential } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import { useAuthContext, useLocalize } from '~/hooks';
import {
  useIntegrationsQuery,
  useIntegrationMutation,
  useIntegrationSessionsQuery,
  useIntegrationEligibleAgentsQuery,
} from '~/data-provider';
import './style.css';
import IntegrationGuide, { IntegrationGuideDownload } from './Guide';
import IntegrationHero from './Hero';

type Action =
  | { channel: IntegrationChannel; action: 'rotate' | 'publish' | 'disable' }
  | { channel: IntegrationChannel; action: 'delete'; sessionId: string };
const confirmation: Record<Action['action'], TranslationKeys> = {
  rotate: 'com_ui_integration_rotate_confirm',
  publish: 'com_ui_integration_publish_confirm',
  disable: 'com_ui_integration_disable_confirm',
  delete: 'com_ui_integration_delete_confirm',
};
const commonTimezones = [DEFAULT_INTEGRATION_TIMEZONE, 'UTC'];
const availableTimezones = (Intl.supportedValuesOf?.('timeZone') ?? []).filter(
  (zone) => !commonTimezones.includes(zone),
);
function errorMessage(error: unknown, fallback: string): string {
  const body = (error as { response?: { data?: { message?: string } } })?.response?.data;
  return typeof body?.message === 'string' ? body.message : fallback;
}
function endpoint(channel: IntegrationChannel) {
  return `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/api/integrations/v1/${channel.id}`;
}
function CopyValue({ value, label }: { value: string; label: string }) {
  const localize = useLocalize();
  const [copied, setCopied] = useState(false);
  return (
    <div className="integration-copy">
      <code>{value}</code>
      <Button variant="outline" size="sm" aria-label={label} onClick={() => setCopied(copy(value))}>
        <Copy className="size-4" aria-hidden="true" />
        {localize(copied ? 'com_ui_integration_copied' : 'com_ui_integration_copy')}
      </Button>
    </div>
  );
}
export default function IntegrationsView() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { i18n } = useTranslation();
  const query = useIntegrationsQuery();
  const [searchParams] = useSearchParams();
  const channelId = searchParams.get('channel');
  const mutation = useIntegrationMutation();
  const createTrigger = useRef<HTMLButtonElement | null>(null);
  const guideTrigger = useRef<HTMLButtonElement | null>(null);
  const actionTrigger = useRef<HTMLButtonElement | null>(null);
  const [create, setCreate] = useState(false);
  const [editing, setEditing] = useState<IntegrationChannel | null>(null);
  const [name, setName] = useState(() => localize('com_ui_integration_default_name'));
  const [agentId, setAgentId] = useState('');
  const [timezone, setTimezone] = useState<string>(DEFAULT_INTEGRATION_TIMEZONE);
  const [rpm, setRpm] = useState(20);
  const [concurrency, setConcurrency] = useState(2);
  const [accessMode, setAccessMode] = useState<'key' | 'allowlist'>('allowlist');
  const [sourceIps, setSourceIps] = useState('');
  const [sourceOrigins, setSourceOrigins] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [historyUser, setHistoryUser] = useState('');
  const [error, setError] = useState('');
  const [secret, setSecret] = useState<IntegrationCredential | null>(null);
  const [panel, setPanel] = useState<{
    channel: IntegrationChannel;
    type: 'guide' | 'sessions';
  } | null>(null);
  const selected = panel?.channel;
  const [action, setAction] = useState<Action | null>(null);
  const sessions = useIntegrationSessionsQuery(
    panel?.type === 'sessions' ? selected?.id : undefined,
    historyUser || undefined,
  );
  const agents = useIntegrationEligibleAgentsQuery(create && !editing);
  const available = agents.data?.agents ?? [];
  const selectedAgentId =
    agentId || available.find((agent) => agent.name === '益阳市环保信息助手')?.id || '';
  const timezoneLabel = (zone: string) =>
    zone === DEFAULT_INTEGRATION_TIMEZONE ? localize('com_ui_application_timezone_shanghai') : zone;
  const closeSecret = () => {
    setSecret(null);
    mutation.reset();
  };
  const report = (caught: unknown) =>
    setError(errorMessage(caught, localize('com_ui_integration_error')));
  async function publish(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    try {
      const settings = {
        name,
        agentId: selectedAgentId,
        timezone,
        requestsPerMinute: rpm,
        maxConcurrent: concurrency,
        accessMode,
        allowedIps: sourceIps
          .split(/[,\n]/)
          .map((value) => value.trim())
          .filter(Boolean),
        allowedOrigins: sourceOrigins
          .split(/[,\n]/)
          .map((value) => value.trim())
          .filter(Boolean),
      };
      const result = await mutation.mutateAsync(
        editing ? { id: editing.id, settings } : { create: settings },
      );
      if (result) {
        setCreate(false);
        if (!editing && result.channel.accessMode === 'allowlist') {
          guideTrigger.current = createTrigger.current;
          setPanel({ channel: result.channel, type: 'guide' });
        } else if (result.apiKey) setSecret({ channel: result.channel, apiKey: result.apiKey });
        setName('');
        setAgentId('');
      }
    } catch (caught) {
      report(caught);
    }
  }
  async function confirm() {
    if (!action) return;
    setError('');
    try {
      const result = await mutation.mutateAsync(
        action.action === 'delete'
          ? { id: action.channel.id, sessionId: action.sessionId }
          : { id: action.channel.id, action: action.action },
      );
      setAction(null);
      if (result?.apiKey) setSecret({ channel: result.channel, apiKey: result.apiKey });
    } catch (caught) {
      report(caught);
    }
  }
  const closeDialogButton = (
    <OGDialogClose asChild>
      <CloseButton
        className="integration-dialog-close absolute right-4 top-4"
        aria-label={localize('com_ui_integration_close')}
      />
    </OGDialogClose>
  );
  return (
    <WorkspaceBackground className="rate-integrations">
      <div className="integration-container">
        {!channelId && <IntegrationHero />}
        {!channelId && (
          <section className="integration-intro">
            <h2>{localize('com_ui_integration_channels')}</h2>
            <Button
              ref={createTrigger}
              variant="submit"
              onClick={() => {
                actionTrigger.current = null;
                setError('');
                setEditing(null);
                setName(localize('com_ui_integration_default_name'));
                setAgentId('');
                setTimezone(DEFAULT_INTEGRATION_TIMEZONE);
                setAccessMode('allowlist');
                setSourceIps('');
                setSourceOrigins('');
                setCreate(true);
              }}
            >
              <Plus className="size-4" aria-hidden="true" />
              {localize('com_ui_integration_create')}
            </Button>
          </section>
        )}
        {error && !create && !action && (
          <p role="alert" className="integration-error">
            {error}
          </p>
        )}
        {query.isLoading && <Spinner className="size-5" />}
        {query.isError && (
          <div role="alert">
            <p>{localize('com_ui_integration_load_error')}</p>
            <Button variant="outline" onClick={() => void query.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          </div>
        )}
        {!channelId && query.data?.channels.length === 0 && (
          <div className="integration-empty">
            <Radio aria-hidden="true" />
            <p>{localize('com_ui_integration_empty')}</p>
          </div>
        )}
        {!channelId && (
          <div className="integration-catalog">
            {query.data?.channels.map((channel) => {
              const params = new URLSearchParams(searchParams);
              params.set('channel', channel.id);
              return (
                <article
                  key={channel.id}
                  className="integration-catalog-card resource-card-surface"
                >
                  <ResourceCardBackdrop preset="ice" />
                  <Link
                    to={`?${params.toString()}`}
                    className="integration-catalog-link"
                    aria-label={localize('com_ui_agents_open_named', { 0: channel.name })}
                  >
                    <div className="integration-card-title">
                      <h3>{channel.name}</h3>
                      <span className="integration-state" data-enabled={channel.enabled}>
                        {localize(
                          channel.enabled
                            ? 'com_ui_integration_enabled'
                            : 'com_ui_integration_disabled',
                        )}
                      </span>
                    </div>
                    <p>{channel.agentName}</p>
                    <span className="integration-catalog-access">
                      {localize(
                        channel.accessMode === 'allowlist'
                          ? 'com_ui_integration_allowlist'
                          : 'com_ui_integration_key_access',
                      )}
                    </span>
                    <span className="integration-catalog-open">
                      {localize('com_ui_business_skills_scenario_details')} →
                    </span>
                  </Link>
                </article>
              );
            })}
          </div>
        )}
        {channelId &&
          query.data &&
          !query.data.channels.some((channel) => channel.id === channelId) && (
            <p role="alert" className="integration-error">
              {localize('com_ui_integration_not_found')}
            </p>
          )}
        {channelId && (
          <div className="integration-grid">
            {query.data?.channels
              .filter((channel) => channel.id === channelId)
              .map((channel) => (
                <article key={channel.id} className="integration-card">
                  <div className="integration-card-title">
                    <h3>{channel.name}</h3>
                    <span className="integration-state" data-enabled={channel.enabled}>
                      {localize(
                        channel.enabled
                          ? 'com_ui_integration_enabled'
                          : 'com_ui_integration_disabled',
                      )}
                    </span>
                  </div>
                  <p>{channel.agentName}</p>
                  <div className="integration-access">
                    <span>
                      {localize(
                        channel.accessMode === 'allowlist'
                          ? 'com_ui_integration_allowlist'
                          : 'com_ui_integration_key_access',
                      )}
                    </span>
                    <span>{localize('com_ui_integration_history_policy')}</span>
                  </div>
                  {channel.accessMode === 'allowlist' && (
                    <p className="integration-meta">
                      {localize('com_ui_integration_allowed_sources', {
                        ips: channel.allowedIps.join(', '),
                        origins: channel.allowedOrigins.join(', '),
                      })}
                    </p>
                  )}
                  <p className="integration-meta">
                    {localize('com_ui_integration_executor')}: {channel.executorName} ·{' '}
                    {localize('com_ui_integration_version', {
                      version: channel.publicationRevision,
                    })}
                    {' · '}
                    {localize('com_ui_application_timezone')}: {timezoneLabel(channel.timezone)}
                  </p>
                  {channel.needsPublish && (
                    <p role="status" className="integration-stale">
                      {localize('com_ui_integration_stale')}
                    </p>
                  )}
                  <dl className="integration-activity">
                    <div>
                      <dt>{localize('com_ui_integration_processing')}</dt>
                      <dd>
                        {channel.activeRuns} / {channel.maxConcurrent}
                      </dd>
                    </div>
                    <div>
                      <dt>{localize('com_ui_integration_this_minute')}</dt>
                      <dd>
                        {channel.requestsThisMinute} / {channel.requestsPerMinute}
                      </dd>
                    </div>
                    <div>
                      <dt>{localize('com_ui_integration_last_request')}</dt>
                      <dd>
                        {channel.lastRequestAt
                          ? new Date(channel.lastRequestAt).toLocaleString()
                          : localize('com_ui_integration_no_activity')}
                      </dd>
                    </div>
                  </dl>
                  <div className="integration-control">
                    <Button
                      variant={channel.enabled ? 'destructive' : 'outline'}
                      size="sm"
                      disabled={mutation.isLoading}
                      onClick={(event) => {
                        setError('');
                        actionTrigger.current = event.currentTarget;
                        if (channel.enabled) setAction({ channel, action: 'disable' });
                        else
                          void mutation
                            .mutateAsync({ id: channel.id, action: 'enable' })
                            .catch(report);
                      }}
                    >
                      <Power className="size-3.5" aria-hidden="true" />
                      {localize(
                        channel.enabled
                          ? 'com_ui_integration_disable'
                          : 'com_ui_integration_enable',
                      )}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={mutation.isLoading || channel.activeRuns > 0}
                      onClick={(event) => {
                        actionTrigger.current = event.currentTarget;
                        setEditing(channel);
                        setName(channel.name);
                        setAgentId(channel.agentId);
                        setTimezone(channel.timezone);
                        setAccessMode(channel.accessMode);
                        setSourceIps(channel.allowedIps.join('\n'));
                        setSourceOrigins(channel.allowedOrigins.join('\n'));
                        setRpm(channel.requestsPerMinute);
                        setConcurrency(channel.maxConcurrent);
                        setError('');
                        setCreate(true);
                      }}
                    >
                      <Settings2 className="size-3.5" aria-hidden="true" />
                      {localize('com_ui_integration_access_settings')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(event) => {
                        guideTrigger.current = event.currentTarget;
                        setPanel({ channel, type: 'sessions' });
                        setError('');
                      }}
                    >
                      {localize('com_ui_integration_sessions')}
                    </Button>
                  </div>
                  <label className="integration-label">
                    {localize('com_ui_integration_endpoint')}
                  </label>
                  <CopyValue
                    value={endpoint(channel)}
                    label={localize('com_ui_integration_endpoint')}
                  />
                  <div className="integration-actions">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(event) => {
                        guideTrigger.current = event.currentTarget;
                        setPanel({ channel, type: 'guide' });
                        setError('');
                      }}
                    >
                      {localize('com_ui_integration_docs')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={mutation.isLoading || channel.activeRuns > 0}
                      onClick={(event) => {
                        actionTrigger.current = event.currentTarget;
                        setAction({ channel, action: 'publish' });
                        setError('');
                      }}
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      {localize('com_ui_integration_publish')}
                    </Button>
                    {channel.accessMode !== 'allowlist' && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={mutation.isLoading}
                        onClick={(event) => {
                          actionTrigger.current = event.currentTarget;
                          setAction({ channel, action: 'rotate' });
                          setError('');
                        }}
                      >
                        <KeyRound className="size-3.5" aria-hidden="true" />
                        {localize('com_ui_integration_rotate')}
                      </Button>
                    )}
                  </div>
                </article>
              ))}
          </div>
        )}
      </div>
      <OGDialog
        triggerRef={actionTrigger.current ? actionTrigger : createTrigger}
        open={create}
        onOpenChange={(open) => {
          if (!mutation.isLoading) {
            setCreate(open);
            setError('');
          }
        }}
      >
        <OGDialogTemplate
          title={localize(
            editing ? 'com_ui_integration_access_settings' : 'com_ui_integration_create',
          )}
          description={localize('com_ui_integration_agent_help')}
          buttons={closeDialogButton}
          showCancelButton={false}
          className="rate-integrations integration-dialog"
          mainClassName="integration-dialog-body"
          main={
            <form
              id="integration-create"
              onSubmit={(event) => void publish(event)}
              className="integration-form"
            >
              <label htmlFor="integration-name">
                {localize('com_ui_integration_name')}
                <Input
                  id="integration-name"
                  value={name}
                  maxLength={80}
                  required
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label id="integration-agent-label">{localize('com_ui_integration_agent')}</label>
              <Select value={selectedAgentId} onValueChange={setAgentId} disabled={!!editing}>
                <SelectTrigger
                  aria-labelledby="integration-agent-label"
                  aria-describedby="integration-agent-author-help"
                >
                  <SelectValue placeholder={localize('com_ui_integration_agent')} />
                </SelectTrigger>
                <SelectContent>
                  {editing && !available.some((agent) => agent.id === editing.agentId) && (
                    <SelectItem value={editing.agentId}>{editing.agentName}</SelectItem>
                  )}
                  {available.map((agent) => (
                    <SelectItem key={agent.id} value={agent.id}>
                      {agent.name || agent.id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="integration-agent-author-help" className="integration-meta">
                {localize(
                  'com_ui_integration_author_only',
                  /^zh(?:-|$)/i.test(i18n.language)
                    ? {
                        defaultValue: '仅可发布本账户创建、已保存且可运行的 智能体编排 智能体。',
                        fallbackLng: [],
                      }
                    : undefined,
                )}
              </p>
              {agents.isFetching && <Spinner className="size-4" />}
              {!editing && agents.isSuccess && !agents.isFetching && !available.length && (
                <p className="integration-meta">
                  {localize(
                    'com_ui_integration_no_authored_agents',
                    /^zh(?:-|$)/i.test(i18n.language)
                      ? {
                          defaultValue: '暂无可发布的智能体。',
                          fallbackLng: [],
                        }
                      : undefined,
                  )}
                </p>
              )}
              {agents.isError && <p role="alert">{localize('com_ui_integration_error')}</p>}
              <p className="integration-meta">
                {localize('com_ui_integration_executor')}: {user?.name || user?.username}
              </p>
              <label id="integration-access-label">
                {localize('com_ui_integration_access_mode')}
              </label>
              <Select
                value={accessMode}
                onValueChange={(value) => setAccessMode(value as 'key' | 'allowlist')}
              >
                <SelectTrigger aria-labelledby="integration-access-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="allowlist">
                    {localize('com_ui_integration_allowlist')}
                  </SelectItem>
                  <SelectItem value="key">{localize('com_ui_integration_key_access')}</SelectItem>
                </SelectContent>
              </Select>
              {accessMode === 'allowlist' && (
                <fieldset className="integration-source-fields">
                  <legend>{localize('com_ui_integration_access_settings')}</legend>
                  <label htmlFor="integration-ips">{localize('com_ui_integration_ips')}</label>
                  <Textarea
                    id="integration-ips"
                    value={sourceIps}
                    required
                    rows={2}
                    placeholder="192.0.2.10"
                    onChange={(event) => setSourceIps(event.target.value)}
                  />
                  <label htmlFor="integration-origins">
                    {localize('com_ui_integration_origins')}
                  </label>
                  <Textarea
                    id="integration-origins"
                    value={sourceOrigins}
                    rows={2}
                    placeholder="https://example.com"
                    onChange={(event) => setSourceOrigins(event.target.value)}
                  />
                  <p className="integration-meta">{localize('com_ui_integration_source_help')}</p>
                </fieldset>
              )}
              <label id="integration-timezone-label">
                {localize('com_ui_application_timezone')}
              </label>
              <Select value={timezone} onValueChange={setTimezone}>
                <SelectTrigger aria-labelledby="integration-timezone-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!commonTimezones.includes(timezone) &&
                    !availableTimezones.includes(timezone) && (
                      <SelectItem value={timezone}>{timezone}</SelectItem>
                    )}
                  {[...commonTimezones, ...availableTimezones].map((zone) => (
                    <SelectItem key={zone} value={zone}>
                      {timezoneLabel(zone)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="integration-fields">
                <label htmlFor="integration-rpm">
                  {localize('com_ui_integration_rpm')}
                  <Input
                    id="integration-rpm"
                    type="number"
                    min={1}
                    max={120}
                    value={rpm}
                    required
                    onChange={(event) => setRpm(Number(event.target.value))}
                  />
                </label>
                <label htmlFor="integration-concurrency">
                  {localize('com_ui_integration_concurrency')}
                  <Input
                    id="integration-concurrency"
                    type="number"
                    min={1}
                    max={4}
                    value={concurrency}
                    required
                    onChange={(event) => setConcurrency(Number(event.target.value))}
                  />
                </label>
              </div>
              {error && (
                <p role="alert" className="integration-error">
                  {error}
                </p>
              )}
            </form>
          }
          selection={
            <Button
              type="submit"
              variant="submit"
              form="integration-create"
              disabled={
                !name.trim() ||
                !selectedAgentId ||
                mutation.isLoading ||
                (accessMode === 'allowlist' && !sourceIps.trim())
              }
            >
              {mutation.isLoading && <Spinner className="size-4" />}
              {localize(editing ? 'com_ui_save' : 'com_ui_integration_create')}
            </Button>
          }
        />
      </OGDialog>
      <OGDialog
        triggerRef={actionTrigger.current ? actionTrigger : createTrigger}
        open={!!secret}
        onOpenChange={(open) => {
          if (!open) closeSecret();
        }}
      >
        <OGDialogTemplate
          title={localize('com_ui_integration_secret')}
          description={localize('com_ui_integration_secret_help')}
          className="rate-integrations integration-dialog"
          buttons={closeDialogButton}
          showCancelButton={false}
          main={
            secret && (
              <div className="integration-form">
                <CopyValue value={secret.apiKey} label={localize('com_ui_integration_secret')} />
                <label>{localize('com_ui_integration_endpoint')}</label>
                <CopyValue
                  value={endpoint(secret.channel)}
                  label={localize('com_ui_integration_endpoint')}
                />
              </div>
            )
          }
          selection={
            <Button variant="submit" onClick={closeSecret}>
              {localize('com_ui_integration_saved')}
            </Button>
          }
        />
      </OGDialog>
      <OGDialog
        triggerRef={actionTrigger}
        open={!!action}
        onOpenChange={(open) => {
          if (!open && !mutation.isLoading) {
            setAction(null);
            setError('');
          }
        }}
      >
        <OGDialogTemplate
          title={action?.channel.name ?? ''}
          className="rate-integrations integration-dialog"
          buttons={closeDialogButton}
          main={
            <>
              <p>{action && localize(confirmation[action.action])}</p>
              {error && (
                <p role="alert" className="integration-error">
                  {error}
                </p>
              )}
            </>
          }
          selection={
            <Button
              variant={action?.action === 'disable' ? 'destructive' : undefined}
              disabled={mutation.isLoading}
              onClick={() => void confirm()}
            >
              {mutation.isLoading && <Spinner className="size-4" />}
              {localize(
                action?.action === 'disable' ? 'com_ui_integration_disable' : 'com_ui_confirm',
              )}
            </Button>
          }
        />
      </OGDialog>
      <OGDialog
        triggerRef={guideTrigger}
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
      >
        <OGDialogTemplate
          title={selected?.name ?? ''}
          description={localize(
            panel?.type === 'sessions' ? 'com_ui_integration_sessions' : 'com_ui_integration_docs',
          )}
          className={
            'rate-integrations integration-dialog integration-guide' +
            (panel?.type === 'guide' ? ' integration-guide-docs' : '')
          }
          headerClassName={
            panel?.type === 'guide' ? 'integration-guide-header text-left' : undefined
          }
          footerClassName={panel?.type === 'guide' ? 'integration-guide-actions' : undefined}
          buttons={
            <>
              {panel?.type === 'guide' && selected && (
                <IntegrationGuideDownload channel={selected} base={endpoint(selected)} />
              )}
              {closeDialogButton}
            </>
          }
          showCancelButton={false}
          mainClassName="integration-dialog-body"
          main={
            <div className="integration-form">
              {panel?.type === 'guide' ? (
                selected && <IntegrationGuide channel={selected} base={endpoint(selected)} />
              ) : (
                <>
                  <p>{localize('com_ui_integration_history_policy')}</p>
                  <form
                    className="integration-history-filter"
                    onSubmit={(event) => {
                      event.preventDefault();
                      setHistoryUser(historySearch.trim());
                    }}
                  >
                    <label htmlFor="integration-history-user">
                      {localize('com_ui_integration_platform_user')}
                    </label>
                    <div>
                      <Input
                        id="integration-history-user"
                        value={historySearch}
                        maxLength={200}
                        placeholder={localize('com_ui_integration_user_placeholder')}
                        onChange={(event) => setHistorySearch(event.target.value)}
                      />
                      <Button type="submit" variant="outline" size="sm">
                        {localize('com_ui_search')}
                      </Button>
                    </div>
                  </form>
                  {sessions.data?.pages[0].usage && (
                    <p role="status" className="integration-note">
                      {localize('com_ui_integration_user_usage', sessions.data.pages[0].usage)}
                    </p>
                  )}
                  {sessions.isLoading && <Spinner className="size-4" />}
                  {sessions.isError && (
                    <Button variant="outline" onClick={() => void sessions.refetch()}>
                      {localize('com_ui_retry')}
                    </Button>
                  )}
                  {sessions.data?.pages[0].sessions.length === 0 && (
                    <p>{localize('com_ui_integration_sessions_empty')}</p>
                  )}
                  {sessions.data?.pages
                    .flatMap((page) => page.sessions)
                    .map((item) => (
                      <div key={item.id} className="integration-session">
                        <div>
                          <strong>{item.title}</strong>
                          <p className="integration-meta">
                            {new Date(item.updatedAt).toLocaleString()} · {item.subject}
                            {item.active ? ` · ${localize('com_ui_integration_active')}` : ''}
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="icon"
                          disabled={item.active || mutation.isLoading}
                          aria-label={localize('com_ui_delete')}
                          onClick={() => {
                            if (selected) {
                              actionTrigger.current = guideTrigger.current;
                              setPanel(null);
                              setAction({
                                channel: selected,
                                action: 'delete',
                                sessionId: item.id,
                              });
                              setError('');
                            }
                          }}
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  {sessions.hasNextPage && (
                    <Button
                      variant="outline"
                      disabled={sessions.isFetchingNextPage}
                      onClick={() => void sessions.fetchNextPage()}
                    >
                      {localize('com_ui_load_more')}
                    </Button>
                  )}
                </>
              )}
            </div>
          }
        />
      </OGDialog>
    </WorkspaceBackground>
  );
}
