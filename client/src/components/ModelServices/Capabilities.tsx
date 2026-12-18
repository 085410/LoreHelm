import { modelCapabilityKeys } from '@lorehelm/data-provider';
import { TooltipAnchor } from '@lorehelm/client';
import type { TModelMetadata } from '@lorehelm/data-provider';
import { cn } from '~/utils';
import {
  capabilityLabels,
  capabilityIcons,
  capabilityColors,
  metadataSourceLabels,
} from './metadata';
import useModelServiceLocalize from './localize';
import './Capabilities.css';

export {
  capabilityLabels,
  capabilityIcons,
  capabilityColors,
  metadataSourceLabels,
} from './metadata';

export default function ModelCapabilities({ metadata }: { metadata?: TModelMetadata }) {
  const localize = useModelServiceLocalize();
  const keys = modelCapabilityKeys.filter((key) => metadata?.capabilities[key]?.supported === true);
  if (!keys.length) return null;
  return (
    <span
      className="flex flex-wrap items-center gap-1.5"
      aria-label={localize('com_ui_model_capabilities')}
    >
      {keys.map((key) => {
        const feature = metadata!.capabilities[key]!;
        const Icon = capabilityIcons[key];
        const label = `${localize(capabilityLabels[key])} · ${localize(
          metadataSourceLabels[feature.source],
        )}`;
        return (
          <TooltipAnchor
            key={key}
            role="img"
            tabIndex={0}
            render={<span />}
            description={label}
            tooltipClassName="model-service-tooltip"
            aria-label={label}
            data-capability={key}
            data-support="supported"
            className={cn(
              'inline-flex h-7 min-w-8 cursor-default items-center justify-center rounded-full px-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary',
              capabilityColors[key],
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
          </TooltipAnchor>
        );
      })}
    </span>
  );
}
