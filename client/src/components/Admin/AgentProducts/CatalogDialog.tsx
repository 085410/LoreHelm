import { useState } from 'react';
import { FileSources, agentAvatarPresetPath } from '@lorehelm/data-provider';
import type { TAgentServiceCatalog, TAgentServiceCatalogInput } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import RateWeaveEditor from '~/components/Agents/Center/RateWeaveEditor';
import WorkbenchShell from '~/components/Agents/Center/WorkbenchShell';
import Modes from '~/components/Agents/Center/Modes';
import CreateWorkflow from '~/components/BusinessSkills/Workflows/Create';

export default function CatalogDialog({
  open,
  catalog,
  busy,
  resumeRateWeave = false,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  catalog?: TAgentServiceCatalog | null;
  busy: boolean;
  resumeRateWeave?: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: TAgentServiceCatalogInput) => Promise<void>;
}) {
  const localize = useLocalize();
  const [mode, setMode] = useState<'rateweave' | 'workflow' | undefined>(
    resumeRateWeave ? 'rateweave' : undefined,
  );
  const close = () => onOpenChange(false);
  if (!open) return null;
  const currentMode = catalog?.orchestrationMode ?? (catalog ? 'rateweave' : mode);
  if (!currentMode)
    return (
      <WorkbenchShell
        compact
        title={localize('com_ui_agent_catalog_form_title')}
        status={localize('com_ui_agent_official_creation_help')}
        onClose={close}
      >
        <Modes onSelect={setMode} />
      </WorkbenchShell>
    );
  if (currentMode === 'workflow')
    return (
      <CreateWorkflow
        onClose={close}
        initial={catalog ?? undefined}
        onCreate={async ({ name, description, avatar }) => {
          let icon = catalog?.icon;
          if (avatar.kind === 'upload') icon = avatar.filepath;
          if (avatar.kind === 'preset') icon = agentAvatarPresetPath(avatar.key);
          await onSubmit({
            name,
            description,
            orchestrationMode: 'workflow',
            instructions: '',
            modelRequirement: { provider: '', model: '' },
            icon,
          });
        }}
      />
    );
  return (
    <RateWeaveEditor
      initial={
        catalog
          ? {
              name: catalog.name,
              description: catalog.description,
              greeting: catalog.greeting,
              instructions: catalog.instructions,
              provider: catalog.modelRequirement.provider,
              model: catalog.modelRequirement.model,
              skillBindings: catalog.skillBindings,
              builtinTools: catalog.builtinTools,
              avatar: catalog.icon
                ? { filepath: catalog.icon, source: FileSources.local }
                : undefined,
            }
          : undefined
      }
      official={{
        catalogId: catalog?._id,
        busy,
        onClose: close,
        onSave: async (value) => {
          await onSubmit({
            name: value.name ?? '',
            description: value.description ?? '',
            greeting: value.greeting ?? '',
            instructions: value.instructions ?? '',
            orchestrationMode: 'rateweave',
            modelRequirement: { provider: value.provider ?? '', model: value.model ?? '' },
            icon: value.avatar?.filepath ?? catalog?.icon ?? '/assets/agent-presets/rateweave.png',
            skillBindings: value.skillBindings,
            builtinTools: value.builtinTools,
            toolExecutionMode: catalog?.toolExecutionMode ?? 'SKILL_DERIVED',
            mcpDependencies: catalog?.mcpDependencies ?? [],
          });
        },
      }}
    />
  );
}
