import { EarthIcon } from 'lucide-react';
import {
  FileSources,
  alternateName,
  EModelEndpoint,
  EToolResources,
  AgentCapabilities,
  defaultAgentFormValues,
} from '@lorehelm/data-provider';
import type { Agent, TFile } from '@lorehelm/data-provider';
import type { DefaultValues } from 'react-hook-form';
import type { AgentForm, DropdownValueSetter, TAgentOption, ExtendedFile } from '~/common';

/**
 * Creates a Dropdown value setter that always passes a string value,
 * for when options (object with label/value fields) are used for the
 * available values, and a string value is expected when selected.
 *
 * Only necessary when the available values are objects with label/value fields
 * and the selected value is expected to be a string.
 **/
export const createDropdownSetter = (setValue: (value: string) => void): DropdownValueSetter => {
  return (value) => {
    if (!value) {
      setValue('');
      return;
    }

    if (typeof value === 'string') {
      setValue(value);
      return;
    }

    if (value.value) {
      setValue(value.value + '');
    }
  };
};

/**
 * Creates an Option object for a provider dropdown.
 **/
export const createProviderOption = (provider: string) => ({
  label: (alternateName[provider] as string | undefined) ?? provider,
  value: provider,
});

export const canonicalizeAgentSkillBindings = (
  bindings?: Array<{ skillId: string }> | null,
): Array<{ skillId: string }> =>
  Array.from(new Set((bindings ?? []).map(({ skillId }) => skillId)))
    .sort((left, right) => left.localeCompare(right))
    .map((skillId) => ({ skillId }));

/** Gets blank defaults for a new agent form. **/
export const getDefaultAgentFormValues = () => ({
  ...defaultAgentFormValues,
  agent: undefined,
  model: '',
  greeting: '',
  conversation_starters: [],
  ontologySourceIds: [],
  provider: createProviderOption(''),
  avatar_file: null,
  avatar_preview: '',
  avatar_action: null,
  skillBindings: canonicalizeAgentSkillBindings(defaultAgentFormValues.skillBindings),
});

/** Maps the full configuration to the same values used on mount and on refresh. */
export const getAgentFormValues = (agent?: Agent): DefaultValues<AgentForm> => {
  const defaults = getDefaultAgentFormValues();
  if (!agent) return defaults;

  const tools = agent.tools ?? [];
  const capabilityTools: string[] = [
    AgentCapabilities.web_search,
    AgentCapabilities.file_search,
    AgentCapabilities.execute_code,
    AgentCapabilities.end_after_tools,
    AgentCapabilities.hide_sequential_outputs,
  ];

  return {
    ...defaults,
    agent: {
      ...agent,
      label: agent.name ?? '',
      value: agent.id,
      icon: agent.isPublic ? <EarthIcon className="icon-lg text-green-400" /> : null,
    },
    id: agent.id,
    configVersion: agent.configVersion ?? 0,
    name: agent.name ?? '',
    description: agent.description ?? '',
    instructions: agent.instructions ?? '',
    ontologySourceIds: agent.ontologySourceIds ?? [],
    greeting: agent.greeting ?? '',
    conversation_starters: agent.conversation_starters ?? [],
    provider: agent.provider,
    model: agent.model ?? '',
    model_parameters: agent.model_parameters ?? {},
    tools: tools.filter((tool) => !capabilityTools.includes(tool)),
    tool_options: agent.tool_options ?? {},
    web_search: tools.includes(AgentCapabilities.web_search),
    file_search: tools.includes(AgentCapabilities.file_search),
    execute_code: tools.includes(AgentCapabilities.execute_code),
    end_after_tools: agent.end_after_tools ?? tools.includes(AgentCapabilities.end_after_tools),
    hide_sequential_outputs:
      agent.hide_sequential_outputs ?? tools.includes(AgentCapabilities.hide_sequential_outputs),
    agent_ids: agent.agent_ids,
    edges: agent.edges ?? [],
    subagents: agent.subagents,
    artifacts: agent.artifacts ?? '',
    recursion_limit: agent.recursion_limit,
    category: agent.category || 'general',
    support_contact: agent.support_contact ?? defaults.support_contact,
    skills: agent.skills,
    skills_enabled: agent.skills_enabled,
    toolExecutionMode: agent.toolExecutionMode ?? 'DIRECT_MCP',
    skillBindings: canonicalizeAgentSkillBindings(agent.skillBindings),
    avatar_preview: agent.avatar?.filepath ?? '',
  };
};

export const processAgentOption = ({
  agent: _agent,
  fileMap,
}: {
  agent?: Agent;
  fileMap?: Record<string, TFile | undefined>;
}): TAgentOption => {
  const isGlobal = _agent?.isPublic ?? false;

  const context_files = _agent?.tool_resources?.context?.file_ids ?? [];
  if (_agent?.tool_resources?.ocr?.file_ids) {
    /** Backwards-compatibility */
    context_files.push(..._agent.tool_resources.ocr.file_ids);
  }

  const agent: TAgentOption = {
    ...(_agent ?? ({} as Agent)),
    label: _agent?.name ?? '',
    value: _agent?.id ?? '',
    icon: isGlobal ? <EarthIcon className="icon-md text-green-400" /> : null,
    context_files: context_files.length > 0 ? ([] as Array<[string, ExtendedFile]>) : undefined,
    knowledge_files: _agent?.tool_resources?.file_search?.file_ids
      ? ([] as Array<[string, ExtendedFile]>)
      : undefined,
    code_files: _agent?.tool_resources?.execute_code?.file_ids
      ? ([] as Array<[string, ExtendedFile]>)
      : undefined,
  };

  if (!fileMap) {
    return agent;
  }

  const handleFile = ({
    file_id,
    tool_resource,
    list,
  }: {
    file_id: string;
    tool_resource: EToolResources;
    list?: Array<[string, ExtendedFile]>;
  }) => {
    const file = fileMap[file_id];
    const source =
      tool_resource === EToolResources.file_search
        ? FileSources.vectordb
        : (file?.source ?? FileSources.local);

    if (file) {
      list?.push([
        file_id,
        {
          file_id: file.file_id,
          type: file.type,
          filepath: file.filepath,
          filename: file.filename,
          width: file.width,
          height: file.height,
          size: file.bytes,
          preview: file.filepath,
          metadata: file.metadata,
          progress: 1,
          source,
        },
      ]);
    } else {
      list?.push([
        file_id,
        {
          file_id,
          type: '',
          filename: '',
          size: 1,
          progress: 1,
          filepath: EModelEndpoint.agents,
          source,
        },
      ]);
    }
  };

  if (agent.context_files && context_files.length > 0) {
    context_files.forEach((file_id) =>
      handleFile({
        file_id,
        list: agent.context_files,
        tool_resource: EToolResources.context,
      }),
    );
  }

  if (agent.knowledge_files && _agent?.tool_resources?.file_search?.file_ids) {
    _agent.tool_resources.file_search.file_ids.forEach((file_id) =>
      handleFile({
        file_id,
        list: agent.knowledge_files,
        tool_resource: EToolResources.file_search,
      }),
    );
  }

  if (agent.code_files && _agent?.tool_resources?.execute_code?.file_ids) {
    _agent.tool_resources.execute_code.file_ids.forEach((file_id) =>
      handleFile({ file_id, list: agent.code_files, tool_resource: EToolResources.execute_code }),
    );
  }

  return agent;
};
