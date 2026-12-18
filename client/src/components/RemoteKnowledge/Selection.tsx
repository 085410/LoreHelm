import { useId, useState } from 'react';
import { BookOpen, FolderClosed, LoaderCircle, X } from 'lucide-react';
import { Button, Checkbox, Switch } from '@lorehelm/client';
import type { ReactNode } from 'react';
import {
  useOntologyMaintenance,
  useRemoteKnowledgeSourcesQuery,
} from '~/data-provider/RemoteKnowledge';
import OntologyIcon from './Icon';
import { useLocalize } from '~/hooks';
import './selection.css';

type SelectionProps = {
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  variant?: 'panel' | 'dialog';
  headerAction?: ReactNode;
  embedded?: boolean;
};
type SourceState = Pick<
  ReturnType<typeof useRemoteKnowledgeSourcesQuery>,
  'data' | 'isLoading' | 'isError' | 'isSuccess'
>;

export function OntologySelectionContent({
  value,
  onChange,
  disabled = false,
  variant = 'panel',
  headerAction,
  sources,
  embedded = false,
}: SelectionProps & { sources: SourceState }) {
  const localize = useLocalize();
  const labelId = useId();
  const [choosing, setChoosing] = useState(value.length > 0);
  const enabled = choosing || value.length > 0;
  const available = sources.data || [];
  const missing = sources.isSuccess
    ? value.filter((id) => !available.some((source) => source.id === id))
    : [];
  const toggle = (
    <Switch
      className="ontology-selection-toggle"
      checked={enabled}
      disabled={disabled}
      aria-labelledby={labelId}
      onCheckedChange={(checked) => {
        setChoosing(checked);
        if (!checked) onChange([]);
      }}
    />
  );
  return (
    <section
      className={`ontology-selection ${embedded ? 'ontology-selection-embedded' : ''}`}
      data-variant={variant}
      aria-labelledby={labelId}
    >
      <div className="ontology-selection-header">
        {!embedded && (
          <span className="ontology-selection-icon">
            <OntologyIcon width={20} height={20} aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h3 id={labelId} className={embedded ? 'sr-only' : 'ontology-selection-title'}>
            {localize('com_ui_ontology_enhancement')}
          </h3>
          <p className="ontology-selection-description">
            {localize('com_ui_ontology_enhancement_help')}
          </p>
        </div>
        {variant === 'panel' && toggle}
        {headerAction}
      </div>
      {variant === 'dialog' && (
        <div className="ontology-selection-status" data-enabled={enabled}>
          <span className="ontology-selection-status-label">
            <span className="ontology-selection-status-dot" aria-hidden="true" />
            {localize(enabled ? 'com_ui_on' : 'com_ui_off')}
          </span>
          {toggle}
        </div>
      )}
      {enabled && (
        <div className="ontology-selection-content">
          <div className="ontology-selection-list-heading">
            <span>{localize('com_ui_ontology_sources')}</span>
            {value.length > 0 && (
              <span className="ontology-selection-count">
                {localize('com_ui_ontology_selected', { count: value.length })}
              </span>
            )}
          </div>
          {sources.isLoading && (
            <div className="flex items-center gap-2 p-2 text-xs text-text-secondary" role="status">
              <LoaderCircle className="size-4 animate-spin" />
              {localize('com_ui_loading')}
            </div>
          )}
          {sources.isError && (
            <p role="alert" className="text-xs text-text-secondary">
              {localize('com_ui_ontology_source_unavailable')}
            </p>
          )}
          {sources.isSuccess && !available.length && (
            <p className="text-xs text-text-secondary">
              {localize('com_ui_ontology_sources_empty')}
            </p>
          )}
          <div className="ontology-selection-sources">
            {available.map((source) => {
              const selected = value.includes(source.id);
              const unavailable =
                disabled ||
                (source.status !== 'ready' && !selected) ||
                (!selected && value.length >= 8);
              return (
                <label
                  key={source.id}
                  className="ontology-selection-source"
                  data-selected={selected}
                  data-disabled={unavailable}
                >
                  {!embedded && (
                    <span className="ontology-selection-source-icon" aria-hidden="true">
                      <FolderClosed size={18} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="ontology-selection-source-name">{source.name}</span>
                    {source.description && (
                      <span className="mt-1 block text-xs leading-5 text-text-secondary">
                        {source.description}
                      </span>
                    )}
                    {source.wikiPageCount != null && (
                      <span className="ontology-selection-source-meta">
                        <BookOpen size={11} aria-hidden="true" />
                        {localize('com_ui_ontology_page_count', { count: source.wikiPageCount })}
                      </span>
                    )}
                    {source.status !== 'ready' && (
                      <span className="mt-1 block text-xs text-text-secondary">
                        {localize('com_ui_ontology_source_unavailable')}
                      </span>
                    )}
                  </span>
                  <Checkbox
                    className="ontology-selection-checkbox"
                    checked={selected}
                    disabled={unavailable}
                    onFocus={(event) => {
                      if (event.currentTarget.matches(':focus-visible'))
                        event.currentTarget
                          .closest('.ontology-selection-source')
                          ?.scrollIntoView({ block: 'nearest' });
                    }}
                    onCheckedChange={(checked) =>
                      onChange(
                        checked === true
                          ? [...value, source.id]
                          : value.filter((id) => id !== source.id),
                      )
                    }
                    aria-label={source.name}
                  />
                </label>
              );
            })}
            {missing.map((id) => (
              <div
                key={id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border-light p-3 text-xs text-text-secondary"
              >
                <span>
                  {localize('com_ui_ontology_source_unavailable')} · {id}
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={localize('com_ui_clear')}
                  disabled={disabled}
                  onClick={() => onChange(value.filter((item) => item !== id))}
                >
                  <X size={14} />
                </Button>
              </div>
            ))}
          </div>
          {!value.length && available.length > 0 && (
            <p className="text-xs text-text-secondary">
              {localize('com_ui_ontology_select_required')}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export default function OntologySelection(props: SelectionProps) {
  const localize = useLocalize();
  const maintenance = useOntologyMaintenance();
  const sources = useRemoteKnowledgeSourcesQuery(!maintenance, 'enhance');
  if (maintenance) {
    return (
      <section className="ontology-selection ontology-selection-maintenance">
        <div className="ontology-selection-header">
          <span className="ontology-selection-icon">
            <OntologyIcon width={20} height={20} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="ontology-selection-title">{localize('com_ui_ontology_enhancement')}</h3>
            <p className="ontology-selection-description" role="status">
              {localize('com_ui_ontology_maintenance')}
            </p>
          </div>
          {props.headerAction}
        </div>
      </section>
    );
  }
  return <OntologySelectionContent {...props} sources={sources} />;
}
