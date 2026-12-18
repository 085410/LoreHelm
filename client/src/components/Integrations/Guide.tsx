import { useState } from 'react';
import copy from 'copy-to-clipboard';
import { ChevronDown, Copy, Download, Terminal } from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { IntegrationChannel } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { integrationContract, integrationGuideMarkdown } from './contract';

type GuideProps = {
  channel: IntegrationChannel;
  base: string;
};

export function IntegrationGuideDownload({ channel, base }: GuideProps) {
  const localize = useLocalize();
  function download() {
    const markdown = integrationGuideMarkdown(channel, base, localize);
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const name = channel.name
      .replace(/[^\p{L}\p{N} ._-]/gu, '-')
      .trim()
      .slice(0, 64);
    link.href = url;
    link.download = (name || 'LoreHelm') + '-API.md';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <Button variant="outline" size="sm" className="integration-guide-download" onClick={download}>
      <Download className="size-4" aria-hidden="true" />
      {localize('com_ui_integration_guide_export')}
    </Button>
  );
}

function CopyCommand({ command }: { command: string }) {
  const localize = useLocalize();
  const [copied, setCopied] = useState(false);
  return (
    <Button variant="outline" size="sm" onClick={() => setCopied(copy(command))}>
      <Copy className="size-3.5" aria-hidden="true" />
      {localize(copied ? 'com_ui_integration_copied' : 'com_ui_integration_guide_copy_command')}
    </Button>
  );
}

function GuideTable({ headers, rows }: { headers: string[]; rows: string[][] }) {
  return (
    <table className="integration-guide-table">
      <thead>
        <tr>
          {headers.map((header) => (
            <th key={header} scope="col">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, type, description]) => (
          <tr key={name + type}>
            <th scope="row">
              <code>{name}</code>
            </th>
            <td>
              <code>{type}</code>
            </td>
            <td>{description}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function IntegrationGuide({ channel, base }: GuideProps) {
  const localize = useLocalize();
  const { setup, keyPrompt, operations, statuses, limitError, keyMode } = integrationContract(
    channel,
    base,
    localize,
  );
  const fieldHeaders = [
    localize('com_ui_integration_guide_field'),
    localize('com_ui_integration_guide_type'),
    localize('com_ui_integration_guide_notes'),
  ];
  return (
    <div className="integration-guide-content">
      <div className="integration-guide-overview">
        <div className="integration-guide-connection">
          <span>{channel.agentName}</span>
          <span>
            {localize(keyMode ? 'com_ui_integration_key_access' : 'com_ui_integration_allowlist')}
          </span>
        </div>
        <code>{base}</code>
        <p>
          {localize(
            keyMode ? 'com_ui_integration_guide_key_help' : 'com_ui_integration_network_help',
          )}
        </p>
        <p>{localize('com_ui_integration_guide_identity')}</p>
      </div>
      <details className="integration-guide-setup">
        <summary>
          <Terminal className="size-4" aria-hidden="true" />
          <span>{localize('com_ui_integration_guide_quickstart')}</span>
          <ChevronDown className="integration-guide-chevron" aria-hidden="true" />
        </summary>
        <div className="integration-guide-section">
          <p>{localize('com_ui_integration_guide_setup_help')}</p>
          <CopyCommand command={setup} />
          <pre>{setup}</pre>
          {keyPrompt && (
            <>
              <p>{localize('com_ui_integration_guide_key_step')}</p>
              <CopyCommand command={keyPrompt} />
              <pre>{keyPrompt}</pre>
            </>
          )}
          <p>{localize('com_ui_integration_guide_steps')}</p>
        </div>
      </details>
      <div className="integration-api-list">
        {operations.map((operation) => (
          <details key={operation.method + operation.path}>
            <summary>
              <span className="integration-method" data-method={operation.method}>
                {operation.method}
              </span>
              <span className="integration-api-title">
                <strong>{operation.title}</strong>
                <code>{operation.path}</code>
              </span>
              <span className="integration-api-status">{operation.status}</span>
              <ChevronDown className="integration-guide-chevron" aria-hidden="true" />
            </summary>
            <div className="integration-guide-section">
              <h4>{localize('com_ui_integration_guide_address')}</h4>
              <pre>{operation.method + ' ' + base + operation.path}</pre>
              <h4>{localize('com_ui_integration_guide_request')}</h4>
              <GuideTable headers={fieldHeaders} rows={operation.request} />
              <h4>{localize('com_ui_integration_guide_response')}</h4>
              {operation.response.length ? (
                <GuideTable headers={fieldHeaders} rows={operation.response} />
              ) : (
                <p>{localize('com_ui_integration_guide_no_body')}</p>
              )}
              <div className="integration-guide-example-heading">
                <h4>{localize('com_ui_integration_guide_request_example')}</h4>
                <CopyCommand command={operation.command} />
              </div>
              {operation.method === 'DELETE' && (
                <p>{localize('com_ui_integration_guide_delete_test')}</p>
              )}
              <pre>{operation.command}</pre>
              <h4>{localize('com_ui_integration_guide_response_example')}</h4>
              {operation.examples.map((example) => (
                <div key={example.status} className="integration-guide-response">
                  <span>HTTP {example.status}</span>
                  <pre>{example.body}</pre>
                </div>
              ))}
            </div>
          </details>
        ))}
      </div>
      <div className="integration-guide-section">
        <h3>{localize('com_ui_integration_guide_status')}</h3>
        <p>{localize('com_ui_integration_guide_status_help')}</p>
        <GuideTable
          headers={['HTTP', 'code', localize('com_ui_integration_guide_notes')]}
          rows={statuses}
        />
        <h4>{localize('com_ui_integration_limit_response')}</h4>
        <pre>{JSON.stringify(limitError, null, 2)}</pre>
        <h3>{localize('com_ui_integration_guide_rendering')}</h3>
        <p>{localize('com_ui_integration_guide_stream_processing')}</p>
        <p>{localize('com_ui_integration_guide_structured')}</p>
      </div>
    </div>
  );
}
