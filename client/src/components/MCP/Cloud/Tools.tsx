import { useId, useMemo, useState } from 'react';
import {
  Search,
  Wrench,
  ChevronDown,
  Braces,
  LoaderCircle,
  CircleAlert,
  RefreshCw,
} from 'lucide-react';
import type { CloudConnection, CloudTool } from '@lorehelm/data-provider';
import type { ReactNode } from 'react';
import { useCloudConnectionTools } from '~/data-provider/Cloud';
import { useLocalize } from '~/hooks';
import { CloudButton } from './Actions';

function parameters(tool: CloudTool) {
  const properties = tool.inputSchema.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];
  const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
  return Object.entries(properties).map(([name, schema]) => {
    const property = schema && typeof schema === 'object' ? schema : undefined;
    const kind = property && 'type' in property ? property.type : undefined;
    let type = '—';
    if (typeof kind === 'string') type = kind;
    else if (Array.isArray(kind))
      type = kind.filter((item) => typeof item === 'string').join(' | ');
    return {
      name,
      type,
      description:
        property && 'description' in property && typeof property.description === 'string'
          ? property.description
          : '',
      required: required.includes(name),
    };
  });
}

function ToolItem({ tool }: { tool: CloudTool }) {
  const t = useLocalize();
  const fields = parameters(tool);
  return (
    <details className="cloud-tool-item">
      <summary>
        <span className="cloud-tool-icon">
          <Wrench size={15} aria-hidden="true" />
        </span>
        <span className="cloud-tool-summary">
          <span className="cloud-tool-name">{tool.name}</span>
          <span className="cloud-tool-description">
            {tool.description || t('com_ui_cloud_tool_no_description')}
          </span>
        </span>
        <span className="cloud-tool-parameter-count">
          {t('com_ui_cloud_parameter_count', { count: fields.length })}
        </span>
        <ChevronDown className="cloud-tool-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="cloud-tool-body">
        <h5>
          <Braces size={14} aria-hidden="true" />
          {t('com_ui_cloud_tool_parameters')}
        </h5>
        {fields.length ? (
          <dl className="cloud-tool-parameters">
            {fields.map((field) => (
              <div key={field.name}>
                <dt>
                  <code>{field.name}</code>
                  <span className="cloud-tool-type">{field.type}</span>
                  {field.required && (
                    <span className="cloud-tool-required">{t('com_ui_cloud_tool_required')}</span>
                  )}
                </dt>
                {field.description && <dd>{field.description}</dd>}
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-text-secondary">{t('com_ui_cloud_tool_no_parameters')}</p>
        )}
        <details className="cloud-tool-schema">
          <summary>{t('com_ui_cloud_tool_schema')}</summary>
          <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
        </details>
      </div>
    </details>
  );
}

export default function ConnectionTools({ connection }: { connection: CloudConnection }) {
  const t = useLocalize();
  const heading = useId();
  const [search, setSearch] = useState('');
  const query = useCloudConnectionTools(connection);
  const snapshot = query.data;
  const matches =
    snapshot?.id === connection.id &&
    snapshot.configRevision === connection.configRevision &&
    snapshot.credentialRevision === connection.credentialRevision &&
    snapshot.schemaRevision === connection.schemaRevision;
  const tools = useMemo(() => {
    const value = search.trim().toLocaleLowerCase();
    return matches
      ? snapshot.tools.filter(
          (tool) =>
            !value || `${tool.name} ${tool.description}`.toLocaleLowerCase().includes(value),
        )
      : [];
  }, [matches, snapshot, search]);
  let content: ReactNode;
  if (query.isLoading)
    content = (
      <p className="cloud-tools-empty" role="status">
        <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
        {t('com_ui_loading')}
      </p>
    );
  else if (query.isError || !matches)
    content = (
      <div className="cloud-tools-feedback" role="alert">
        <div className="cloud-tools-feedback-message">
          <span className="cloud-tools-feedback-icon">
            <CircleAlert size={18} aria-hidden="true" />
          </span>
          <p>{t('com_ui_cloud_tools_failed')}</p>
        </div>
        <CloudButton
          icon={RefreshCw}
          pending={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {t('com_ui_retry')}
        </CloudButton>
      </div>
    );
  else if (!tools.length)
    content = (
      <p className="cloud-tools-empty" role="status">
        {t(search.trim() ? 'com_ui_cloud_tools_no_matches' : 'com_ui_cloud_tools_empty')}
      </p>
    );
  else
    content = (
      <div className="cloud-tools-list">
        {tools.map((tool) => (
          <ToolItem key={tool.name} tool={tool} />
        ))}
      </div>
    );
  return (
    <section className="cloud-tools" aria-labelledby={heading}>
      <div className="cloud-tools-heading">
        <h4 id={heading}>
          <Wrench size={16} aria-hidden="true" />
          {t('com_ui_cloud_tools_title')}
          <span>{matches ? snapshot.tools.length : connection.toolCount}</span>
        </h4>
        <label className="cloud-tools-search">
          <Search size={15} aria-hidden="true" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={t('com_ui_cloud_tools_search')}
            placeholder={t('com_ui_cloud_tools_search')}
            maxLength={160}
          />
        </label>
      </div>
      <p className="cloud-tools-note">
        {t(
          snapshot?.discovery === 'PARTIAL'
            ? 'com_ui_cloud_tools_partial_note'
            : 'com_ui_cloud_tools_note',
        )}
      </p>
      {content}
    </section>
  );
}
