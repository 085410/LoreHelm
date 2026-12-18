import { useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Cloud,
  Files,
  LoaderCircle,
  Network,
  RefreshCw,
  Search,
  Settings2,
} from 'lucide-react';
import { Button, Input } from '@lorehelm/client';
import { SystemRoles } from '@lorehelm/data-provider';
import type { RemoteKnowledgeSource } from '@lorehelm/data-provider';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';
import { useRemoteKnowledgeSourcesQuery } from '~/data-provider/RemoteKnowledge';
import { useAuthContext, useLocalize } from '~/hooks';
import { filterKnowledgeSources } from './catalog';
import Connection from './Connection';
import OntologyIcon from './Icon';
import Hero from './Hero';

function SourceCard({
  source,
  onOpen,
}: {
  source: RemoteKnowledgeSource;
  onOpen: (id: string) => void;
}) {
  const localize = useLocalize();
  return (
    <button
      type="button"
      className="ontology-source-card resource-card-surface relative isolate overflow-hidden"
      onClick={() => onOpen(source.id)}
      data-testid={`ontology-source-${source.id}`}
    >
      <ResourceCardBackdrop preset="ice" />
      <span className="ontology-source-card-top relative z-10">
        <span className="ontology-source-emblem">
          <OntologyIcon />
        </span>
        <span className="ontology-source-badge">
          <Cloud />
          {localize('com_ui_ontology_cloud_source')}
        </span>
      </span>
      <span className="ontology-source-card-name relative z-10">{source.name}</span>
      <span className="ontology-source-card-description relative z-10">
        {source.description || localize('com_ui_ontology_source_description')}
      </span>
      <span className="ontology-source-card-metrics relative z-10">
        {typeof source.documentCount === 'number' && (
          <span>
            <Files />
            {localize('com_ui_ontology_document_count', { count: source.documentCount })}
          </span>
        )}
        {typeof source.wikiPageCount === 'number' && (
          <span>
            <BookOpen />
            {localize('com_ui_ontology_page_count', { count: source.wikiPageCount })}
          </span>
        )}
        {source.status !== 'ready' && (
          <span className="ontology-source-unavailable">
            {localize('com_ui_ontology_card_unavailable')}
          </span>
        )}
      </span>
      <span className="ontology-source-card-footer relative z-10">
        <span className="ontology-source-capabilities">
          <BookOpen />
          {localize('com_ui_remote_knowledge_wiki')}
          <i />
          <Network />
          {localize('com_ui_remote_knowledge_graph')}
        </span>
        <span className="ontology-source-open">
          <span>{localize('com_ui_ontology_open_source')}</span>
          <ArrowUpRight />
        </span>
      </span>
    </button>
  );
}

export default function Catalog({
  onOpen,
  maintenance,
}: {
  onOpen: (id: string) => void;
  maintenance: boolean;
}) {
  const localize = useLocalize();
  const sources = useRemoteKnowledgeSourcesQuery(!maintenance);
  const { user } = useAuthContext();
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [search, setSearch] = useState('');
  const visible = filterKnowledgeSources(sources.data || [], search);
  const renderSources = () => {
    if (maintenance) {
      return (
        <div className="remote-knowledge-state ontology-catalog-empty" role="status">
          <span className="remote-knowledge-state-icon">
            <OntologyIcon aria-hidden="true" />
          </span>
          <h3>{localize('com_ui_ontology_maintenance')}</h3>
        </div>
      );
    }
    if (sources.isLoading)
      return (
        <div className="remote-knowledge-state" role="status">
          <LoaderCircle className="animate-spin" />
          <p>{localize('com_ui_remote_knowledge_loading')}</p>
        </div>
      );
    if (sources.isError)
      return (
        <div className="remote-knowledge-state" role="alert">
          <Cloud />
          <h3>{localize('com_ui_remote_knowledge_unavailable')}</h3>
          <p>{localize('com_ui_remote_knowledge_unavailable_description')}</p>
          <Button
            variant="outline"
            className="remote-knowledge-action"
            onClick={() => {
              void sources.refetch();
            }}
          >
            <RefreshCw />
            {localize('com_ui_retry')}
          </Button>
        </div>
      );
    if (!visible.length)
      return (
        <div className="remote-knowledge-state ontology-catalog-empty">
          <span className="remote-knowledge-state-icon">
            <OntologyIcon />
          </span>
          <h3>
            {localize(search ? 'com_ui_ontology_search_empty' : 'com_ui_ontology_sources_empty')}
          </h3>
          <p>
            {localize(
              search
                ? 'com_ui_ontology_search_empty_description'
                : 'com_ui_ontology_sources_empty_description',
            )}
          </p>
        </div>
      );
    return (
      <div className="ontology-source-grid">
        {visible.map((source) => (
          <SourceCard key={source.id} source={source} onOpen={onOpen} />
        ))}
      </div>
    );
  };
  return (
    <WorkspaceBackground
      className="rate-remote-knowledge ontology-catalog"
      aria-label={localize('com_ui_remote_knowledge')}
    >
      <div className="ontology-catalog-body">
        <Hero />
        <section
          className="ontology-source-section"
          aria-label={localize('com_ui_ontology_catalog_title')}
        >
          <div className="ontology-catalog-toolbar">
            <div className="ontology-catalog-heading">
              <h2>{localize('com_ui_ontology_catalog_title')}</h2>
              {!maintenance && sources.data && <span>{sources.data.length}</span>}
              {!maintenance && <p>{localize('com_ui_ontology_catalog_description')}</p>}
            </div>
            <div className="ontology-catalog-actions">
              {!maintenance && (
                <>
                  <div className="ontology-catalog-search">
                    <Search />
                    <Input
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder={localize('com_ui_ontology_search')}
                      aria-label={localize('com_ui_ontology_search')}
                    />
                  </div>
                  <Button
                    variant="outline"
                    className="remote-knowledge-action ontology-catalog-refresh"
                    onClick={() => {
                      void sources.refetch();
                    }}
                    disabled={sources.isFetching}
                    aria-label={localize('com_ui_remote_knowledge_refresh')}
                    title={localize('com_ui_remote_knowledge_refresh')}
                  >
                    <RefreshCw className={sources.isFetching ? 'animate-spin' : ''} />
                  </Button>
                </>
              )}
              {user?.role === SystemRoles.ADMIN && (
                <Button
                  type="button"
                  variant="outline"
                  className="remote-knowledge-action"
                  disabled={maintenance}
                  onClick={() => setConnectionOpen(true)}
                >
                  <Settings2 aria-hidden="true" />
                  {localize('com_ui_ontology_manage_sources')}
                </Button>
              )}
            </div>
          </div>
          {renderSources()}
        </section>
      </div>
      {!maintenance && connectionOpen && <Connection onClose={() => setConnectionOpen(false)} />}
    </WorkspaceBackground>
  );
}
