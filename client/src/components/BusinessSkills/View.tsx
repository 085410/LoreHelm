import { useSearchParams } from 'react-router-dom';
import { Spinner } from '@lorehelm/client';
import { Permissions, PermissionTypes } from '@lorehelm/data-provider';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { useBusinessSkillManagementQuery } from '~/data-provider';
import BusinessCapabilitiesView from './BusinessCapabilitiesView';
import BusinessSkillsView from './BusinessSkillsView';
import WorkflowsView from './Workflows/View';
import { useHasAccess, useLocalize } from '~/hooks';

export default function BusinessSkillsPage() {
  const [params] = useSearchParams();
  const localize = useLocalize();
  const canUseAgents = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });
  const canCreateAgents = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.CREATE,
  });
  const management = useBusinessSkillManagementQuery();
  const canManagePlatform = Boolean(management.data?.platform);
  const scope = params.get('scope') === 'PLATFORM' ? 'PLATFORM' : 'TENANT';
  const capabilities = params.get('tab') === 'capabilities';
  const canManageScope = scope === 'PLATFORM' ? canManagePlatform : canUseAgents;

  if (params.get('tab') === 'workflows') {
    if (canUseAgents) return <WorkflowsView scope={canManagePlatform ? scope : 'TENANT'} />;
    return (
      <WorkspaceBackground className="lorehelm-workspace-background flex h-full items-center justify-center">
        {localize('com_ui_access_denied')}
      </WorkspaceBackground>
    );
  }
  if (management.isLoading) return <Spinner className="mx-auto my-20 size-8" />;
  if (!canManageScope) {
    return (
      <WorkspaceBackground className="lorehelm-workspace-background flex h-full items-center justify-center">
        {localize('com_ui_business_skills_forbidden')}
      </WorkspaceBackground>
    );
  }
  if (capabilities) {
    return (
      <BusinessCapabilitiesView
        key={scope}
        scope={scope}
        canManagePlatform={canManagePlatform}
        canManageTenant={canUseAgents && canCreateAgents}
      />
    );
  }
  return <BusinessSkillsView key={scope} scope={scope} />;
}
