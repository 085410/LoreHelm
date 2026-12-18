import { useMemo } from 'react';
import { PermissionTypes, Permissions } from '@lorehelm/data-provider';
import type { SettingsContextValue } from './types';
import { useHasAccess } from '~/hooks';
import { useAuthContext } from '~/hooks/AuthContext';

export function useSettingsContext(): SettingsContextValue {
  const hasMultiConvo = useHasAccess({
    permissionType: PermissionTypes.MULTI_CONVO,
    permission: Permissions.USE,
  });
  const hasMultiConvoBool = hasMultiConvo === true;
  const canChangePassword = useAuthContext().user?.provider === 'local';

  return useMemo(
    () => ({ hasMultiConvo: hasMultiConvoBool, canChangePassword }),
    [hasMultiConvoBool, canChangePassword],
  );
}
