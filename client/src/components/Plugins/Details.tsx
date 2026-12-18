import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Download, Shield, UserRound } from 'lucide-react';
import {
  Button,
  Spinner,
  Select,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from '@lorehelm/client';
import type { PluginInstallationView } from '@lorehelm/data-provider';
import type { usePluginHub } from '~/data-provider/Plugins/queries';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import PluginMarkdown from './Markdown';
import RequestNotice from './Request';
import PluginStatus from './Status';
import PluginIcon from './Icon';
import Statistics from './Statistics';
import { pluginReasonKey } from './copy';
import { useLocalize } from '~/hooks';

export default function PluginDetails({
  hub,
  slug,
  onBack,
  onVersionChange,
  onUninstall,
}: {
  hub: ReturnType<typeof usePluginHub>;
  slug: string;
  onBack: () => void;
  onVersionChange: (version: string) => void;
  onUninstall: (installation: PluginInstallationView) => void;
}) {
  const localize = useLocalize();
  const versionId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [tab, setTab] = useState('introduction');
  const { current, version } = hub;
  const item = hub.detail.data?.item;
  const installedVersion = current?.version === version;
  const selectedBody = installedVersion ? hub.body.data?.body : hub.preview.data?.body;
  const documentQuery = installedVersion ? hub.body : hub.preview;
  const files = installedVersion ? current.files : hub.preview.data?.manifest.files;
  const name = item?.name || current?.name || slug;
  const description = item?.descriptionZh || item?.description || current?.description;
  const author =
    item?.publisher || current?.publisher || localize('com_ui_plugins_publisher_unknown');
  const backend = current?.backend ?? hub.inventory.data?.backend;
  const notInstalledKey = hub.selection.isSuccess
    ? 'com_ui_plugins_not_installed'
    : 'com_ui_plugins_status_unknown';
  const statusKey = current ? 'com_ui_plugins_installed' : notInstalledKey;
  const category = hub.categories.data?.find((entry) => entry.key === item?.category);
  const versions = [
    ...new Set([version, ...(hub.detail.data?.versions.map((v) => v.version) ?? [])]),
  ].filter(Boolean);
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <article className="plugin-hub-detail-page">
      <nav
        className="mb-7 flex min-w-0 items-center gap-2 text-sm text-text-secondary"
        aria-label={localize('com_ui_plugins_details')}
      >
        <OpenSidebar className="min-[769px]:hidden" />
        <Button variant="ghost" size="sm" onClick={onBack} className="shrink-0 gap-1.5">
          <ArrowLeft className="size-4" aria-hidden="true" />
          {localize('com_ui_plugins_back')}
        </Button>
        <span className="mx-1 h-4 border-l border-border-light" aria-hidden="true" />
        <span className="shrink-0">{localize('com_ui_plugin_hub')}</span>
        <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate text-text-primary">{name}</span>
      </nav>
      <div className="lorehelm-content-surface rounded-2xl border border-border-light p-5 md:p-8">
        <header className="plugin-hub-hero">
          <div className="flex min-w-0 items-start gap-4 md:gap-5">
            <PluginIcon url={item?.iconUrl} category={item?.category} large />
            <div className="min-w-0 flex-1">
              <h1
                ref={titleRef}
                tabIndex={-1}
                className="plugin-hub-detail-title text-2xl font-semibold tracking-tight outline-none"
              >
                {name}
              </h1>
              <p
                className={
                  description && description.length > 240
                    ? 'plugin-hub-summary mt-3 text-sm leading-7 text-text-secondary'
                    : 'mt-3 text-sm leading-7 text-text-secondary'
                }
              >
                {description}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-text-secondary">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="break-all">
                    {localize('com_ui_plugins_publisher_value', { publisher: author })}
                  </span>
                </span>
                {version ? (
                  <span className="shrink-0 tabular-nums">
                    {localize('com_ui_plugins_version_value', { version })}
                  </span>
                ) : null}
                <span>{localize(statusKey)}</span>
                {item ? <Statistics item={item} /> : null}
              </div>
            </div>
          </div>
          <div className="plugin-hub-actions">
            <label htmlFor={versionId} className="text-xs font-medium text-text-secondary">
              {localize('com_ui_plugins_version')}
            </label>
            <Select
              value={version}
              disabled={!versions.length || hub.mutation.isLoading}
              onValueChange={onVersionChange}
            >
              <SelectTrigger id={versionId} className="plugin-hub-version">
                <SelectValue placeholder={localize('com_ui_plugins_version')} />
              </SelectTrigger>
              <SelectContent className="plugin-hub-version-menu rounded-xl border-border-light bg-surface-primary text-text-primary shadow-lg">
                {versions.map((v) => (
                  <SelectItem key={v} value={v}>
                    {v}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex flex-wrap gap-2">
              {!current ? (
                <Button
                  variant="ghost"
                  className="skill-market-primary min-w-[120px] flex-1 rounded-xl"
                  disabled={!version || hub.mutation.isLoading || !hub.selection.isSuccess}
                  onClick={() => hub.mutation.mutate({ type: 'install', slug, version })}
                >
                  {hub.mutation.isLoading ? (
                    <Spinner className="size-4" aria-hidden="true" />
                  ) : (
                    <Download className="size-4" aria-hidden="true" />
                  )}
                  {localize('com_ui_plugins_install')}
                </Button>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    className="skill-market-primary flex-1 rounded-xl"
                    disabled={hub.mutation.isLoading}
                    onClick={() =>
                      hub.mutation.mutate({
                        type: 'enable',
                        id: current.id,
                        revision: current.revision,
                        enabled: !current.enabled,
                      })
                    }
                  >
                    {localize(current.enabled ? 'com_ui_plugins_disable' : 'com_ui_plugins_enable')}
                  </Button>
                  <Button
                    className="rounded-xl"
                    variant="outline"
                    disabled={version === current.version || !version || hub.mutation.isLoading}
                    onClick={() =>
                      hub.mutation.mutate({
                        type: 'update',
                        id: current.id,
                        revision: current.revision,
                        version,
                      })
                    }
                  >
                    {localize('com_ui_plugins_update')}
                  </Button>
                  <Button
                    className="rounded-xl"
                    variant="ghost"
                    disabled={hub.mutation.isLoading}
                    onClick={() => {
                      hub.mutation.reset();
                      onUninstall(current);
                    }}
                  >
                    {localize('com_ui_plugins_uninstall')}
                  </Button>
                </>
              )}
            </div>
          </div>
        </header>
        <RequestNotice
          error={hub.detail.error}
          pending={hub.detail.isFetching}
          retry={() => void hub.detail.refetch()}
        />
        <RequestNotice
          error={hub.selection.error}
          pending={hub.selection.isFetching}
          retry={() => void hub.selection.refetch()}
          label="com_ui_plugins_personal_status_error"
        />
        <RequestNotice
          error={hub.mutation.error}
          dismiss
          pending={hub.mutation.isLoading}
          retry={() => hub.mutation.reset()}
        />
        {hub.detail.isLoading ? (
          <p role="status" className="my-5 flex items-center gap-2 text-sm text-text-secondary">
            <Spinner className="size-4" />
            {localize('com_ui_plugins_loading_details')}
          </p>
        ) : null}
        <Tabs value={tab} onValueChange={setTab} className="mt-7">
          <TabsList
            className="plugin-hub-detail-tabs"
            aria-label={localize('com_ui_plugins_details')}
          >
            <TabsTrigger value="introduction">
              {localize('com_ui_plugins_introduction')}
            </TabsTrigger>
            <TabsTrigger value="versions">{localize('com_ui_plugins_version_history')}</TabsTrigger>
          </TabsList>
          <div className="plugin-hub-detail-layout">
            <div className="min-w-0">
              <TabsContent value="introduction" className="m-0 p-0">
                <section
                  className="plugin-hub-panel"
                  aria-label={localize('com_ui_plugins_documentation')}
                >
                  <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-semibold">
                      {localize('com_ui_plugins_documentation')}
                    </h2>
                    <span className="text-xs text-text-secondary">
                      {localize('com_ui_plugins_document_version', { version })}
                    </span>
                  </div>
                  {description && description.length > 240 ? (
                    <details className="mb-5 text-sm text-text-secondary">
                      <summary className="cursor-pointer">
                        {localize('com_ui_plugins_full_description')}
                      </summary>
                      <p className="mt-3 whitespace-pre-line leading-7">{description}</p>
                    </details>
                  ) : null}
                  <RequestNotice
                    error={documentQuery.error}
                    pending={documentQuery.isFetching}
                    retry={() => void documentQuery.refetch()}
                  />
                  {documentQuery.isFetching ? (
                    <p
                      role="status"
                      className="flex items-center gap-2 text-sm text-text-secondary"
                    >
                      <Spinner className="size-4" />
                      {localize('com_ui_plugins_loading_document')}
                    </p>
                  ) : null}
                  {selectedBody ? <PluginMarkdown body={selectedBody} /> : null}
                  {!selectedBody && documentQuery.isSuccess && !documentQuery.isFetching ? (
                    <p className="text-sm text-text-secondary">
                      {localize('com_ui_plugins_document_empty')}
                    </p>
                  ) : null}
                </section>
              </TabsContent>
              <TabsContent value="versions" className="m-0 p-0">
                <section
                  className="plugin-hub-panel"
                  aria-label={localize('com_ui_plugins_version_history')}
                >
                  <h2 className="mb-5 text-base font-semibold">
                    {localize('com_ui_plugins_version_history')}
                  </h2>
                  <ul className="divide-y divide-border-light">
                    {hub.detail.data?.versions.map((entry) => (
                      <li key={entry.version} className="py-5 first:pt-0 last:pb-0">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
                          <h3 className="text-sm font-semibold">
                            {localize('com_ui_plugins_version_value', { version: entry.version })}
                          </h3>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              onVersionChange(entry.version);
                              setTab('introduction');
                            }}
                          >
                            {localize('com_ui_plugins_view_version')}
                          </Button>
                        </div>
                        <p className="whitespace-pre-line break-words text-sm leading-6 text-text-secondary">
                          {entry.changelog || localize('com_ui_plugins_changelog_empty')}
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              </TabsContent>
              <details className="plugin-hub-panel mt-5">
                <summary className="cursor-pointer text-sm font-medium">
                  {localize('com_ui_plugins_technical')}
                </summary>
                <div className="mt-4 space-y-3 text-xs leading-6 text-text-secondary">
                  <p>{localize('com_ui_plugins_signature_unverified')}</p>
                  {current && installedVersion ? (
                    <>
                      <p className="break-all">
                        {localize('com_ui_plugins_sha256')}: {current.digest}
                      </p>
                      <p>
                        {localize('com_ui_plugins_license')}:{' '}
                        {current.requirements.license ?? localize('com_ui_plugins_license_unknown')}
                      </p>
                      <ul>
                        {current.requirements.dependencies.map((d) => (
                          <li key={d}>{d}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  <ul className="space-y-2">
                    {files?.map((file) => (
                      <li key={file.path} className="break-all">
                        <span className="font-medium text-text-primary">{file.path}</span> ·{' '}
                        {file.size} B<br />
                        <span>{file.sha256}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </div>
            <aside className="min-w-0 space-y-5">
              <section
                className="plugin-hub-panel"
                aria-label={localize('com_ui_plugins_information')}
              >
                <h2 className="mb-2 text-base font-semibold">
                  {localize('com_ui_plugins_information')}
                </h2>
                <dl className="plugin-hub-metadata">
                  <div>
                    <dt>{localize('com_ui_plugins_identifier')}</dt>
                    <dd>{slug}</dd>
                  </div>
                  <div>
                    <dt>{localize('com_ui_plugins_publisher')}</dt>
                    <dd>{author}</dd>
                  </div>
                  <div>
                    <dt>{localize('com_ui_plugins_market_source')}</dt>
                    <dd>{localize('com_ui_plugins_lorehelm_market')}</dd>
                  </div>
                  {item?.distributionSource ? (
                    <div>
                      <dt>{localize('com_ui_plugins_distribution')}</dt>
                      <dd>{item.distributionSource}</dd>
                    </div>
                  ) : null}
                  {item?.category ? (
                    <div>
                      <dt>{localize('com_ui_plugins_category')}</dt>
                      <dd>{category?.name || category?.nameEn || item.category}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>{localize('com_ui_plugins_selected_version')}</dt>
                    <dd>{version || '—'}</dd>
                  </div>
                  {item?.updatedAt ? (
                    <div>
                      <dt>{localize('com_ui_plugins_market_updated_at')}</dt>
                      <dd>{new Date(item.updatedAt).toLocaleString()}</dd>
                    </div>
                  ) : null}
                </dl>
              </section>
              <section
                className="plugin-hub-panel"
                aria-label={localize('com_ui_plugins_personal_status')}
              >
                <h2 className="text-base font-semibold">
                  {localize('com_ui_plugins_personal_status')}
                </h2>
                {current ? (
                  <>
                    <PluginStatus installation={current} />
                    <ul className="mt-3 space-y-2 text-xs leading-6 text-text-secondary">
                      {current.requirements.reasons.map((reason) => (
                        <li key={reason}>{localize(pluginReasonKey(reason))}</li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-text-secondary">
                    {localize(
                      hub.selection.isSuccess
                        ? 'com_ui_plugins_not_installed'
                        : 'com_ui_plugins_status_unknown',
                    )}
                  </p>
                )}
                {backend && backend.executionBackendReady !== 'READY' ? (
                  <p className="mt-3 text-xs leading-6 text-text-secondary">
                    {localize(pluginReasonKey(backend.reason))}
                  </p>
                ) : null}
              </section>
              <details className="plugin-hub-panel">
                <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
                  <Shield className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
                  {localize('com_ui_plugins_safety')}
                </summary>
                <p className="mt-3 text-xs leading-6 text-text-secondary">
                  {localize('com_ui_plugins_untrusted')}
                </p>
              </details>
            </aside>
          </div>
        </Tabs>
      </div>
    </article>
  );
}
