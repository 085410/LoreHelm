import React, { useState, useMemo, useCallback } from 'react';
import type { ReactNode } from 'react';
import { useToastContext } from '@lorehelm/client';
import { Controller, useWatch, useFormContext } from 'react-hook-form';
import { EModelEndpoint, getEndpointField } from '@lorehelm/data-provider';
import type { AgentForm, IconComponentTypes, Option } from '~/common';
import { processAgentOption, validateEmail, getIconKey, cn } from '~/utils';
import { ToolSelectDialog, MCPToolSelectDialog } from '~/components/Tools';
import useAgentCapabilities from '~/hooks/Agents/useAgentCapabilities';
import { useGetAgentFiles } from '~/data-provider';
import { useFileMapContext, useAgentPanelContext } from '~/Providers';
import { useLocalize, useVisibleTools } from '~/hooks';
import Action from '~/components/SidePanel/Builder/Action';
import { Panel, isEphemeralAgent } from '~/common';
import { icons } from '~/hooks/Endpoint/Icons';
import Instructions from './Instructions';
import AgentAvatar from './AgentAvatar';
import AgentModelSelector from './AgentModelSelector';
import FileContext from './FileContext';
import FileSearch from './FileSearch';
import Artifacts from './Artifacts';
import AgentTool from './AgentTool';
import CodeForm from './Code/Form';
import MCPTools from './MCPTools';
import BusinessSkillBindings from './BusinessSkillBindings';
import Conversation from '~/components/Agents/Center/Conversation';
import ResourceIdentity from '~/components/ui/ResourceIdentity';

const labelClass = 'mb-2 text-token-text-primary block text-sm font-semibold';
const inputClass =
  'flex w-full rounded-md border border-border-light bg-surface-secondary px-3 py-2 text-sm text-text-primary shadow-[0_0_10px_rgba(0,0,0,0.05)] outline-none transition-colors placeholder:text-text-tertiary/70 focus:border-border-medium focus:outline-none focus:ring-0 focus:ring-offset-0 focus-visible:border-border-medium focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-50 dark:shadow-[0_0_15px_rgba(0,0,0,0.10)]';

