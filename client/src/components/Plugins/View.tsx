import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  WandSparkles,
  Search,
  Info,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Store,
  Library,
} from 'lucide-react';
import {
  Button,
  Input,
  Spinner,
  OGDialog,
  OGDialogTemplate,
  Select,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectItem,
} from '@lorehelm/client';
import { pluginMarketSortSchema } from '@lorehelm/data-provider';
import type { PluginInstallationView, PluginMarketSort } from '@lorehelm/data-provider';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import SegmentedControl from '~/components/BusinessSkills/BusinessSkillSegmentedControl';
import { usePluginHub } from '~/data-provider/Plugins/queries';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import PluginDetails from './Details';
import RequestNotice from './Request';
import PluginStatus from './Status';
import PluginIcon from './Icon';
import InstallationIcon from './InstallationIcon';
import Statistics from './Statistics';
import { pluginReasonKey } from './copy';
import { useLocalize } from '~/hooks';
import './hub.css';

const ALL_CATEGORIES = '__all_categories__';
const SORT_OPTIONS = [
  { value: 'updated_at', label: 'com_ui_plugins_sort_updated' },
  { value: 'downloads', label: 'com_ui_plugins_sort_downloads' },
  { value: 'stars', label: 'com_ui_plugins_sort_stars' },
  { value: 'score', label: 'com_ui_plugins_sort_score' },
] as const;

