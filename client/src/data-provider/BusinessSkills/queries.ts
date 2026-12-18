import { useQuery } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { recoverableRead } from '~/utils/errors';
import { useBusinessSkillScope } from './scope';

export const useBusinessSkillManagementQuery = () => {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.businessSkillManagement, user?.tenantId, user?.id],
    () => dataService.getBusinessSkillManagement(),
    {
      ...recoverableRead,
      enabled: Boolean(user?.id),
    },
  );
};

export const useBusinessSkillsQuery = (options?: {
  bindableOnly?: boolean;
  enabled?: boolean;
  scope?: 'PLATFORM' | 'TENANT';
  role?: 'DATA_ACCESS' | 'ANALYSIS';
}) => {
  const { user } = useAuthContext();
  return useQuery(
    [
      QueryKeys.businessSkills,
      options?.scope,
      user?.tenantId,
      user?.id,
      options?.bindableOnly,
      options?.role,
    ],
    () => dataService.listBusinessSkills(options?.bindableOnly, options?.scope, options?.role),
    { ...recoverableRead, enabled: Boolean(user?.id) && (options?.enabled ?? true) },
  );
};

export const useBusinessSkillBindingSummariesQuery = (
  ids: string[],
  scope: 'PLATFORM' | 'TENANT',
  enabled = true,
) => {
  const { user } = useAuthContext();
  const normalizedIds = [...new Set(ids)].sort();
  return useQuery(
    [QueryKeys.businessSkillBindings, scope, user?.tenantId, user?.id, normalizedIds],
    () => dataService.listBusinessSkillBindingSummaries(normalizedIds, scope),
    { ...recoverableRead, enabled: Boolean(user?.id) && enabled && normalizedIds.length > 0 },
  );
};

export const useBusinessSkillQuery = (id?: string, scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const routeScope = useBusinessSkillScope();
  const scope = scopeOverride ?? routeScope;
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.businessSkill, id, scope, user?.tenantId, user?.id],
    () => dataService.getBusinessSkill(id!, scope),
    {
      ...recoverableRead,
      enabled: Boolean(user?.id && id),
    },
  );
};

export const useBusinessSkillCapabilitiesQuery = (
  enabled = true,
  scope?: 'PLATFORM' | 'TENANT',
  includeDisabled = false,
  forPlan = false,
) => {
  const { user } = useAuthContext();
  return useQuery(
    [
      QueryKeys.businessSkillCapabilities,
      scope,
      includeDisabled,
      forPlan,
      user?.tenantId,
      user?.id,
    ],
    () => dataService.listBusinessSkillCapabilities(scope, includeDisabled, forPlan),
    { retry: false, enabled },
  );
};

export const useBusinessSkillCapabilityMappingsQuery = (
  capabilityKey: string | undefined,
  scope: 'PLATFORM' | 'TENANT',
) => {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.businessSkillCapabilityMappings, scope, capabilityKey, user?.tenantId, user?.id],
    () => dataService.listBusinessSkillCapabilityMappings(capabilityKey!, scope),
    { retry: false, enabled: Boolean(capabilityKey) },
  );
};

export const useBusinessSkillCapabilityUsageQuery = (
  capabilityId: string | undefined,
  scope: 'PLATFORM' | 'TENANT',
) => {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.businessSkillCapabilities, scope, capabilityId, 'usage', user?.tenantId, user?.id],
    () => dataService.getBusinessSkillCapabilityUsage(capabilityId!, scope),
    { retry: false, enabled: Boolean(capabilityId) },
  );
};

export const useBusinessSkillCapabilityToolsQuery = (
  scope: 'PLATFORM' | 'TENANT',
  enabled = true,
) => {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.businessSkillCapabilityTools, scope, user?.tenantId, user?.id],
    () => dataService.listBusinessSkillCapabilityTools(scope),
    { retry: false, enabled },
  );
};

export const useBusinessSkillContextDimensionsQuery = (
  scopeKey: string,
  enabled = true,
  scopeOverride?: 'PLATFORM' | 'TENANT',
  forPlan = false,
) => {
  const routeScope = useBusinessSkillScope();
  const scope = scopeOverride ?? routeScope;
  return useQuery(
    [QueryKeys.businessSkillContextDimensions, scopeKey, forPlan],
    () => dataService.listBusinessSkillContextDimensions(scope, forPlan),
    { retry: false, enabled },
  );
};
