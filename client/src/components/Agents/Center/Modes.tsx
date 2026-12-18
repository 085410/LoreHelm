import { ArrowUpRight, Bot, Workflow } from 'lucide-react';
import { WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import ResourceAvatar from '~/components/ui/ResourceAvatar';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';

export default function Modes({
  onSelect,
}: {
  onSelect: (mode: 'rateweave' | 'workflow') => void;
}) {
  const localize = useLocalize();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {(
        [
          ['rateweave', Bot, 'com_ui_agent_mode_rateweave', 'com_ui_agent_rateweave_description'],
          ['workflow', Workflow, 'com_ui_agent_mode_workflow', 'com_ui_agent_workflow_description'],
        ] as const
      ).map(([value, Icon, title, description]) => (
        <button
          key={value}
          type="button"
          className="rate-mode-card resource-card-surface relative isolate overflow-hidden"
          onClick={() => onSelect(value)}
        >
          <ResourceCardBackdrop avatar={`/assets/agent-presets/${value}.png`} />
          <div className="rate-mode-portrait relative z-10">
            <ResourceAvatar
              src={`/assets/agent-presets/${value}.png`}
              alt=""
              className="size-28"
              loading="eager"
            />
          </div>
          <span className="rate-mode-copy relative z-10">
            <span className="rate-mode-title">
              <span className="rate-feature-icon rate-tone-blue">
                <Icon className="size-5" />
              </span>
              <strong>{localize(title)}</strong>
              <ArrowUpRight className="ml-auto size-5" />
            </span>
            <span className="text-sm leading-6 text-text-secondary">
              {localize(
                value === 'workflow' && WORKFLOW_MAINTENANCE
                  ? 'com_ui_workflow_maintenance'
                  : description,
              )}
            </span>
            <span className="rate-mode-chip">
              {localize(
                value === 'rateweave' ? 'com_ui_brand_weave_chip' : 'com_ui_brand_flow_chip',
              )}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
