import { lazy, Suspense, useContext, useState } from 'react';
import { ArrowLeft, BookOpenText } from 'lucide-react';
import { Button, CloseButton, DialogDescription, DialogTitle } from '@lorehelm/client';
import type { WikiCitation } from '~/utils/ontology';
import {
  RemoteWikiSourceContext,
  useRemoteKnowledgeSourceQuery,
  useOntologyMaintenance,
} from '~/data-provider/RemoteKnowledge';
import { getResponseStatus } from '~/utils/errors';
import { AuthContext } from '~/hooks/AuthContext';
import { useLocalize } from '~/hooks';

// Keep the Wiki, graph and document viewers off the chat's initial loading path.
const Browser = lazy(() => import('./Browser'));

type Location = { source: string; page?: string; view: 'wiki' | 'graph' };

type Props = { initial: WikiCitation; onClose: () => void };

function Header({
  name,
  onBack,
  onClose,
}: {
  name?: string;
  onBack?: () => void;
  onClose: () => void;
}) {
  const t = useLocalize();
  return (
    <header className="wiki-evidence-head">
      {onBack ? (
        <Button
          className="wiki-evidence-back"
          size="icon"
          variant="ghost"
          onClick={onBack}
          aria-label={t('com_ui_back')}
          title={t('com_ui_back')}
        >
          <ArrowLeft size={17} />
        </Button>
      ) : (
        <BookOpenText size={18} aria-hidden="true" />
      )}
      <DialogTitle>{t('com_ui_remote_knowledge_wiki')}</DialogTitle>
      {name && <span className="wiki-evidence-source">{name}</span>}
      <DialogDescription className="sr-only">{t('com_ui_remote_wiki_open_page')}</DialogDescription>
      <CloseButton aria-label={t('com_ui_close')} onClick={onClose} />
    </header>
  );
}

function Workspace({ initial, onClose }: Props) {
  const t = useLocalize();
  const [history, setHistory] = useState<Location[]>([{ ...initial, view: 'wiki' }]);
  const current = history[history.length - 1];
  const maintenance = useOntologyMaintenance();
  const query = useRemoteKnowledgeSourceQuery(current.source, !maintenance, 'always');
  const navigate = (next: Location) => {
    if (
      next.source !== current.source ||
      next.page !== current.page ||
      next.view !== current.view
    ) {
      setHistory([...history, next]);
    }
  };
  const source =
    !maintenance &&
    !query.isPaused &&
    !query.isFetching &&
    !query.isError &&
    query.data?.status === 'ready'
      ? query.data
      : undefined;
  const loading = (
    <div className="wiki-evidence-state" role="status">
      {t('com_ui_remote_wiki_reading')}
    </div>
  );
  const renderContent = () => {
    if (maintenance)
      return (
        <div className="wiki-evidence-state" role="status">
          {t('com_ui_ontology_maintenance')}
        </div>
      );
    if (query.isFetching) return loading;
    if (!source) {
      const denied = [401, 403].includes(getResponseStatus(query.error) ?? 0);
      return (
        <div className="wiki-evidence-state" role="alert">
          <p>{t(denied ? 'com_ui_wiki_evidence_denied' : 'com_ui_remote_knowledge_unavailable')}</p>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t('com_ui_retry')}
          </Button>
        </div>
      );
    }
    return (
      <RemoteWikiSourceContext.Provider value={current.source}>
        <Browser
          key={current.source}
          source={source}
          view={current.view}
          slug={current.page}
          onNavigate={(page) => navigate({ ...current, page })}
          onViewChange={(view) => navigate({ ...current, view })}
          onCitation={(ref) => navigate({ ...ref, view: 'wiki' })}
        />
      </RemoteWikiSourceContext.Provider>
    );
  };
  return (
    <>
      <Header
        name={source?.name}
        onClose={onClose}
        onBack={history.length > 1 ? () => setHistory(history.slice(0, -1)) : undefined}
      />
      <Suspense fallback={loading}>{renderContent()}</Suspense>
    </>
  );
}

export default function Evidence({ initial, onClose }: Props) {
  const t = useLocalize();
  const auth = useContext(AuthContext);
  if (!auth?.user?.id)
    return (
      <>
        <Header onClose={onClose} />
        <div className="wiki-evidence-state" role="alert">
          {t('com_ui_wiki_evidence_denied')}
        </div>
      </>
    );
  return <Workspace initial={initial} onClose={onClose} />;
}
