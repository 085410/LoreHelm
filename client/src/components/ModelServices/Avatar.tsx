import type { TModelService } from '@lorehelm/data-provider';
import ResourceAvatar from '~/components/ui/ResourceAvatar';
import { DEFAULT_ENTERPRISE_AGENT_AVATAR } from '~/constants/rateAssets';
import { getModelServiceProviderMeta, getSafeProviderIconUrl } from '~/utils/modelServiceProvider';
import { cn } from '~/utils';

export default function ProviderAvatar({
  providerId,
  iconURL,
  className,
}: Pick<TModelService, 'providerId' | 'iconURL'> & { className?: string }) {
  const source = getSafeProviderIconUrl(iconURL) ?? getModelServiceProviderMeta(providerId)?.logo;
  return (
    <span
      aria-hidden="true"
      data-provider-logo={providerId}
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-secondary p-1',
        className,
      )}
    >
      <ResourceAvatar
        src={source}
        fallbackSrc={DEFAULT_ENTERPRISE_AGENT_AVATAR}
        alt=""
        className="size-full"
        shape="rounded"
        fit="contain"
      />
    </span>
  );
}
