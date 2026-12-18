import { ControlCombobox } from '@lorehelm/client';
import { memo, useCallback } from 'react';
import { useFormContext, Controller } from 'react-hook-form';
import type { UseMutationResult } from '@tanstack/react-query';
import type { Agent, AgentCreateParams } from '@lorehelm/data-provider';
import { cn, processAgentOption, getDefaultAgentFormValues } from '~/utils';
import { useLocalize, useAgentDefaultPermissionLevel } from '~/hooks';
import { useListAgentsQuery } from '~/data-provider';

function AgentSelect({
  setCurrentAgentId,
  createMutation,
  hideControl = false,
}: {
  setCurrentAgentId: React.Dispatch<React.SetStateAction<string | undefined>>;
  createMutation: UseMutationResult<Agent, Error, AgentCreateParams>;
  hideControl?: boolean;
}) {
  const localize = useLocalize();
  const { control, reset } = useFormContext();
  const permissionLevel = useAgentDefaultPermissionLevel();

  const { data: agents = null } = useListAgentsQuery(
    { requiredPermission: permissionLevel },
    {
      enabled: !hideControl,
      select: (res) =>
        res.data.map((agent) =>
          processAgentOption({
            agent: {
              ...agent,
              name: agent.name || agent.id,
            },
          }),
        ),
    },
  );

  const onSelect = useCallback(
    (selectedId: string) => {
      const agentExists = (agents ?? []).some((agent) => agent.id === selectedId);
      createMutation.reset();
      setCurrentAgentId(agentExists ? selectedId : undefined);
      if (!agentExists) reset(getDefaultAgentFormValues());
    },
    [agents, createMutation, setCurrentAgentId, reset],
  );

  const createAgent = localize('com_ui_create_new_agent');

  if (hideControl) {
    return null;
  }

  return (
    <Controller
      name="agent"
      control={control}
      render={({ field }) => (
        <ControlCombobox
          containerClassName="px-0"
          selectedValue={(field?.value?.value ?? '') + ''}
          displayValue={field?.value?.label ?? ''}
          selectPlaceholder={field?.value?.value ?? createAgent}
          iconSide="right"
          searchPlaceholder={localize('com_agents_search_name')}
          SelectIcon={field?.value?.icon}
          setValue={onSelect}
          items={
            agents?.map((agent) => ({
              label: agent.name ?? '',
              value: agent.id ?? '',
              icon: agent.icon,
            })) ?? [
              {
                label: 'Loading...',
                value: '',
              },
            ]
          }
          className={cn(
            'z-50 flex h-9 w-full flex-none items-center justify-center truncate rounded-md bg-transparent font-bold',
          )}
          ariaLabel={localize('com_ui_agent')}
          isCollapsed={false}
          showCarat={true}
        />
      )}
    />
  );
}

const MemoizedAgentSelect = memo(AgentSelect);
MemoizedAgentSelect.displayName = 'AgentSelect';

export default MemoizedAgentSelect;
