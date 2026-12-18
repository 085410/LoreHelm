import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, BookOpen, Cloud, LoaderCircle, Network, RefreshCw } from 'lucide-react';
import { Button } from '@lorehelm/client';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { useLocalize } from '~/hooks';
import {
  useOntologyMaintenance,
  useRemoteKnowledgeSourceQuery,
  useRefreshRemoteKnowledge,
} from '~/data-provider/RemoteKnowledge';
import Browser from './Browser';
import Catalog from './Catalog';
import OntologyIcon from './Icon';
import { knowledgeSourceParams } from './catalog';
import './style.css';

export default function RemoteKnowledgeView() {
  const localize = useLocalize();
  const [searchParams, setSearchParams] = useSearchParams();
  const maintenance = useOntologyMaintenance();
  const sourceQuery = useRemoteKnowledgeSourceQuery(undefined, !maintenance);
  const refresh = useRefreshRemoteKnowledge();
  const source = sourceQuery.data;
  const sourceId = searchParams.get('source');
  const view = searchParams.get('view') === 'graph' ? 'graph' : 'wiki';
  const slug = searchParams.get('page') ?? undefined;
  const configured = source?.status === 'ready';

  const changeView = (nextView: 'wiki' | 'graph') => {
    const next = new URLSearchParams(searchParams);
    if (nextView === 'wiki') next.delete('view');
    else next.set('view', nextView);
    setSearchParams(next);
  };

  const navigatePage = (nextSlug?: string) => {
    const next = new URLSearchParams(searchParams);
    if (nextSlug) next.set('page', nextSlug);
    else next.delete('page');
    setSearchParams(next);
  };

  const renderContent = () => {
    if (sourceQuery.isLoading) {
      return (
        <div className="remote-knowledge-state" role="status">
          <LoaderCircle className="animate-spin" aria-hidden="true" />
          <p>{localize('com_ui_remote_knowledge_loading')}</p>
        </div>
      );
    }
    if (sourceQuery.isError || !source || source.status === 'unavailable') {
      return (
        <div className="remote-knowledge-state" role="alert">
          <span className="remote-knowledge-state-icon">
            <Cloud aria-hidden="true" />
          </span>
          <h3>{localize('com_ui_remote_knowledge_unavailable')}</h3>
          <p>{localize('com_ui_remote_knowledge_unavailable_description')}</p>
          <Button
            type="button"
            variant="outline"
            className="remote-knowledge-action"
            onClick={() => {
              void sourceQuery.refetch();
            }}
          >
            <RefreshCw aria-hidden="true" />
            {localize('com_ui_retry')}
          </Button>
        </div>
      );
    }
    if (!configured) {
      return (
        <div className="remote-knowledge-state" role="status">
          <span className="remote-knowledge-state-icon">
            <BookOpen aria-hidden="true" />
          </span>
          <h3>{localize('com_ui_remote_knowledge_not_configured')}</h3>
          <p>{localize('com_ui_remote_knowledge_not_configured_description')}</p>
        </div>
      );
    }
    return (
      <Browser
        key={source.id}
        source={source}
        view={view}
        slug={slug}
        onNavigate={navigatePage}
        onViewChange={changeView}
      />
    );
  };

  if (maintenance || !sourceId) {
    return (
      <Catalog
        maintenance={maintenance}
        onOpen={(id) => setSearchParams(knowledgeSourceParams(id))}
      />
    );
  }

  return (
    <WorkspaceBackground
      className="rate-remote-knowledge"
      aria-label={localize('com_ui_remote_knowledge')}
    >
      <div className="remote-knowledge-workspace">
        <section
          className="remote-knowledge-source"
          aria-label={localize('com_ui_remote_knowledge_source')}
        >
          <div className="remote-knowledge-source-main">
            <Button
              type="button"
              variant="ghost"
              className="remote-knowledge-back"
              aria-label={localize('com_ui_ontology_back')}
              title={localize('com_ui_ontology_back')}
              onClick={() => setSearchParams(new URLSearchParams())}
            >
              <ArrowLeft />
            </Button>
            <span className="remote-knowledge-source-icon" aria-hidden="true">
              <OntologyIcon />
            </span>
            <div className="remote-knowledge-source-heading">
              <div className="remote-knowledge-source-title">
                <h2>{source?.name ?? localize('com_ui_remote_knowledge_default_name')}</h2>
                <span className="remote-knowledge-cloud">
                  <Cloud aria-hidden="true" />
                  {localize('com_ui_remote_knowledge_cloud')}
                </span>
              </div>
              <p>{localize('com_ui_remote_knowledge_source_description')}</p>
            </div>
          </div>
          <div className="remote-knowledge-source-actions">
            <Button
              type="button"
              variant="outline"
              className="remote-knowledge-action"
              onClick={() => {
                void refresh();
              }}
              disabled={sourceQuery.isFetching}
              aria-label={localize('com_ui_remote_knowledge_refresh')}
              title={localize('com_ui_remote_knowledge_refresh')}
            >
              <RefreshCw
                className={sourceQuery.isFetching ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              <span>{localize('com_ui_remote_knowledge_refresh')}</span>
            </Button>
          </div>
        </section>
        <section className="remote-knowledge-panel">
          <div className="remote-knowledge-panel-toolbar">
            <div
              className="remote-knowledge-tabs"
              role="tablist"
              aria-label={localize('com_ui_remote_knowledge_views')}
            >
              {(
                [
                  ['wiki', BookOpen, 'com_ui_remote_knowledge_wiki'],
                  ['graph', Network, 'com_ui_remote_knowledge_graph'],
                ] as const
              ).map(([value, Icon, label]) => (
                <button
                  key={value}
                  id={`remote-knowledge-tab-${value}`}
                  type="button"
                  role="tab"
                  tabIndex={view === value ? 0 : -1}
                  aria-selected={view === value}
                  aria-controls="remote-knowledge-content"
                  className="remote-knowledge-tab"
                  onClick={() => changeView(value)}
                  onKeyDown={(event) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    let nextView: 'wiki' | 'graph' = value === 'wiki' ? 'graph' : 'wiki';
                    if (event.key === 'Home') nextView = 'wiki';
                    if (event.key === 'End') nextView = 'graph';
                    changeView(nextView);
                    document.getElementById(`remote-knowledge-tab-${nextView}`)?.focus();
                  }}
                >
                  <Icon aria-hidden="true" />
                  {localize(label)}
                </button>
              ))}
            </div>
            <span className="remote-knowledge-mode-label">
              {localize('com_ui_remote_knowledge_readonly')}
            </span>
          </div>
          <div
            id="remote-knowledge-content"
            className="remote-knowledge-content"
            role="tabpanel"
            aria-labelledby={`remote-knowledge-tab-${view}`}
          >
            {renderContent()}
          </div>
        </section>
      </div>
    </WorkspaceBackground>
  );
}
