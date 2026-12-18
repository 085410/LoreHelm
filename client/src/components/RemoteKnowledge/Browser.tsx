import { useEffect, useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Lightbulb,
  Link2,
  ListTree,
  LoaderCircle,
  Network,
  Search,
} from 'lucide-react';
import {
  Button,
  CloseButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Input,
} from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import type {
  RemoteKnowledgeSource,
  RemoteWikiIndex,
  RemoteWikiPage,
} from '@lorehelm/data-provider';
import type { WikiCitation } from '~/utils/ontology';
import { parseWikiCitation } from '~/utils/ontology';
import { useLocalize } from '~/hooks';
import KnowledgePdfReader from '~/components/Knowledge/KnowledgeBases/pdf/Reader';
import Graph from './Graph';
import { sourceReference, wikiLinkSlug, wikiMarkdown } from './markdown';
import {
  useRemoteKnowledgeScope,
  useRemoteKnowledgeSourceId,
  useRemoteWikiFolders,
  useRemoteWikiGraph,
  useRemoteWikiIndex,
  useRemoteWikiPage,
  useRemoteWikiPages,
  useRemoteWikiSearch,
  useRemoteWikiStats,
} from '~/data-provider/RemoteKnowledge';
import './browser.css';

interface BrowserProps {
  onCitation?: (citation: WikiCitation) => void;
  source: RemoteKnowledgeSource;
  view: 'wiki' | 'graph';
  slug?: string;
  onNavigate: (slug?: string) => void;
  onViewChange: (view: 'wiki' | 'graph') => void;
}

interface NavigationProps {
  selected?: string;
  onNavigate: (slug?: string) => void;
}

function useObjectUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) {
      setUrl(undefined);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

function Loading({ error = false }: { error?: boolean }) {
  const localize = useLocalize();
  return (
    <div className="remote-wiki-state" role={error ? 'alert' : 'status'}>
      {error ? (
        <BookOpen aria-hidden="true" />
      ) : (
        <LoaderCircle className="animate-spin" aria-hidden="true" />
      )}
      <span>
        {localize(error ? 'com_ui_remote_wiki_read_error' : 'com_ui_remote_wiki_reading')}
      </span>
    </div>
  );
}

function PageItem({
  page,
  selected,
  onNavigate,
}: NavigationProps & { page: Pick<RemoteWikiPage, 'slug' | 'title' | 'page_type'> }) {
  const Icon = page.page_type === 'summary' ? FileText : Lightbulb;
  return (
    <button
      type="button"
      className="remote-wiki-page-item"
      aria-current={selected === page.slug ? 'page' : undefined}
      title={page.title}
      onClick={() => onNavigate(page.slug)}
    >
      <Icon aria-hidden="true" />
      <span>{page.title.replace(/\s*-\s*Summary$/, '')}</span>
    </button>
  );
}

function DirectoryBranch({
  parentId = '',
  pageTypes,
  selected,
  onNavigate,
  level = 0,
}: NavigationProps & { parentId?: string; pageTypes: string; level?: number }) {
  const localize = useLocalize();
  const folders = useRemoteWikiFolders(parentId, pageTypes);
  const pages = useRemoteWikiPages(parentId, pageTypes);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  if (folders.isLoading && pages.isLoading)
    return (
      <div className="remote-wiki-tree-loading">
        <LoaderCircle className="animate-spin" aria-hidden="true" />
      </div>
    );
  const items = pages.data?.pages.flatMap((page) => page.pages) || [];
  return (
    <div
      className="remote-wiki-tree-branch"
      style={{ '--wiki-depth': level } as React.CSSProperties}
    >
      {folders.data?.folders.map((folder) => (
        <div key={folder.id} className="remote-wiki-folder-group">
          <button
            type="button"
            className="remote-wiki-folder"
            aria-expanded={expanded.has(folder.id)}
            onClick={() => toggle(folder.id)}
          >
            {expanded.has(folder.id) ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronRight aria-hidden="true" />
            )}
            <Folder aria-hidden="true" />
            <span>{folder.name}</span>
            <small>{folder.page_count}</small>
          </button>
          {expanded.has(folder.id) && level < 10 && (
            <DirectoryBranch
              parentId={folder.id}
              pageTypes={pageTypes}
              selected={selected}
              onNavigate={onNavigate}
              level={level + 1}
            />
          )}
        </div>
      ))}
      {items.map((page) => (
        <PageItem key={page.id} page={page} selected={selected} onNavigate={onNavigate} />
      ))}
      {pages.hasNextPage && (
        <button
          type="button"
          className="remote-wiki-load-more"
          disabled={pages.isFetchingNextPage}
          onClick={() => {
            void pages.fetchNextPage();
          }}
        >
          {localize('com_ui_remote_wiki_load_more')}
        </button>
      )}
      {(folders.isError || pages.isError) && (
        <p className="remote-wiki-muted" role="alert">
          {localize('com_ui_remote_wiki_read_error')}
        </p>
      )}
      {!items.length &&
        !folders.data?.folders.length &&
        !pages.isLoading &&
        !folders.isLoading &&
        !pages.isError &&
        !folders.isError && (
          <p className="remote-wiki-muted">{localize('com_ui_remote_wiki_empty')}</p>
        )}
    </div>
  );
}

