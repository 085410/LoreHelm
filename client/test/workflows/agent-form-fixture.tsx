/** Visual fixture boundary: production Builder/Conversation/Binding; controlled agent form transport. */
import { useEffect, useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService } from '@lorehelm/data-provider';
import type { Agent } from '@lorehelm/data-provider';
import type { ReactNode } from 'react';
import { Button, Input } from '@lorehelm/client';
import Conversation from '../../src/components/Agents/Center/Conversation';
import ResourceIdentity from '../../src/components/ui/ResourceIdentity';
import { useLocalize } from '~/hooks';

export default function AgentFormFixture({
  agentId,
  configurationAfter,
  onPersisted,
}: {
  agentId?: string;
  configurationAfter?: ReactNode;
  onPersisted?: (agent: Agent, mode: 'create' | 'update') => Promise<void>;
}) {
  const localize = useLocalize();
  const client = useQueryClient();
  const query = useQuery(
    ['fixture-agent', agentId],
    () => dataService.getExpandedAgentById({ agent_id: agentId! }),
    { enabled: Boolean(agentId) },
  );
  const methods = useForm({
    defaultValues: {
      name: '',
      description: '',
      greeting: '',
      conversation_starters: [] as string[],
      instructions: '',
    },
  });
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (query.data)
      methods.reset({
        ...query.data,
        name: query.data.name ?? '',
        description: query.data.description ?? '',
        greeting: query.data.greeting ?? '',
        conversation_starters: query.data.conversation_starters ?? [],
        instructions: query.data.instructions ?? '',
      });
  }, [query.data, methods]);
  return (
    <FormProvider {...methods}>
      <form
        className="rateweave-editor w-full space-y-6 p-6"
        onSubmit={methods.handleSubmit(async (value) => {
          setFailed(false);
          setSaved(false);
          try {
            const response = await fetch(agentId ? `/api/agents/${agentId}` : '/api/agents', {
              method: agentId ? 'PATCH' : 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(value),
            });
            if (!response.ok) throw new Error('FIXTURE_SAVE_FAILED');
            const agent = await response.json();
            client.setQueryData(['fixture-agent', agent.id], agent);
            await client.invalidateQueries(['fixture-agents']);
            await onPersisted?.(agent, agentId ? 'update' : 'create');
            setSaved(true);
          } catch {
            setFailed(true);
          }
        })}
      >
        <ResourceIdentity
          avatar={
            <span
              className="flex size-20 items-center justify-center rounded-xl bg-surface-secondary text-3xl"
              aria-hidden="true"
            >
              R
            </span>
          }
        >
          <label className="block space-y-2 text-sm">
            <span>{localize('com_ui_name')}</span>
            <Input {...methods.register('name', { required: true })} />
          </label>
          <label className="mt-4 block space-y-2 text-sm">
            <span>{localize('com_ui_description')}</span>
            <Input {...methods.register('description')} />
          </label>
        </ResourceIdentity>
        {configurationAfter}
        <Conversation />
        <section className="space-y-3 border-t border-border-light py-6">
          <h3 className="text-sm font-semibold">{localize('com_ui_agents_model_configuration')}</h3>
          <p className="text-xs leading-6 text-text-secondary">
            {localize('com_ui_agents_legacy_help')}
          </p>
          <label className="block space-y-2 text-sm">
            <span>{localize('com_ui_agent_system_prompt')}</span>
            <textarea
              {...methods.register('instructions')}
              className="w-full rounded-lg border border-border-light bg-surface-primary p-3"
              rows={4}
            />
          </label>
          <p className="text-xs text-text-secondary">
            受控表单容器 · 模型由接口夹具提供 · 正式 AgentPanel 的提交链另有集成测试
          </p>
        </section>
        <Button className="rateweave-accent-button" type="submit">
          保存智能体
        </Button>
        {saved ? <p role="status">已保存</p> : null}
        {failed ? <p role="alert">保存失败，当前输入已保留。</p> : null}
      </form>
    </FormProvider>
  );
}
