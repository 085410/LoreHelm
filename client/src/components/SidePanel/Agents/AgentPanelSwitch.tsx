import { useEffect } from 'react';
import type { ReactNode } from 'react';
import type { Agent } from '@lorehelm/data-provider';
import { useRecoilValue } from 'recoil';
import { AgentPanelProvider, useAgentPanelContext } from '~/Providers/AgentPanelContext';
import { Panel, isEphemeralAgent } from '~/common';
import VersionPanel from './Version/VersionPanel';
import ActionsPanel from './ActionsPanel';
import AgentPanel from './AgentPanel';
import store from '~/store';

export default function AgentPanelSwitch({
  agentId,
  simplified = false,
  mcpAuthoringMode = 'personal',
  configurationAfter,
  onPersisted,
}: {
  agentId?: string | null;
  simplified?: boolean;
  mcpAuthoringMode?: 'personal' | 'organization';
  configurationAfter?: ReactNode;
  onPersisted?: (agent: Agent, mode: 'create' | 'update') => Promise<void>;
}) {
  return (
    <AgentPanelProvider key={agentId ?? 'conversation'} initialAgentId={agentId ?? undefined}>
      <AgentPanelSwitchWithContext
        agentId={agentId}
        simplified={simplified}
        mcpAuthoringMode={mcpAuthoringMode}
        configurationAfter={configurationAfter}
        onPersisted={onPersisted}
      />
    </AgentPanelProvider>
  );
}

function AgentPanelSwitchWithContext({
  agentId,
  simplified,
  mcpAuthoringMode,
  configurationAfter,
  onPersisted,
}: {
  agentId?: string | null;
  simplified: boolean;
  mcpAuthoringMode: 'personal' | 'organization';
  configurationAfter?: ReactNode;
  onPersisted?: (agent: Agent, mode: 'create' | 'update') => Promise<void>;
}) {
  const { activePanel, setCurrentAgentId } = useAgentPanelContext();
  const conversationAgentId = useRecoilValue(store.conversationAgentIdByIndex(0));

  useEffect(() => {
    const agent_id = agentId === undefined ? (conversationAgentId ?? '') : (agentId ?? '');
    if (!isEphemeralAgent(agent_id)) {
      setCurrentAgentId(agent_id);
    }
  }, [setCurrentAgentId, agentId, conversationAgentId]);

  if (activePanel === Panel.actions) {
    return <ActionsPanel />;
  }
  if (activePanel === Panel.version) {
    return <VersionPanel />;
  }
  return (
    <AgentPanel
      simplified={simplified}
      mcpAuthoringMode={mcpAuthoringMode}
      configurationAfter={configurationAfter}
      onPersisted={onPersisted}
    />
  );
}
