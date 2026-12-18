import React from 'react';
import { Bot } from 'lucide-react';
import type t from '@lorehelm/data-provider';
import {
  DEFAULT_ENTERPRISE_AGENT_AVATAR,
  DEFAULT_WORKFLOW_AGENT_AVATAR,
  RATE_OFFICIAL_RESOURCE_ICON,
} from '~/constants/rateAssets';
import ResourceAvatar from '~/components/ui/ResourceAvatar';

export type AgentAvatarData = {
  avatar?: t.Agent['avatar'] | null;
  name?: string | null;
  sourceType?: t.Agent['sourceType'];
  workflowRequired?: t.Agent['workflowRequired'];
};

export const getAgentDefaultAvatar = (agent?: AgentAvatarData | null): string => {
  if (agent?.sourceType === 'PLATFORM_MANAGED') return RATE_OFFICIAL_RESOURCE_ICON;
  return agent?.workflowRequired ? DEFAULT_WORKFLOW_AGENT_AVATAR : DEFAULT_ENTERPRISE_AGENT_AVATAR;
};
const retiredDefaults = new Set([
  '/assets/default-enterprise-assistant.png',
  '/assets/agent-presets/bot.svg',
]);
const currentAvatar = (source: string | null | undefined, agent: AgentAvatarData) =>
  !source || retiredDefaults.has(source) ? getAgentDefaultAvatar(agent) : source;

/**
 * Extracts the avatar URL from an agent's avatar property
 * Handles both string and object formats
 */
export const getAgentAvatarUrl = (agent: AgentAvatarData | null | undefined): string | null => {
  if (!agent) return null;
  if (agent?.avatar) {
    if (typeof agent.avatar === 'string') {
      return currentAvatar(agent.avatar, agent);
    }

    if (agent.avatar && typeof agent.avatar === 'object' && 'filepath' in agent.avatar) {
      return currentAvatar(agent.avatar.filepath, agent);
    }
  }

  return getAgentDefaultAvatar(agent);
};

/**
 * Resolves the Agent represented by a message without assuming that
 * `message.model` is always an Agent ID. Persistent Agent responses may carry
 * the underlying model name, while the conversation retains the canonical
 * `agent_id`.
 */
export const resolveMessageAgent = (
  agentsMap: t.TAgentsMap | undefined,
  messageModel?: string | null,
  conversationAgentId?: string | null,
): t.Agent | undefined => {
  if (!agentsMap) {
    return undefined;
  }

  return (
    (messageModel ? agentsMap[messageModel] : undefined) ??
    (conversationAgentId ? agentsMap[conversationAgentId] : undefined)
  );
};

/**
 * Renders an agent avatar with a product fallback for official assistants and
 * the default robot portrait for tenant-managed assistants.
 * Consistent across all agent displays
 */
export const renderAgentAvatar = (
  agent: AgentAvatarData | null | undefined,
  options: {
    size?: 'icon' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
    className?: string;
    showBorder?: boolean;
    showShadow?: boolean;
  } = {},
): React.ReactElement => {
  const { size = 'md', className = '', showBorder = true, showShadow = true } = options;

  const avatarUrl = getAgentAvatarUrl(agent);

  // Size mappings for responsive design
  const sizeClasses = {
    icon: 'h-5 w-5',
    xs: 'h-9 w-9 sm:h-10 sm:w-10',
    sm: 'h-12 w-12 sm:h-14 sm:w-14',
    md: 'h-16 w-16 sm:h-20 sm:w-20 md:h-24 md:w-24',
    lg: 'h-20 w-20 sm:h-24 sm:w-24 md:h-28 md:w-28',
    xl: 'h-24 w-24',
  };

  const iconSizeClasses = {
    icon: 'h-4 w-4',
    xs: 'h-5 w-5',
    sm: 'h-6 w-6 sm:h-7 sm:w-7',
    md: 'h-6 w-6 sm:h-8 sm:w-8 md:h-10 md:w-10',
    lg: 'h-8 w-8 sm:h-10 sm:w-10 md:h-12 md:w-12',
    xl: 'h-10 w-10',
  };

  const borderClasses = showBorder ? 'border-1 border-border-medium' : '';
  const shadowClasses = showShadow ? 'shadow-lg' : '';

  if (avatarUrl) {
    return (
      <ResourceAvatar
        src={avatarUrl}
        fallbackSrc={getAgentDefaultAvatar(agent)}
        alt={`${agent?.name || 'Agent'} avatar`}
        className={`${sizeClasses[size]} ${className} ${shadowClasses} ${borderClasses}`}
      />
    );
  }

  return (
    <div className={`relative flex items-center justify-center ${sizeClasses[size]} ${className}`}>
      <Bot className={`text-text-primary ${iconSizeClasses[size]}`} strokeWidth={1.5} />
    </div>
  );
};

/**
 * Gets the display name for a contact (prioritizes name over email)
 */
export const getContactDisplayName = (agent: t.Agent | null | undefined): string | null => {
  if (!agent) return null;

  const supportName = (agent as any).support_contact?.name;
  const supportEmail = (agent as any).support_contact?.email;
  const authorName = (agent as any).authorName;

  return supportName || authorName || supportEmail || null;
};

// All hardcoded category constants removed - now using database-driven categories
