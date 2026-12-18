import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  ChevronLeft,
  ChevronRight,
  Eye,
  ArrowUpRight,
  Cloud,
  Check,
  Plus,
  LoaderCircle,
} from 'lucide-react';
import type { CloudCatalogEntry, CloudConnection } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useCloudMarket } from '~/data-provider/Cloud';
import { useLocalize } from '~/hooks';
import { CloudImage } from './Document';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';

// Category identifiers observed in ModelScope's public directory, not inferred market totals.
const categories = [
  'browser-automation',
  'search',
  'communication',
  'developer-tools',
  'entertainment-and-media',
  'finance',
  'knowledge-and-memory',
  'location-services',
  'art-and-culture',
  'research-and-data',
  'calendar-management',
  'databases',
  'aigc',
  'travel-and-transportation',
  'other',
];
function categoryKey(value: string): TranslationKeys | undefined {
  const id =
    value.toLowerCase() === 'knowledge&memory' ? 'knowledge-and-memory' : value.toLowerCase();
  return categories.includes(id)
    ? (`com_ui_cloud_cat_${id.replaceAll('-', '_')}` as TranslationKeys)
    : undefined;
}
function HostingIcon({ hosting, size }: { hosting: string; size: number }) {
  if (hosting === 'hosted') return <Cloud size={size} />;
  return null;
}
export default function Market({
  connections,
  onOpen,
  onHosted,
}: {
  connections: CloudConnection[];
  onOpen: (row: CloudCatalogEntry) => void;
  onHosted: () => void;
}) {
  const t = useLocalize();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(() => (params.get('cloud_q') ?? '').slice(0, 160));
  const [keyword, setKeyword] = useState(search);
  const [category, setCategory] = useState(() =>
    categories.includes(params.get('cloud_category') ?? '') ? params.get('cloud_category')! : '',
  );
  const [page, setPage] = useState(() => {
    const value = Number(params.get('cloud_page'));
    return Number.isInteger(value) && value >= 1 && value <= 5 ? value : 1;
  });
  const [jump, setJump] = useState('');
  const [jumpInvalid, setJumpInvalid] = useState(false);
  const market = useCloudMarket(keyword, page, true, category, 'hosted');
  const data = market.data;
  const listings = data?.listings.filter((row) => row.hosting !== 'local') ?? [];
  const pages = Math.max(1, data?.pageCount ?? 1);
  const personal = useMemo(() => {
    const result = new Map<string, CloudConnection>();
    for (const row of connections) {
      if (
        !result.has(row.listingId) ||
        (row.enabled && !row.disconnected && row.health === 'READY')
      )
        result.set(row.listingId, row);
    }
    return result;
  }, [connections]);
  useEffect(() => {
    if (keyword === search.trim()) return;
    const timer = setTimeout(() => {
      setKeyword(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [search, keyword]);
  useEffect(() => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({
      cloud_q: keyword,
      cloud_category: category,
      cloud_page: String(page),
    })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete('cloud_hosting');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [keyword, category, page, params, setParams]);
  const label = (value: string) => {
    const key = categoryKey(value);
    return key ? t(key) : value;
  };
  return (
    <div className="cloud-market-shell" data-testid="cloud-market" aria-busy={market.isFetching}>
      <div className="cloud-market-toolbar">
        <label className="cloud-market-search">
          <Search size={17} />
          <span className="sr-only">{t('com_ui_cloud_search')}</span>
          <input
            type="search"
            maxLength={160}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('com_ui_cloud_search_count', {
              total: data?.total == null ? '…' : data.total.toLocaleString(),
            })}
          />
        </label>
        <button type="button" className="cloud-hosted-button" onClick={onHosted}>
          <Plus size={15} />
          {t('com_ui_cloud_hosted_short')}
        </button>
      </div>
      <div className="cloud-market-layout">
        <aside className="cloud-market-categories" aria-label={t('com_ui_cloud_categories')}>
          <h3>{t('com_ui_cloud_categories')}</h3>
          <nav aria-label={t('com_ui_cloud_categories')}>
            {['', ...categories].map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={category === id}
                onClick={() => {
                  setCategory(id);
                  setPage(1);
                }}
              >
                <span>{id ? label(id) : t('com_ui_cloud_all_categories')}</span>
                {category === id ? <ChevronRight size={14} /> : null}
              </button>
            ))}
          </nav>
        </aside>
        <div className="cloud-market-content">
          <div className="cloud-market-filterbar">
            <p>
              {t('com_ui_cloud_directory_count', {
                total: data?.total == null ? '—' : data.total.toLocaleString(),
              })}
            </p>
          </div>
          {(market.isError || data?.cache === 'UNAVAILABLE') && (
            <p className="cloud-market-notice" role="alert">
              {t('com_ui_cloud_unavailable')}
            </p>
          )}
          {data?.cache === 'STALE' && (
            <p className="cloud-market-notice" role="status">
              {t('com_ui_cloud_stale', { date: data.fetchedAt ?? '' })}
            </p>
          )}
          {market.isLoading ? (
            <div className="cloud-market-loading" role="status">
              <LoaderCircle className="animate-spin" size={24} />
              {t('com_ui_loading')}
            </div>
          ) : null}
          <div className="cloud-market-grid">
            {listings.map((row) => {
              const own = personal.get(row.id);
              const ready = own?.enabled && !own.disconnected && own.health === 'READY';
              const connectable = row.availability === 'CONNECTABLE';
              let action: TranslationKeys = 'com_ui_cloud_catalog_unverified_short';
              if (
                row.availability === 'UNVERIFIED' &&
                (!row.admissionReason || row.admissionReason === 'DETAIL_REQUIRED')
              )
                action = 'com_ui_cloud_check_requirements';
              if (row.availability === 'LOCAL_ONLY') action = 'com_ui_cloud_catalog_local_short';
              if (row.availability === 'EXTERNAL_SETUP')
                action = 'com_ui_cloud_external_setup_short';
              if (row.availability === 'LEGACY_SSE') action = 'com_ui_cloud_legacy_unsupported';
              if (connectable) action = 'com_ui_cloud_install';
              if (own) action = 'com_ui_cloud_manage';
              if (ready) action = 'com_ui_cloud_installed_short';
              return (
                <button
                  className="cloud-market-card resource-card-surface"
                  type="button"
                  key={row.id}
                  onClick={() => onOpen(row)}
                >
                  <ResourceCardBackdrop preset="ice" />
                  <span className="cloud-card-top">
                    <span className="cloud-card-title">
                      <strong>{row.name}</strong>
                      <span className={`cloud-hosting-badge cloud-hosting-${row.hosting}`}>
                        <HostingIcon hosting={row.hosting} size={11} />
                        {t(
                          `com_ui_cloud_hosting_${row.hosting === 'unknown' ? 'unknown' : row.hosting}` as TranslationKeys,
                        )}
                      </span>
                    </span>
                    <CloudImage icon path={row.iconUrl} />
                  </span>
                  <span className="cloud-card-tags">
                    {row.categories.slice(0, 2).map((id) => (
                      <span key={id}>{label(id)}</span>
                    ))}
                    {row.tags.slice(0, 1).map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                    {connectable && row.auth === 'fields' && (
                      <span>{t('com_ui_cloud_key_required')}</span>
                    )}
                  </span>
                  <span className="cloud-card-description">
                    {row.description || t('com_ui_cloud_description_fallback')}
                  </span>
                  <span className="cloud-card-footer">
                    <span className="cloud-card-publisher">@{row.publisher}</span>
                    {row.views != null ? (
                      <span title={t('com_ui_cloud_views')} className="cloud-card-views">
                        <Eye size={12} />
                        {new Intl.NumberFormat(undefined, {
                          notation: 'compact',
                          maximumFractionDigits: 1,
                        }).format(row.views)}
                      </span>
                    ) : null}
                    <span
                      className={`cloud-card-action ${ready || connectable ? 'cloud-card-action-ready' : ''}`}
                    >
                      {ready ? <Check size={12} /> : <ArrowUpRight size={12} />} {t(action)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          {data?.cache === 'FRESH' && !listings.length && (
            <p className="cloud-market-empty">{t('com_ui_cloud_catalog_empty')}</p>
          )}
          <footer className="cloud-market-footer">
            <span className="cloud-page-position">
              {t('com_ui_cloud_page_position', { page, pages })}
            </span>
            <nav aria-label={t('com_ui_cloud_pagination')}>
              <button
                type="button"
                aria-label={t('com_ui_cloud_previous')}
                disabled={page === 1 || market.isFetching}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={15} />
              </button>
              {Array.from({ length: pages }, (_, i) => i + 1).map((number) => (
                <button
                  type="button"
                  key={number}
                  aria-current={page === number ? 'page' : undefined}
                  disabled={market.isFetching}
                  onClick={() => setPage(number)}
                >
                  {number}
                </button>
              ))}
              <button
                type="button"
                aria-label={t('com_ui_next')}
                disabled={!data?.hasMore || market.isFetching}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight size={15} />
              </button>
            </nav>
            <form
              className="cloud-page-jump"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const number = Number(jump);
                if (Number.isInteger(number) && number >= 1 && number <= pages) {
                  setPage(number);
                  setJump('');
                  setJumpInvalid(false);
                } else {
                  setJumpInvalid(true);
                }
              }}
            >
              <label>
                {t('com_ui_cloud_jump')}
                <input
                  aria-label={t('com_ui_cloud_page_number')}
                  type="text"
                  inputMode="numeric"
                  maxLength={3}
                  aria-invalid={jumpInvalid}
                  value={jump}
                  onChange={(event) => {
                    setJump(event.target.value.replace(/\D/g, ''));
                    setJumpInvalid(false);
                  }}
                />
              </label>
              <button type="submit" disabled={market.isFetching}>
                {t('com_ui_cloud_go')}
              </button>
            </form>
            {jumpInvalid && (
              <p role="alert" className="cloud-page-error">
                {t('com_ui_cloud_page_invalid', { pages })}
              </p>
            )}
          </footer>
        </div>
      </div>
    </div>
  );
}
