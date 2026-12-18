import { useId, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import { isAuthorizedMCPAvailable } from '../availability';
import { getMCPServerName, sortMCPServersForDisplay } from './utils';
import { useLocalize } from '~/hooks';
import Card from './Card';

type UnavailableServer = Pick<TMCPEnablementServer, 'serverId' | 'serverName' | 'title'> &
  Partial<
    Pick<TMCPEnablementServer, 'displayName' | 'description' | 'icon' | 'sourceType' | 'deletable'>
  >;

export default function List({
  servers,
  unavailableServers,
  refresh,
  selectedServerId,
  updating,
  onToggle,
}: {
  servers: TMCPEnablementServer[];
  unavailableServers: UnavailableServer[];
  refresh: ReactNode;
  selectedServerId?: string;
  updating: boolean;
  onToggle: (serverId: string, enabled: boolean) => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [showUnavailable, setShowUnavailable] = useState(false);
  const unavailablePanelId = useId();
  const search = params.get('q') || '';
  const unavailableName = localize('com_ui_mcp_service_information_unavailable');
  const needle = search.trim().toLocaleLowerCase();
  const matches = (server: UnavailableServer) =>
    !needle ||
    [getMCPServerName(server, unavailableName), server.description, server.serverName].some(
      (text) => text?.toLocaleLowerCase().includes(needle),
    );
  const displayServers = sortMCPServersForDisplay(servers, unavailableName).filter(matches);
  const displayUnavailable = sortMCPServersForDisplay(unavailableServers, unavailableName).filter(
    matches,
  );
  const open = (serverId: string, edit: boolean) => {
    const next = new URLSearchParams(params);
    if (edit) next.set('tab', 'edit');
    else next.delete('tab');
    navigate(`/mcp/servers/${encodeURIComponent(serverId)}${next.size ? `?${next}` : ''}`);
  };
  const searchField = (
    <label className="mcp-card-search">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        value={search}
        maxLength={160}
        aria-label={localize('com_ui_mcp_card_search', {
          defaultValue: '搜索服务名称或业务能力',
        })}
        placeholder={localize('com_ui_mcp_card_search', {
          defaultValue: '搜索服务名称或业务能力',
        })}
        onChange={(event) => {
          const next = new URLSearchParams(params);
          if (event.target.value) next.set('q', event.target.value);
          else next.delete('q');
          setParams(next, { replace: true });
        }}
      />
    </label>
  );
  const noMatches = <p className="mcp-card-no-matches">{localize('com_ui_mcp_card_no_matches')}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {servers.length > 0 && (
        <section className="mcp-card-section" aria-labelledby="mcp-available-title">
          <div className="mcp-card-toolbar">
            <h2 id="mcp-available-title" className="mcp-card-section-title">
              {localize('com_ui_mcp_authorized_mcp')}
              <span className="mcp-card-section-count">{servers.length}</span>
            </h2>
            {searchField}
          </div>
          <div className="mcp-card-grid">
            {displayServers.map((server) => (
              <Card
                key={server.serverId}
                id={server.serverId}
                deletableServerName={
                  server.deletable && server.sourceType !== 'PLATFORM_MANAGED'
                    ? server.serverName
                    : undefined
                }
                name={getMCPServerName(server, unavailableName)}
                description={server.description}
                icon={server.icon}
                sourceType={server.sourceType}
                enabled={server.serverEnabled}
                available={isAuthorizedMCPAvailable(server)}
                toolCount={server.tools.length}
                selected={server.serverId === selectedServerId}
                updating={updating}
                onToggle={(enabled) => onToggle(server.serverId, enabled)}
                onOpen={() => open(server.serverId, false)}
                onEdit={
                  server.connectionEditable && server.sourceType !== 'PLATFORM_MANAGED'
                    ? () => open(server.serverId, true)
                    : undefined
                }
              />
            ))}
          </div>
          {!displayServers.length && noMatches}
        </section>
      )}
      {unavailableServers.length > 0 && (
        <section className="mcp-card-section" aria-labelledby="mcp-unavailable-title">
          <div className="flex items-center gap-3">
            <h2 id="mcp-unavailable-title" className="min-w-0">
              <button
                type="button"
                className="mcp-card-section-title rounded-md py-1 text-left transition-colors hover:text-[var(--rate-accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rate-accent)]"
                aria-expanded={showUnavailable}
                aria-controls={unavailablePanelId}
                onClick={() => setShowUnavailable((expanded) => !expanded)}
              >
                <span>{localize('com_ui_mcp_center_unavailable')}</span>
                <span className="mcp-card-section-count shrink-0">{unavailableServers.length}</span>
                <ChevronDown
                  size={16}
                  aria-hidden="true"
                  className={showUnavailable ? 'shrink-0 rotate-180' : 'shrink-0'}
                />
              </button>
            </h2>
          </div>
          <div id={unavailablePanelId} hidden={!showUnavailable} className="mt-4">
            {showUnavailable && (
              <>
                {!servers.length && <div className="mb-4">{searchField}</div>}
                <div className="mb-4">{refresh}</div>
                <div className="mcp-card-grid">
                  {displayUnavailable.map((server) => (
                    <Card
                      key={server.serverId}
                      id={server.serverId}
                      name={getMCPServerName(server, unavailableName)}
                      description={server.description}
                      icon={server.icon}
                      sourceType={server.sourceType}
                      unavailable
                      inspectable={server.sourceType != null}
                      deletableServerName={
                        server.deletable && server.sourceType !== 'PLATFORM_MANAGED'
                          ? server.serverName
                          : undefined
                      }
                    />
                  ))}
                </div>
                {!displayUnavailable.length && noMatches}
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
