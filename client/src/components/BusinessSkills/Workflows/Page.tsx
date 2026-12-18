import { Permissions, PermissionTypes } from '@lorehelm/data-provider';
import { useHasAccess, useLocalize } from '~/hooks';
import View from './View';
import Catalog, { Shared } from './Catalog';
import { useSearchParams } from 'react-router-dom';
import Application from './Application';

export default function Page() {
  const localize = useLocalize();
  const [params] = useSearchParams();
  const canUse = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });
  if (!canUse) return <p className="p-8">{localize('com_ui_access_denied')}</p>;
  if (params.has('assistantId') && !params.has('workflowId'))
    return <Application key={params.get('assistantId')} assistantId={params.get('assistantId')!} />;
  if (params.has('sourceAssistantId')) return <Shared />;
  if (params.has('workflowId')) return <View scope="TENANT" />;
  return <Catalog />;
}