function Directory({ selected, onNavigate }: NavigationProps) {
  const localize = useLocalize();
  const [tab, setTab] = useState<'knowledge' | 'summary'>('knowledge');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const stats = useRemoteWikiStats();
  const results = useRemoteWikiSearch(query);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const knowledgeCount = Object.entries(stats.data?.pages_by_type || {}).reduce(
    (count, [type, total]) => (['summary', 'index'].includes(type) ? count : count + total),
    0,
  );
  const renderResults = () => {
    if (results.isFetching) return <Loading />;
    if (results.isError) return <Loading error />;
    if (!results.data?.pages.length)
      return <p className="remote-wiki-muted">{localize('com_ui_remote_wiki_empty')}</p>;
    return results.data.pages.map((page) => (
      <PageItem key={page.id} page={page} selected={selected} onNavigate={onNavigate} />
    ));
  };
  return (
    <aside className="remote-wiki-directory" aria-label={localize('com_ui_remote_wiki_directory')}>
      <div className="remote-wiki-directory-heading">
        <ListTree aria-hidden="true" />
        <strong>{localize('com_ui_remote_wiki_directory')}</strong>
        <span>
          {stats.data ? stats.data.total_pages - (stats.data.pages_by_type.index || 0) : ''}
        </span>
      </div>
      <div className="remote-wiki-search">
        <Search aria-hidden="true" />
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={localize('com_ui_remote_wiki_search')}
          aria-label={localize('com_ui_remote_wiki_search')}
        />
      </div>
      <div className="remote-wiki-directory-scroll">
        {query ? (
          <>
            <div className="remote-wiki-search-label">
              {localize('com_ui_remote_wiki_search_results')}
            </div>
            {renderResults()}
          </>
        ) : (
          <>
            <button
              type="button"
              className="remote-wiki-overview-link"
              aria-current={!selected || selected === 'index' ? 'page' : undefined}
              onClick={() => onNavigate(undefined)}
            >
              <BookOpen aria-hidden="true" />
              {localize('com_ui_remote_wiki_overview')}
            </button>
            <div
              className="remote-wiki-directory-tabs"
              role="group"
              aria-label={localize('com_ui_remote_wiki_directory')}
            >
              <button
                type="button"
                aria-pressed={tab === 'knowledge'}
                onClick={() => setTab('knowledge')}
              >
                {localize('com_ui_remote_wiki_knowledge')}
                <span>{knowledgeCount || ''}</span>
              </button>
              <button
                type="button"
                aria-pressed={tab === 'summary'}
                onClick={() => setTab('summary')}
              >
                {localize('com_ui_remote_wiki_summaries')}
                <span>{stats.data?.pages_by_type.summary || ''}</span>
              </button>
            </div>
            <DirectoryBranch
              key={tab}
              pageTypes={tab === 'summary' ? 'summary' : 'entity,concept,synthesis,comparison'}
              selected={selected}
              onNavigate={onNavigate}
            />
          </>
        )}
      </div>
    </aside>
  );
}

