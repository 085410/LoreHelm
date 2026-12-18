import { useEffect, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import type { QueryObserverResult } from '@tanstack/react-query';
import type { Agent } from '@lorehelm/data-provider';
import type { AgentForm } from '~/common';
import { getAgentFormValues } from '~/utils/forms';

export default function useAgentForm(agentQuery: QueryObserverResult<Agent>) {
  const defaultValues = useMemo(() => getAgentFormValues(agentQuery.data), [agentQuery.data]);
  const methods = useForm<AgentForm>({
    defaultValues,
    mode: 'onChange',
  });
  const {
    reset,
    getValues,
    formState: { dirtyFields },
  } = methods;
  const hasDraft = useRef(false);
  hasDraft.current = Object.keys(dirtyFields).length > 0;

  // Keep hydration in the form owner, after useForm and child field subscriptions mount.
  // A selector child's effect runs too early when the form mounts with cached query data.
  useEffect(() => {
    if (!agentQuery.isSuccess || !agentQuery.data) return;
    const keepDraft = getValues('id') === agentQuery.data.id && hasDraft.current;
    reset(
      {
        ...getAgentFormValues(agentQuery.data),
        configVersion: keepDraft
          ? getValues('configVersion')
          : (agentQuery.data.configVersion ?? 0),
      },
      { keepDirtyValues: keepDraft },
    );
  }, [agentQuery.data, agentQuery.isSuccess, getValues, reset]);

  return methods;
}
