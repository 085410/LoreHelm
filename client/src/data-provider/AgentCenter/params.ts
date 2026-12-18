import { PermissionBits } from '@lorehelm/data-provider';
import type { AgentListParams } from '@lorehelm/data-provider';

export const myAssistantsListParams: AgentListParams = {
  limit: 100,
  requiredPermission: PermissionBits.VIEW,
};