function WikiImage({ src, alt, slug }: { src?: string; alt?: string; slug?: string }) {
  const localize = useLocalize();
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  const [open, setOpen] = useState(false);
  const resource = /^(resource|local|s3|cos|minio|tos):\/\//.test(src || '');
  const image = useQuery(
    [...scope, 'asset', slug, src],
    () => dataService.getRemoteKnowledgeAsset(src!, slug, sourceId),
    { enabled: Boolean(src && resource), retry: false, staleTime: 60_000 },
  );
  const url = useObjectUrl(image.data);
  if (!resource || image.isError)
    return (
      <span className="remote-wiki-image-error">
        {alt || localize('com_ui_remote_wiki_image_error')}
      </span>
    );
  if (!url)
    return (
      <span className="remote-wiki-image-loading">
        <LoaderCircle className="animate-spin" aria-hidden="true" />
      </span>
    );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="remote-wiki-image"
          aria-label={alt || localize('com_ui_remote_wiki_source_preview')}
        >
          <img src={url} alt={alt || ''} loading="lazy" />
        </button>
      </DialogTrigger>
      <DialogContent
        className="remote-wiki-image-dialog"
        showCloseButton={false}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }}
      >
        <DialogTitle className="sr-only">
          {alt || localize('com_ui_remote_wiki_source_preview')}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {localize('com_ui_remote_wiki_source_preview')}
        </DialogDescription>
        <CloseButton
          aria-label={localize('com_ui_close')}
          onClick={() => setOpen(false)}
          className="remote-wiki-dialog-close"
        />
        <img src={url} alt={alt || ''} />
      </DialogContent>
    </Dialog>
  );
}