export default function PluginHub() {
  const localize = useLocalize();
  const scrollRef = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState('');
  const [sortBy, setSortBy] = useState<PluginMarketSort>('updated_at');
  const [page, setPage] = useState(1);
  const [myPage, setMyPage] = useState(1);
  const [versionChoice, setVersionChoice] = useState<{ slug: string; version: string }>();
  const [uninstallTarget, setUninstallTarget] = useState<PluginInstallationView>();
  const tab = params.get('tab') === 'installed' ? 'installed' : 'market';
  const slug = params.get('slug') ?? '';
  const hub = usePluginHub(
    { keyword, category, sortBy, page, pageSize: 20 },
    slug,
    versionChoice?.slug === slug ? versionChoice.version : '',
    myPage,
    slug ? 'detail' : tab,
  );
  const statuses = useMemo(
    () => new Map(hub.statuses.data?.map((row) => [row.externalId, row])),
    [hub.statuses.data],
  );
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = slug ? 0 : listScroll.current;
  }, [slug]);
  const select = (externalId: string, installation?: PluginInstallationView) => {
    listScroll.current = scrollRef.current?.scrollTop ?? 0;
    hub.mutation.reset();
    setVersionChoice(
      installation ? { slug: externalId, version: installation.version } : undefined,
    );
    setParams({ tab, slug: externalId });
  };
  const pager = (
    current: number,
    total: number,
    change: (page: number) => void,
    pending: boolean,
  ) => (
    <nav
      aria-label={localize('com_ui_plugins_pagination')}
      className="mt-6 flex items-center justify-center gap-4"
    >
      <Button
        variant="ghost"
        size="sm"
        disabled={current === 1 || pending}
        onClick={() => change(current - 1)}
      >
        <ChevronLeft className="mr-1 size-4" aria-hidden="true" />
        {localize('com_ui_plugins_previous')}
      </Button>
      <span className="text-sm tabular-nums text-text-secondary">
        {current} / {Math.max(1, Math.ceil(total / 20))}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={current * 20 >= total || pending}
        onClick={() => change(current + 1)}
      >
        {localize('com_ui_plugins_next')}
        <ChevronRight className="ml-1 size-4" aria-hidden="true" />
      </Button>
    </nav>
  );
  return (
    <WorkspaceBackground className="h-full min-h-0 text-text-primary">
      <div
        ref={scrollRef}
        className="plugin-hub-shell h-full min-h-0 overflow-auto px-4 py-6 md:px-8 md:py-8"
      >
        <div className="mx-auto w-full max-w-[1536px]">
          {slug ? (
            <PluginDetails
              key={slug}
              hub={hub}
              slug={slug}
              onBack={() => {
                hub.mutation.reset();
                setParams({ tab }, { replace: true });
              }}
              onVersionChange={(version) => setVersionChoice({ slug, version })}
              onUninstall={setUninstallTarget}
            />
          ) : (
            <>
              <header className="mb-6 flex flex-wrap items-center gap-3">
                <OpenSidebar className="min-[769px]:hidden" />
                <span className="bg-surface-primary/70 hidden rounded-xl p-2.5 text-text-secondary sm:block">
                  <WandSparkles className="size-6" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <h1 className="text-2xl font-semibold tracking-tight">
                    {localize('com_ui_plugin_hub')}
                  </h1>
                  <p className="mt-1 text-sm text-text-secondary">
                    {localize('com_ui_plugins_browse_intro')}
                  </p>
                </div>
                {hub.inventory.data?.backend &&
                hub.inventory.data.backend.executionBackendReady !== 'READY' ? (
                  <details className="basis-full text-xs text-text-secondary md:max-w-sm md:basis-auto">
                    <summary className="bg-surface-primary/50 flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-full border border-border-light px-3 py-1.5">
                      <Info className="size-3.5" aria-hidden="true" />
                      {localize('com_ui_plugins_execution_not_ready')}
                    </summary>
                    <p className="mt-2 max-w-xs leading-relaxed">
                      {localize(pluginReasonKey(hub.inventory.data.backend.reason))}
                    </p>
                  </details>
                ) : null}
              </header>
              <section className="lorehelm-content-surface rounded-2xl border border-border-light p-4 md:p-6">
                <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
                  <SegmentedControl
                    value={tab}
                    ariaLabel={localize('com_ui_plugin_hub')}
                    options={(['market', 'installed'] as const).map((value) => ({
                      value,
                      icon:
                        value === 'market' ? (
                          <Store className="size-4" aria-hidden="true" />
                        ) : (
                          <Library className="size-4" aria-hidden="true" />
                        ),
                      label: localize(
                        value === 'market' ? 'com_ui_plugins_market' : 'com_ui_plugins_my',
                      ),
                    }))}
                    onChange={(value) => {
                      hub.mutation.reset();
                      setParams({ tab: value });
                    }}
                  />
                  {tab === 'market' ? (
                    <form
                      className="grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:w-auto sm:flex-wrap"
                      onSubmit={(event) => {
                        event.preventDefault();
                        setKeyword(search);
                        setPage(1);
                      }}
                    >
                      <Select
                        value={category || ALL_CATEGORIES}
                        onValueChange={(value) => {
                          setCategory(value === ALL_CATEGORIES ? '' : value);
                          setPage(1);
                        }}
                      >
                        <SelectTrigger
                          className="skill-market-category h-10 min-w-0 gap-3 rounded-xl border-border-light bg-surface-primary px-3 text-sm sm:w-[180px]"
                          aria-label={localize('com_ui_plugins_category')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="skill-market-category-menu max-h-80 rounded-xl border-border-light bg-surface-primary p-1 text-text-primary shadow-lg">
                          <SelectItem value={ALL_CATEGORIES}>
                            {localize('com_ui_plugins_all_categories')}
                          </SelectItem>
                          {hub.categories.data?.map((c) => (
                            <SelectItem key={c.key} value={c.key}>
                              {c.name || c.nameEn}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select
                        value={sortBy}
                        onValueChange={(value) => {
                          setSortBy(pluginMarketSortSchema.parse(value));
                          setPage(1);
                        }}
                      >
                        <SelectTrigger
                          className="skill-market-category col-span-2 h-10 gap-2 rounded-xl border-border-light bg-surface-primary px-3 text-sm sm:w-[145px]"
                          aria-label={localize('com_ui_plugins_sort')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="skill-market-category-menu rounded-xl border-border-light bg-surface-primary p-1 text-text-primary shadow-lg">
                          {SORT_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {localize(option.label)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="relative min-w-0 flex-1 sm:w-[260px] sm:min-w-[180px]">
                        <Search
                          className="pointer-events-none absolute left-3 top-3 size-4 text-text-secondary"
                          aria-hidden="true"
                        />
                        <Input
                          className="h-10 rounded-xl pl-9"
                          aria-label={localize('com_ui_plugins_search')}
                          placeholder={localize('com_ui_plugins_search')}
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                      </div>
                      <Button
                        type="submit"
                        variant="ghost"
                        className="skill-market-primary skill-market-search h-10 rounded-xl px-5"
                      >
                        {localize('com_ui_search')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-10 shrink-0 gap-2 rounded-xl border border-border-light px-3"
                        aria-label={localize('com_ui_plugins_refresh_market')}
                        title={localize('com_ui_plugins_refresh_hint')}
                        disabled={hub.market.isFetching}
                        onClick={() => void hub.market.refetch()}
                      >
                        <RefreshCw
                          className={hub.market.isFetching ? 'size-4 animate-spin' : 'size-4'}
                          aria-hidden="true"
                        />
                        <span className="sr-only">{localize('com_ui_plugins_refresh_market')}</span>
                      </Button>
                    </form>
                  ) : null}
                </div>
                <RequestNotice
                  error={hub.inventory.error}
                  pending={hub.inventory.isFetching}
                  retry={() => void hub.inventory.refetch()}
                  label="com_ui_plugins_personal_status_error"
                />
                {tab === 'market' ? (
                  <>
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-text-secondary">
                      <span title={localize('com_ui_plugins_refresh_hint')}>
                        {localize('com_ui_plugins_live_market')}
                      </span>
                      {hub.market.data?.fetchedAt ? (
                        <span>
                          {localize('com_ui_plugins_market_fetched', {
                            time: new Date(hub.market.data.fetchedAt).toLocaleTimeString(),
                          })}
                        </span>
                      ) : null}
                    </div>
                    <RequestNotice
                      error={hub.market.error}
                      pending={hub.market.isFetching}
                      retry={() => void hub.market.refetch()}
                      label="com_ui_plugins_market_load_error"
                    />
                    <RequestNotice
                      error={hub.categories.error}
                      pending={hub.categories.isFetching}
                      retry={() => void hub.categories.refetch()}
                      label="com_ui_plugins_category_load_error"
                    />
                    <RequestNotice
                      error={hub.statuses.error}
                      pending={hub.statuses.isFetching}
                      retry={() => void hub.statuses.refetch()}
                      label="com_ui_plugins_personal_status_error"
                    />
                    {hub.market.isFetching ? (
                      <p
                        role="status"
                        className="mb-4 flex items-center gap-2 text-sm text-text-secondary"
                      >
                        <Spinner className="size-4" />
                        {localize('com_ui_plugins_loading_market')}
                      </p>
                    ) : null}
                    <ul
                      className="plugin-hub-grid"
                      aria-label={localize('com_ui_plugins_market')}
                      aria-busy={hub.market.isFetching}
                    >
                      {!hub.market.data && hub.market.isFetching
                        ? Array.from({ length: 12 }, (_, index) => (
                            <li
                              key={index}
                              aria-hidden="true"
                              className="plugin-hub-card animate-pulse"
                            >
                              <div className="h-11 w-11 rounded-xl bg-surface-tertiary" />
                              <div className="h-3 w-2/3 rounded bg-surface-tertiary" />
                              <div className="h-3 w-full rounded bg-surface-tertiary" />
                              <div className="mt-auto h-3 w-1/3 rounded bg-surface-tertiary" />
                            </li>
                          ))
                        : null}
                      {hub.market.data?.items.map((entry) => {
                        const installed = statuses.get(entry.externalId);
                        const unknownStatus = hub.statuses.isSuccess
                          ? 'com_ui_plugins_not_installed'
                          : 'com_ui_plugins_status_unknown';
                        return (
                          <li
                            key={`${entry.externalId}:${entry.publisher}:${entry.version}`}
                            className="min-w-0"
                          >
                            <button
                              type="button"
                              className="plugin-hub-card"
                              onClick={() => select(entry.externalId)}
                            >
                              <span className="flex min-w-0 items-start gap-3">
                                <PluginIcon url={entry.iconUrl} category={entry.category} />
                                <span className="min-w-0">
                                  <span
                                    className="plugin-hub-title text-base font-semibold"
                                    title={entry.name}
                                  >
                                    {entry.name}
                                  </span>
                                  <span className="mt-1 block truncate text-xs text-text-secondary">
                                    {entry.externalId} · {entry.version}
                                  </span>
                                </span>
                              </span>
                              <span className="plugin-hub-description text-sm text-text-secondary">
                                {entry.descriptionZh || entry.description}
                              </span>
                              <span className="mt-auto flex min-w-0 flex-col gap-2 text-xs">
                                <span
                                  className="truncate text-text-secondary"
                                  title={localize('com_ui_plugins_publisher_value', {
                                    publisher:
                                      entry.publisher ||
                                      localize('com_ui_plugins_publisher_unknown'),
                                  })}
                                >
                                  {localize('com_ui_plugins_publisher_value', {
                                    publisher:
                                      entry.publisher ||
                                      localize('com_ui_plugins_publisher_unknown'),
                                  })}
                                </span>
                                <span className="flex min-w-0 items-center justify-between gap-2">
                                  <Statistics item={entry} />
                                  <span
                                    className={
                                      installed
                                        ? 'flex shrink-0 items-center gap-1 text-green-700 dark:text-green-400'
                                        : 'shrink-0 text-text-secondary'
                                    }
                                  >
                                    {installed ? (
                                      <Check className="size-3.5" aria-hidden="true" />
                                    ) : null}
                                    {localize(
                                      installed ? 'com_ui_plugins_installed' : unknownStatus,
                                    )}
                                  </span>
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {hub.market.isSuccess && !hub.market.data.items.length ? (
                      <div className="py-20 text-center text-text-secondary">
                        <Search className="mx-auto mb-3 size-8 opacity-50" aria-hidden="true" />
                        <p>{localize('com_ui_plugins_empty_market')}</p>
                      </div>
                    ) : null}
                    {hub.market.data
                      ? pager(page, hub.market.data.total, setPage, hub.market.isFetching)
                      : null}
                  </>
                ) : (
                  <>
                    {hub.inventory.isFetching ? (
                      <p
                        role="status"
                        className="mb-4 flex items-center gap-2 text-sm text-text-secondary"
                      >
                        <Spinner className="size-4" />
                        {localize('com_ui_plugins_loading_my')}
                      </p>
                    ) : null}
                    <ul className="space-y-3" aria-label={localize('com_ui_plugins_my')}>
                      {hub.inventory.data?.installations.map((installation) => (
                        <li
                          key={installation.id}
                          className="bg-surface-primary/80 rounded-xl border border-border-light p-4"
                        >
                          <button
                            type="button"
                            className="flex w-full items-center gap-3 text-left"
                            onClick={() => select(installation.externalId, installation)}
                          >
                            <InstallationIcon externalId={installation.externalId} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-semibold">
                                {installation.name}
                              </span>
                              <span className="text-xs text-text-secondary">
                                {localize('com_ui_plugins_publisher_value', {
                                  publisher:
                                    installation.publisher ||
                                    localize('com_ui_plugins_publisher_unknown'),
                                })}{' '}
                                · {installation.version}
                              </span>
                            </span>
                            <ArrowRight
                              className="size-4 shrink-0 text-text-secondary"
                              aria-hidden="true"
                            />
                          </button>
                          <PluginStatus installation={installation} />
                        </li>
                      ))}
                    </ul>
                    {hub.inventory.isSuccess && !hub.inventory.data.installations.length ? (
                      <div className="py-20 text-center text-text-secondary">
                        <WandSparkles
                          className="mx-auto mb-3 size-8 opacity-50"
                          aria-hidden="true"
                        />
                        <p>{localize('com_ui_plugins_empty_my')}</p>
                      </div>
                    ) : null}
                    {hub.inventory.data
                      ? pager(myPage, hub.inventory.data.total, setMyPage, hub.inventory.isFetching)
                      : null}
                  </>
                )}
              </section>
            </>
          )}
        </div>
      </div>
      <OGDialog
        open={Boolean(uninstallTarget)}
        onOpenChange={(open) => {
          if (!open && !hub.mutation.isLoading) setUninstallTarget(undefined);
        }}
      >
        <OGDialogTemplate
          title={localize('com_ui_plugins_uninstall')}
          className="w-[min(92vw,480px)] max-w-md bg-surface-primary"
          showCancelButton={false}
          main={
            <p className="text-sm text-text-secondary">
              {uninstallTarget?.name} · {uninstallTarget?.version}
              <br />
              {localize('com_ui_plugins_uninstall_confirm')}
            </p>
          }
          buttons={
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={hub.mutation.isLoading}
                onClick={() => setUninstallTarget(undefined)}
              >
                {localize('com_ui_cancel')}
              </Button>
              <Button
                disabled={hub.mutation.isLoading}
                onClick={() => {
                  if (uninstallTarget)
                    hub.mutation.mutate(
                      {
                        type: 'uninstall',
                        id: uninstallTarget.id,
                        revision: uninstallTarget.revision,
                      },
                      { onSuccess: () => setUninstallTarget(undefined) },
                    );
                }}
              >
                {localize('com_ui_confirm')}
              </Button>
            </div>
          }
        />
      </OGDialog>
    </WorkspaceBackground>
  );
}
