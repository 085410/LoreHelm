import { AgentCapabilities, ArtifactModes } from '@lorehelm/data-provider';
import type {
  AgentModelParameters,
  AgentSubagentsConfig,
  AgentToolOptions,
  SupportContact,
  AgentProvider,
  GraphEdge,
  Agent,
} from '@lorehelm/data-provider';
import type { OptionWithIcon, ExtendedFile } from './types';

export type AgentQueryResult = { found: true; agent: Agent } | { found: false };

export type TAgentOption = OptionWithIcon &
  Agent & {
    knowledge_files?: Array<[string, ExtendedFile]>;
    context_files?: Array<[string, ExtendedFile]>;
    code_files?: Array<[string, ExtendedFile]>;
    _id?: string;
  };

export type TAgentCapabilities = {
  [AgentCapabilities.web_search]: boolean;
  [AgentCapabilities.file_search]: boolean;
  [AgentCapabilities.execute_code]: boolean;
  [AgentCapabilities.end_after_tools]?: boolean;
  [AgentCapabilities.hide_sequential_outputs]?: boolean;
};

export type AgentForm = {
  agent?: TAgentOption;
  id: string;
  configVersion?: number;
  name: string | null;
  description: string | null;
  instructions: string | null;
  ontologySourceIds?: string[];
  greeting?: string;
  conversation_starters?: string[];
  model: string | null;
  model_parameters: AgentModelParameters;
  tools?: string[];
  /** Per-tool configuration options (deferred loading, allowed callers, etc.) */
  tool_options?: AgentToolOptions;
  skills?: string[];
  skills_enabled?: boolean;
  toolExecutionMode?: 'DIRECT_MCP' | 'SKILL_DERIVED';
  skillBindings?: Array<{ skillId: string; revisionId?: string }>;
  provider?: AgentProvider | OptionWithIcon;
  /** @deprecated Use edges instead */
  agent_ids?: string[];
  edges?: GraphEdge[];
  subagents?: AgentSubagentsConfig;
  [AgentCapabilities.artifacts]?: ArtifactModes | string;
  recursion_limit?: number;
  support_contact?: SupportContact;
  category: string;
  // Avatar management fields
  avatar_file?: File | null;
  avatar_preview?: string | null;
  avatar_action?: 'upload' | 'reset' | null;
} & TAgentCapabilities;