function Markdown({
  content,
  slug,
  onNavigate,
  onCitation,
}: {
  onCitation?: (citation: WikiCitation) => void;
  content: string;
  slug?: string;
  onNavigate: (slug?: string) => void;
}) {
  const text = useMemo(() => wikiMarkdown(content), [content]);
  return (
    <div className="remote-wiki-markdown">
      <ReactMarkdown
        remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
        skipHtml
        urlTransform={(url, key) =>
          key === 'src' && /^(resource|local|s3|cos|minio|tos):\/\//.test(url)
            ? url
            : defaultUrlTransform(url)
        }
        components={{
          a: ({ href, children }) => {
            const target = wikiLinkSlug(href);
            const citation = href && onCitation ? parseWikiCitation(href) : undefined;
            if (!target && !citation)
              return (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              );
            return (
              <button
                type="button"
                className="remote-wiki-content-link"
                onClick={() => (citation ? onCitation?.(citation) : onNavigate(target))}
              >
                {children}
              </button>
            );
          },
          img: ({ src, alt }) => <WikiImage src={src} alt={alt} slug={slug} />,
          table: ({ children }) => (
            <div className="remote-wiki-table-scroll">
              <table>{children}</table>
            </div>
          ),
          p: ({ children }) => <div className="remote-wiki-paragraph">{children}</div>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function SourceLink({ reference, onOpen }: { reference: string; onOpen: (id: string) => void }) {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  const { id, title } = sourceReference(reference);
  const document = useQuery(
    [...scope, 'document', id],
    () => dataService.getRemoteKnowledgeDocument(id, sourceId),
    { enabled: Boolean(id && !title), staleTime: 60_000, retry: false },
  );
  return (
    <button type="button" className="remote-wiki-source-link" onClick={() => onOpen(id)}>
      <FileText aria-hidden="true" />
      <span>{title || document.data?.title || document.data?.file_name || id}</span>
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

function SourcePreview({
  id,
  source,
  onClose,
}: {
  id?: string;
  source: RemoteKnowledgeSource;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const scope = useRemoteKnowledgeScope();
  const document = useQuery(
    [...scope, 'document', id],
    () => dataService.getRemoteKnowledgeDocument(id!, source.id),
    { enabled: Boolean(id), staleTime: 60_000, retry: false },
  );
  const file = useQuery(
    [...scope, 'document-file', id],
    () => dataService.getRemoteKnowledgeDocumentFile(id!, source.id),
    { enabled: Boolean(id && document.data), staleTime: 60_000, retry: false, cacheTime: 0 },
  );
  const url = useObjectUrl(file.data);
  const renderFile = () => {
    if (file.isError || document.isError) {
      return (
        <div className="remote-wiki-state" role="alert">
          <FileText aria-hidden="true" />
          <p>{localize('com_ui_remote_wiki_preview_error')}</p>
        </div>
      );
    }
    if (!url || !file.data) return <Loading />;
    if (file.data?.type.startsWith('image/'))
      return <img src={url} alt={document.data?.title || ''} />;
    return <KnowledgePdfReader key={id} file={file.data} />;
  };
  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="remote-wiki-document-dialog" showCloseButton={false}>
        <div className="remote-wiki-document-header">
          <span className="remote-wiki-document-icon">
            <FileText aria-hidden="true" />
          </span>
          <div>
            <DialogTitle>
              {document.data?.title || localize('com_ui_remote_wiki_source_preview')}
            </DialogTitle>
            <DialogDescription>{localize('com_ui_remote_wiki_source_preview')}</DialogDescription>
          </div>
          <CloseButton aria-label={localize('com_ui_close')} onClick={onClose} />
        </div>
        <div className="remote-wiki-document-body">{renderFile()}</div>
      </DialogContent>
    </Dialog>
  );
}

function PageContent({
  page,
  onCitation,
  onNavigate,
  onSource,
  titles,
}: {
  page: RemoteWikiPage;
  onCitation?: (citation: WikiCitation) => void;
  onNavigate: (slug?: string) => void;
  onSource: (id: string) => void;
  titles: ReadonlyMap<string, string>;
}) {
  const localize = useLocalize();
  return (
    <>
      <div className="remote-wiki-page-meta">
        <span>
          {localize(
            `com_ui_remote_graph_${page.page_type === 'index' ? 'summary' : page.page_type}`,
          )}
        </span>
        <span>{localize('com_ui_remote_wiki_version', { version: page.version })}</span>
        {page.updated_at && (
          <span>
            {localize('com_ui_remote_wiki_updated', {
              date: new Date(page.updated_at).toLocaleDateString(),
            })}
          </span>
        )}
      </div>
      <h1 className="remote-wiki-page-title">{page.title.replace(/\s*-\s*Summary$/, '')}</h1>
      {page.aliases?.length > 0 && (
        <div className="remote-wiki-aliases">
          {page.aliases.map((alias) => (
            <span key={alias}>{alias}</span>
          ))}
        </div>
      )}
      <Markdown
        content={page.content.replace(/^#\s+[^\n]*\n+/, '')}
        slug={page.slug}
        onCitation={onCitation}
        onNavigate={onNavigate}
      />
      {page.out_links.length > 0 && (
        <section className="remote-wiki-relations">
          <h3>
            <Link2 aria-hidden="true" />
            {localize('com_ui_remote_wiki_outlinks')}
          </h3>
          <div>
            {page.out_links.map((slug) => (
              <button key={slug} type="button" onClick={() => onNavigate(slug)}>
                {titles.get(slug) || slug.split('/').pop()?.replace(/-/g, ' ')}
              </button>
            ))}
          </div>
        </section>
      )}
      {page.in_links.length > 0 && (
        <section className="remote-wiki-relations">
          <h3>{localize('com_ui_remote_wiki_inlinks')}</h3>
          <div>
            {page.in_links.map((slug) => (
              <button key={slug} type="button" onClick={() => onNavigate(slug)}>
                {page.in_link_titles?.[slug] ||
                  titles.get(slug) ||
                  slug.split('/').pop()?.replace(/-/g, ' ')}
              </button>
            ))}
          </div>
        </section>
      )}
      {page.source_refs.length > 0 && (
        <section className="remote-wiki-sources">
          <h3>{localize('com_ui_remote_wiki_sources')}</h3>
          {page.source_refs.map((reference) => (
            <SourceLink key={reference} reference={reference} onOpen={onSource} />
          ))}
        </section>
      )}
    </>
  );
}

function Overview({
  source,
  onNavigate,
  onViewChange,
  onCitation,
}: Pick<BrowserProps, 'source' | 'onNavigate' | 'onViewChange' | 'onCitation'>) {
  const localize = useLocalize();
  const stats = useRemoteWikiStats();
  const index = useRemoteWikiIndex();
  const renderIndex = () => {
    if (index.isLoading) return <Loading />;
    if (index.isError) return <Loading error />;
    return (
      <>
        {index.data?.intro && (
          <div className="remote-wiki-index-intro">
            <Markdown
              content={index.data.intro.replace(/^#\s+[^\n]*\n+/, '')}
              onNavigate={onNavigate}
              onCitation={onCitation}
            />
          </div>
        )}
        <div className="remote-wiki-section-title">
          <h2>{localize('com_ui_remote_wiki_summaries')}</h2>
          <span>{stats.data?.pages_by_type.summary}</span>
        </div>
        <div className="remote-wiki-summary-grid">
          {index.data?.groups
            .filter((group) => group.type === 'summary')
            .flatMap((group) => group.items)
            .map((entry) => (
              <button
                key={entry.slug}
                type="button"
                className="remote-wiki-summary-card"
                onClick={() => onNavigate(entry.slug)}
              >
                <FileText aria-hidden="true" />
                <h3>{entry.title.replace(/\s*-\s*Summary$/, '')}</h3>
                <p>{entry.summary}</p>
                <span>
                  {localize('com_ui_remote_wiki_open_page')}
                  <ChevronRight aria-hidden="true" />
                </span>
              </button>
            ))}
        </div>
      </>
    );
  };
  return (
    <div className="remote-wiki-overview">
      <div className="remote-wiki-overview-heading">
        <span className="remote-wiki-overview-icon">
          <BookOpen aria-hidden="true" />
        </span>
        <div className="remote-wiki-eyebrow">{localize('com_ui_remote_wiki_overview')}</div>
        <h1>{source.name}</h1>
        <p>{localize('com_ui_remote_wiki_intro')}</p>
      </div>
      <div className="remote-wiki-overview-stats">
        <div>
          <strong>
            {stats.data ? stats.data.total_pages - (stats.data.pages_by_type.index || 0) : '—'}
          </strong>
          <span>{localize('com_ui_remote_wiki_directory')}</span>
        </div>
        <div>
          <strong>{stats.data?.total_links ?? '—'}</strong>
          <span>{localize('com_ui_remote_wiki_outlinks')}</span>
        </div>
        <button type="button" onClick={() => onViewChange('graph')}>
          <Network aria-hidden="true" />
          <span>{localize('com_ui_remote_wiki_view_graph')}</span>
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      {renderIndex()}
    </div>
  );
}

export default function Browser({
  source,
  view,
  slug,
  onNavigate,
  onViewChange,
  onCitation,
}: BrowserProps) {
  const localize = useLocalize();
  const scope = useRemoteKnowledgeScope();
  const client = useQueryClient();
  const graph = useRemoteWikiGraph(view === 'graph');
  const page = useRemoteWikiPage(slug && slug !== 'index' ? slug : undefined, Boolean(onCitation));
  const cachedIndex = client.getQueryData<RemoteWikiIndex>([...scope, 'index']);
  const titles = useMemo(() => {
    const result = new Map<string, string>();
    for (const group of cachedIndex?.groups || []) {
      for (const entry of group.items) result.set(entry.slug, entry.title);
    }
    for (const node of graph.data?.nodes || []) result.set(node.slug, node.title);
    for (const [pageSlug, title] of Object.entries(page.data?.in_link_titles || {}))
      result.set(pageSlug, title);
    for (const match of (page.data?.content || '').matchAll(/\[\[([^\]\n|]+)\|([^\]\n]+)\]\]/g)) {
      const pageSlug = match[1].trim();
      if (!result.has(pageSlug)) result.set(pageSlug, match[2].trim());
    }
    return result;
  }, [cachedIndex, graph.data, page.data]);
  const [documentId, setDocumentId] = useState<string>();
  const [directoryOpen, setDirectoryOpen] = useState(false);
  useEffect(() => setDirectoryOpen(false), [slug]);
  const selectPage = (next?: string) => {
    onNavigate(next);
    setDirectoryOpen(false);
  };
  const renderPage = (article = false) => {
    if (onCitation && page.isPaused) return <Loading error />;
    if (page.isLoading || (onCitation && page.isFetching)) return <Loading />;
    if (page.isError || !page.data) return <Loading error />;
    const content = (
      <PageContent
        page={page.data}
        onCitation={onCitation}
        onNavigate={selectPage}
        onSource={setDocumentId}
        titles={titles}
      />
    );
    return article ? <article className="remote-wiki-article">{content}</article> : content;
  };
  const renderWikiContent = () => {
    if (!slug || slug === 'index')
      return (
        <Overview
          source={source}
          onNavigate={selectPage}
          onViewChange={onViewChange}
          onCitation={onCitation}
        />
      );
    return renderPage(true);
  };
  const renderWiki = () => (
    <>
      <div className={`remote-wiki-directory-host ${directoryOpen ? 'is-open' : ''}`}>
        <Directory selected={slug} onNavigate={selectPage} />
      </div>
      <main className="remote-wiki-reader" key={slug || 'overview'}>
        <div className="remote-wiki-reader-toolbar">
          <Button
            variant="ghost"
            size="sm"
            className="remote-wiki-mobile-directory"
            onClick={() => setDirectoryOpen(!directoryOpen)}
            aria-expanded={directoryOpen}
          >
            <ListTree aria-hidden="true" />
            {localize('com_ui_remote_wiki_directory_toggle')}
          </Button>
          {slug && slug !== 'index' && (
            <button
              type="button"
              className="remote-wiki-breadcrumb"
              onClick={() => onNavigate(undefined)}
            >
              <BookOpen aria-hidden="true" />
              {localize('com_ui_remote_wiki_overview')}
            </button>
          )}
          {page.data && (
            <Button
              variant="ghost"
              size="sm"
              className="remote-wiki-show-graph"
              onClick={() => onViewChange('graph')}
            >
              <Network aria-hidden="true" />
              {localize('com_ui_remote_wiki_view_graph')}
            </Button>
          )}
        </div>
        {renderWikiContent()}
      </main>
    </>
  );
  const renderGraphCanvas = () => {
    if (graph.isLoading) return <Loading />;
    if (graph.isError || !graph.data) return <Loading error />;
    return (
      <Graph
        nodes={graph.data.nodes}
        edges={graph.data.edges}
        selectedSlug={slug}
        onSelect={selectPage}
      />
    );
  };
  const renderGraph = () => (
    <>
      {renderGraphCanvas()}
      {slug && slug !== 'index' && (
        <aside
          className="remote-wiki-graph-drawer"
          aria-label={localize('com_ui_remote_wiki_open_page')}
        >
          <div className="remote-wiki-graph-drawer-header">
            <BookOpen aria-hidden="true" />
            <span>{localize('com_ui_remote_wiki_open_page')}</span>
            <Button variant="ghost" size="sm" onClick={() => onViewChange('wiki')}>
              {localize('com_ui_remote_knowledge_wiki')}
            </Button>
            <CloseButton
              aria-label={localize('com_ui_close')}
              onClick={() => onNavigate(undefined)}
            />
          </div>
          <div className="remote-wiki-graph-drawer-body">{renderPage()}</div>
        </aside>
      )}
    </>
  );
  return (
    <div className={`remote-wiki-browser remote-wiki-browser-${view}`}>
      {view === 'wiki' ? renderWiki() : renderGraph()}
      <SourcePreview id={documentId} source={source} onClose={() => setDocumentId(undefined)} />
    </div>
  );
}