export default function AgentConfig({
  simplified = false,
  mcpAuthoringMode = 'personal',
  modelProviders = [],
  modelOptions = {},
  canManageBusinessSkills = false,
  configurationAfter,
}: {
  simplified?: boolean;
  mcpAuthoringMode?: 'personal' | 'organization';
  modelProviders?: Option[];
  modelOptions?: Record<string, string[] | undefined>;
  canManageBusinessSkills?: boolean;
  configurationAfter?: ReactNode;
}) {
  const localize = useLocalize();
  const fileMap = useFileMapContext();
  const { showToast } = useToastContext();
  const methods = useFormContext<AgentForm>();
  const [showToolDialog, setShowToolDialog] = useState(false);
  const [showMCPToolDialog, setShowMCPToolDialog] = useState(false);
  const {
    actions,
    setAction,
    regularTools,
    agentsConfig,
    availableMCPServers,
    mcpServersMap,
    setActivePanel,
    endpointsConfig,
  } = useAgentPanelContext();

  const {
    control,
    formState: { errors },
  } = methods;
  const provider = useWatch({ control, name: 'provider' });
  const model = useWatch({ control, name: 'model' });
  const agent = useWatch({ control, name: 'agent' });
  const tools = useWatch({ control, name: 'tools' });
  const executionMode = useWatch({ control, name: 'toolExecutionMode' });
  const savedAgentId = useWatch({ control, name: 'id' });
  const derivedTools =
    executionMode === 'SKILL_DERIVED' || (!savedAgentId && executionMode == null);
  const agent_id = useWatch({ control, name: 'id' });

  const {
    codeEnabled,
    toolsEnabled,
    contextEnabled,
    actionsEnabled,
    artifactsEnabled,
    fileSearchEnabled,
  } = useAgentCapabilities(agentsConfig?.capabilities);

  const { data: agentFiles = [] } = useGetAgentFiles(agent_id);

  const mergedFileMap = useMemo(() => {
    const newFileMap = { ...fileMap };
    agentFiles.forEach((file) => {
      if (file.file_id) {
        newFileMap[file.file_id] = file;
      }
    });
    return newFileMap;
  }, [fileMap, agentFiles]);

  const context_files = useMemo(() => {
    if (typeof agent === 'string') {
      return [];
    }

    if (agent?.id !== agent_id) {
      return [];
    }

    if (agent.context_files) {
      return agent.context_files;
    }

    const _agent = processAgentOption({
      agent,
      fileMap: mergedFileMap,
    });
    return _agent.context_files ?? [];
  }, [agent, agent_id, mergedFileMap]);

  const knowledge_files = useMemo(() => {
    if (typeof agent === 'string') {
      return [];
    }

    if (agent?.id !== agent_id) {
      return [];
    }

    if (agent.knowledge_files) {
      return agent.knowledge_files;
    }

    const _agent = processAgentOption({
      agent,
      fileMap: mergedFileMap,
    });
    return _agent.knowledge_files ?? [];
  }, [agent, agent_id, mergedFileMap]);

  const code_files = useMemo(() => {
    if (typeof agent === 'string') {
      return [];
    }

    if (agent?.id !== agent_id) {
      return [];
    }

    if (agent.code_files) {
      return agent.code_files;
    }

    const _agent = processAgentOption({
      agent,
      fileMap: mergedFileMap,
    });
    return _agent.code_files ?? [];
  }, [agent, agent_id, mergedFileMap]);

  const handleAddActions = useCallback(() => {
    if (isEphemeralAgent(agent_id)) {
      showToast({
        message: localize('com_assistants_actions_disabled'),
        status: 'warning',
      });
      return;
    }
    setActivePanel(Panel.actions);
  }, [agent_id, setActivePanel, showToast, localize]);

  const providerValue = typeof provider === 'string' ? provider : provider?.value;
  let Icon: IconComponentTypes | null | undefined;
  let endpointType: EModelEndpoint | undefined;
  let endpointIconURL: string | undefined;
  let iconKey: string | undefined;

  if (providerValue !== undefined) {
    endpointType = getEndpointField(endpointsConfig, providerValue as string, 'type');
    endpointIconURL = getEndpointField(endpointsConfig, providerValue as string, 'iconURL');
    iconKey = getIconKey({
      endpoint: providerValue as string,
      endpointsConfig,
      endpointType,
      endpointIconURL,
    });
    Icon = icons[iconKey];
  }

  const { toolIds, mcpServerNames } = useVisibleTools(tools, regularTools, mcpServersMap);

  const nameField = (
    <>
      <label className={labelClass} htmlFor="name">
        {localize('com_ui_name')}
        <span className="text-red-500">*</span>
      </label>
      <Controller
        name="name"
        rules={{ required: localize('com_ui_agent_name_is_required') }}
        control={control}
        render={({ field }) => (
          <>
            <input
              {...field}
              value={field.value ?? ''}
              maxLength={256}
              className={inputClass}
              id="name"
              type="text"
              aria-label={localize('com_ui_agent_name')}
              aria-invalid={!!errors.name}
              aria-describedby={errors.name ? 'agent-name-error' : undefined}
            />
            {errors.name && (
              <div id="agent-name-error" className="mt-1 text-sm text-red-500" role="alert">
                {errors.name.message}
              </div>
            )}
          </>
        )}
      />
      {!simplified ? (
        <Controller
          name="id"
          control={control}
          render={({ field }) => (
            <p className="h-3 text-xs italic text-text-secondary" aria-live="polite">
              {field.value}
            </p>
          )}
        />
      ) : null}
    </>
  );

  const descriptionField = (
    <>
      <label className={labelClass} htmlFor="description">
        {localize('com_ui_description')}
      </label>
      <Controller
        name="description"
        control={control}
        render={({ field }) => (
          <input
            {...field}
            value={field.value ?? ''}
            maxLength={512}
            className={inputClass}
            id="description"
            type="text"
            placeholder={localize('com_agents_description_placeholder')}
            aria-label={localize('com_ui_agent_description')}
          />
        )}
      />
    </>
  );

  return (
    <>
      <div
        className={cn('h-auto w-full min-w-0 pt-1', simplified && 'divide-y divide-border-light')}
      >
        {simplified ? (
          <div data-testid="assistant-identity-layout" className="mb-0 min-w-0 py-6 first:pt-0">
            <ResourceIdentity avatar={<AgentAvatar compact avatar={agent?.['avatar'] ?? null} />}>
              {nameField}
              <div className="mt-4">{descriptionField}</div>
            </ResourceIdentity>
          </div>
        ) : (
          <>
            <div className="mb-4">
              <AgentAvatar avatar={agent?.['avatar'] ?? null} />
              {nameField}
            </div>
            <div className="mb-4">{descriptionField}</div>
          </>
        )}
        {configurationAfter}
        {simplified ? <Conversation /> : null}
        {simplified ? (
          <div className="pt-6">
            <h3 className="text-sm font-semibold">
              {localize('com_ui_agents_model_configuration')}
            </h3>
            <p className="mt-1.5 text-xs text-text-secondary">
              {localize('com_ui_agents_legacy_help')}
            </p>
          </div>
        ) : null}
        {/* Instructions */}
        <Instructions simplified={simplified} />
        {/* Model and Provider */}
        <div className={simplified ? 'py-6' : 'mb-4'}>
          <label className={labelClass} htmlFor="model">
            {localize('com_ui_model')} <span className="text-red-500">*</span>
          </label>
          {simplified ? (
            <AgentModelSelector
              provider={typeof providerValue === 'string' ? providerValue : null}
              model={model}
              providers={modelProviders}
              models={modelOptions}
              onChange={(nextProvider, nextModel) => {
                methods.setValue('provider', nextProvider, { shouldDirty: true });
                methods.setValue('model', nextModel, { shouldDirty: true });
                methods.setValue('model_parameters', {} as AgentForm['model_parameters'], {
                  shouldDirty: true,
                });
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => setActivePanel(Panel.model)}
              className="btn btn-neutral border-token-border-light relative h-9 w-full rounded-lg font-medium"
            >
              <div className="flex w-full items-center gap-2">
                {Icon && (
                  <div className="shadow-stroke relative flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-white text-black dark:bg-white">
                    <Icon
                      className="h-2/3 w-2/3"
                      endpoint={providerValue as string}
                      endpointType={endpointType}
                      iconURL={endpointIconURL}
                    />
                  </div>
                )}
                <span>{model != null && model ? model : localize('com_ui_select_model')}</span>
              </div>
            </button>
          )}
        </div>
        {!simplified &&
          (codeEnabled || fileSearchEnabled || artifactsEnabled || contextEnabled) && (
            <div className="mb-4 flex w-full flex-col items-start gap-3">
              <label className="text-token-text-primary block text-sm font-medium">
                {localize('com_assistants_capabilities')}
              </label>
              {/* Code Execution */}
              {codeEnabled && <CodeForm agent_id={agent_id} files={code_files} />}
              {/* File Context */}
              {contextEnabled && <FileContext agent_id={agent_id} files={context_files} />}
              {/* Artifacts */}
              {artifactsEnabled && <Artifacts />}
              {/* File Search */}
              {fileSearchEnabled && <FileSearch agent_id={agent_id} files={knowledge_files} />}
            </div>
          )}
        {mcpAuthoringMode === 'organization' && (
          <>{canManageBusinessSkills ? <BusinessSkillBindings /> : null}</>
        )}
        {!derivedTools &&
        mcpAuthoringMode !== 'organization' &&
        availableMCPServers != null &&
        availableMCPServers.length > 0 ? (
          <MCPTools
            agentId={agent_id}
            mcpServerNames={mcpServerNames}
            setShowMCPToolDialog={setShowMCPToolDialog}
          />
        ) : null}

        {/* Agent Tools & Actions */}
        {!simplified && (toolsEnabled === true || actionsEnabled === true) && (
          <div className="mb-4">
            <label className={labelClass}>
              {(() => {
                if (toolsEnabled === true && actionsEnabled === true) {
                  return localize('com_ui_tools_and_actions');
                }
                if (toolsEnabled === true) {
                  return localize('com_ui_tools');
                }
                if (actionsEnabled === true) {
                  return localize('com_assistants_actions');
                }
                return '';
              })()}
            </label>
            <div>
              <div className="mb-1">
                {/* Render all visible IDs */}
                {toolIds.map((toolId, i) => {
                  const tool = regularTools?.find((t) => t.pluginKey === toolId);
                  if (!tool) return null;
                  return (
                    <AgentTool
                      key={`${toolId}-${i}-${agent_id}`}
                      tool={toolId}
                      regularTools={regularTools}
                      agent_id={agent_id}
                    />
                  );
                })}
              </div>
              <div className="flex flex-col gap-1">
                {(actions ?? [])
                  .filter((action) => action.agent_id === agent_id)
                  .map((action, i) => (
                    <Action
                      key={i}
                      action={action}
                      onClick={() => {
                        setAction(action);
                        setActivePanel(Panel.actions);
                      }}
                    />
                  ))}
              </div>
              <div className="mt-2 flex space-x-2">
                {(toolsEnabled ?? false) && (
                  <button
                    type="button"
                    onClick={() => setShowToolDialog(true)}
                    className="btn btn-neutral border-token-border-light relative h-9 w-full rounded-lg font-medium"
                    aria-haspopup="dialog"
                  >
                    <div className="flex w-full items-center justify-center gap-2">
                      {localize('com_assistants_add_tools')}
                    </div>
                  </button>
                )}
                {(actionsEnabled ?? false) && (
                  <button
                    type="button"
                    disabled={isEphemeralAgent(agent_id)}
                    onClick={handleAddActions}
                    className="btn btn-neutral border-token-border-light relative h-9 w-full rounded-lg font-medium"
                    aria-haspopup="dialog"
                  >
                    <div className="flex w-full items-center justify-center gap-2">
                      {localize('com_assistants_add_actions')}
                    </div>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        {!simplified ? (
          <div className="mb-4">
            <div className="mb-1.5 flex items-center gap-2">
              <span>
                <label className="text-token-text-primary block text-sm font-medium">
                  {localize('com_ui_support_contact')}
                </label>
              </span>
            </div>
            <div className="space-y-3">
              {/* Support Contact Name */}
              <div className="flex flex-col">
                <label
                  className="mb-1 flex items-center justify-between"
                  htmlFor="support-contact-name"
                >
                  <span className="text-sm">{localize('com_ui_support_contact_name')}</span>
                </label>
                <Controller
                  name="support_contact.name"
                  control={control}
                  rules={{
                    minLength: {
                      value: 3,
                      message: localize('com_ui_support_contact_name_min_length', { minLength: 3 }),
                    },
                  }}
                  render={({ field, fieldState: { error } }) => (
                    <>
                      <input
                        {...field}
                        value={field.value ?? ''}
                        className={cn(inputClass, error ? 'border-2 border-red-500' : '')}
                        id="support-contact-name"
                        type="text"
                        placeholder={localize('com_ui_support_contact_name_placeholder')}
                        aria-label={localize('com_ui_support_contact_name')}
                        aria-invalid={error ? 'true' : 'false'}
                        aria-describedby={error ? 'support-contact-name-error' : undefined}
                      />
                      {error && (
                        <span
                          id="support-contact-name-error"
                          className="text-sm text-red-500 transition duration-300 ease-in-out"
                          role="alert"
                          aria-live="polite"
                        >
                          {error.message}
                        </span>
                      )}
                    </>
                  )}
                />
              </div>
              {/* Support Contact Email */}
              <div className="flex flex-col">
                <label
                  className="mb-1 flex items-center justify-between"
                  htmlFor="support-contact-email"
                >
                  <span className="text-sm">{localize('com_ui_support_contact_account')}</span>
                </label>
                <Controller
                  name="support_contact.email"
                  control={control}
                  rules={{
                    validate: (value) =>
                      validateEmail(
                        value ?? '',
                        localize('com_ui_support_contact_account_invalid'),
                      ),
                  }}
                  render={({ field, fieldState: { error } }) => (
                    <>
                      <input
                        {...field}
                        value={field.value ?? ''}
                        className={cn(inputClass, error ? 'border-2 border-red-500' : '')}
                        id="support-contact-email"
                        type="text"
                        placeholder={localize('com_ui_support_contact_account_placeholder')}
                        aria-label={localize('com_ui_support_contact_account')}
                        aria-invalid={error ? 'true' : 'false'}
                        aria-describedby={error ? 'support-contact-email-error' : undefined}
                      />
                      {error && (
                        <span
                          id="support-contact-email-error"
                          className="text-sm text-red-500 transition duration-300 ease-in-out"
                          role="alert"
                          aria-live="polite"
                        >
                          {error.message}
                        </span>
                      )}
                    </>
                  )}
                />
              </div>
            </div>
          </div>
        ) : null}
      </div>
      {!simplified && toolsEnabled === true && (
        <ToolSelectDialog
          isOpen={showToolDialog}
          setIsOpen={setShowToolDialog}
          endpoint={EModelEndpoint.agents}
        />
      )}
      {mcpAuthoringMode !== 'organization' &&
        availableMCPServers != null &&
        availableMCPServers.length > 0 && (
          <MCPToolSelectDialog
            agentId={agent_id}
            isOpen={showMCPToolDialog}
            mcpServerNames={mcpServerNames}
            setIsOpen={setShowMCPToolDialog}
            endpoint={EModelEndpoint.agents}
          />
        )}
    </>
  );
}
