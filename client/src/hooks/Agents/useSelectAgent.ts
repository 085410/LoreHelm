import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useToastContext } from '@lorehelm/client';
import {
  Constants,
  ConversationMode,
  QueryKeys,
  dataService,
  EModelEndpoint,
  WORKFLOW_MAINTENANCE,
  WORKFLOW_MAINTENANCE_CODE,
} from '@lorehelm/data-provider';
import type { TConversation, TPreset, Agent } from '@lorehelm/data-provider';
import { useAgentsMapContext } from '~/Providers/AgentsMapContext';
import useNewConvo from '~/hooks/useNewConvo';
import { logger } from '~/utils';
import useLocalize from '~/hooks/useLocalize';
import {
  beginAgentSelectionIntent,
  isAgentSelectionIntentCurrent,
} from '~/hooks/SSE/conversationLaunch';

export default function useSelectAgent() {
  const queryClient = useQueryClient();
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const agentsMap = useAgentsMapContext();
  const { newConversation } = useNewConvo();

  const updateConversation = useCallback(
    async (agent: Partial<Agent>, template: Partial<TPreset | TConversation>) => {
      logger.log('conversation', 'Updating conversation with agent', agent);
      // A directory "start chat" is not a model switch inside the current
      // conversation. Build from a clean Agent template so thread_id,
      // conversationId, parent state, and other Assistant A fields cannot ride
      // into Assistant B's first request.
      return await newConversation({
        template: { ...(template as Partial<TConversation>), agent_id: agent.id },
        preset: template as Partial<TPreset>,
        mode: ConversationMode.ASSISTANT_CHAT,
        freshStart: true,
      });
    },
    [newConversation],
  );

  const onSelect = useCallback(
    async (value: string, providedAgent?: Agent) => {
      const sequence = beginAgentSelectionIntent(0);
      logger.log('conversation', 'Starting fresh Agent conversation', {
        launchIntent: sequence,
        targetAgentId: value,
      });
      const agent = agentsMap?.[value] ?? providedAgent;
      const agentId = agent?.id ?? value;

      const template: Partial<TPreset | TConversation> = {
        endpoint: EModelEndpoint.agents,
        agent_id: agentId,
        conversationId: Constants.NEW_CONVO as string,
      };

      try {
        // Directory launches are execution boundaries: always re-read the Agent
        // so a fresh ACL/deletion decision is made instead of trusting picker data
        // or a potentially fresh React Query cache entry.
        const fullAgent = await dataService.getAgentById({ agent_id: agentId });
        if (!isAgentSelectionIntentCurrent(0, sequence)) {
          const superseded = new Error('AGENT_SELECTION_SUPERSEDED') as Error & { silent: boolean };
          superseded.silent = true;
          throw superseded;
        }
        if (WORKFLOW_MAINTENANCE && (fullAgent?.workflowRequired || fullAgent?.workbench)) {
          showToast({ status: 'error', message: localize('com_ui_workflow_maintenance') });
          throw Object.assign(new Error(WORKFLOW_MAINTENANCE_CODE), { silent: true });
        }
        if (fullAgent) {
          logger.log('conversation', 'Fresh Agent conversation authorized', {
            launchIntent: sequence,
            targetAgentId: value,
            resolvedAgentId: fullAgent.id,
          });
          queryClient.setQueryData([QueryKeys.agent, fullAgent.id], fullAgent);
          await updateConversation(fullAgent, { ...template, agent_id: fullAgent.id });
          return fullAgent;
        }
        throw new Error('AGENT_NOT_AVAILABLE');
      } catch (error) {
        if ((error as { silent: boolean } | undefined)?.silent) {
          console.warn('Current fetch was cancelled');
          throw error;
        }
        console.error('Error fetching full agent data:', error);
        throw error;
      }
    },
    [agentsMap, updateConversation, queryClient, localize, showToast],
  );

  return { onSelect };
}
