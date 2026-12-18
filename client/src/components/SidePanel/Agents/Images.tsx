import { FileSources } from '@lorehelm/data-provider';
import { DEFAULT_ENTERPRISE_AGENT_AVATAR } from '~/constants/rateAssets';
import { getAgentAvatarUrl } from '~/utils/agents';
import ResourceAvatar from '~/components/ui/ResourceAvatar';

export const AgentAvatarRender = ({ url }: { url?: string }) => {
  return (
    <ResourceAvatar
      src={getAgentAvatarUrl({ avatar: { filepath: url ?? '', source: FileSources.local } })}
      fallbackSrc={DEFAULT_ENTERPRISE_AGENT_AVATAR}
      alt=""
      className="size-20 border border-border-light bg-surface-primary shadow-sm"
      loading="eager"
    />
  );
};
