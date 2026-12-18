import { useEffect, useMemo, useState } from 'react';
import { Button, Spinner, useToastContext } from '@lorehelm/client';
import { PrincipalType, SystemRoles } from '@lorehelm/data-provider';
import type {
  TMCPPermissionPrincipal,
  TMCPPermissionServer,
  TMCPPermissionTool,
} from '@lorehelm/data-provider';
import {
  useMCPPermissionStateQuery,
  useMCPPermissionMembersQuery,
  useUpdateMCPPermissionMutation,
  useUpdateMCPPermissionLabelMembersMutation,
} from '~/data-provider';
import MCPToolAccordionItem from '~/components/Agents/MCPToolAccordionItem';
import { getMCPDisplayName } from '~/components/MCP/display';
import RoleLabelGrantPicker, {
  useRoleLabelName,
  useRoleLabelText,
} from '~/components/Admin/RoleLabels/GrantPicker';
import type { RoleLabelGrantTarget } from '~/components/Admin/RoleLabels/GrantPicker';
import { useLocalize } from '~/hooks';
import { useAuthContext } from '~/hooks/AuthContext';
import { hasBlockingReadError } from '~/utils/errors';
import './editor.css';

function getApiError(error: unknown, fallback: string): string {
  const responseError = (error as { response?: { data?: { error?: unknown } } })?.response?.data
    ?.error;
  return typeof responseError === 'string' ? responseError : fallback;
}

type EditorProps = {
  serverId: string;
  server?: TMCPPermissionServer;
  showServerHeader?: boolean;
};

export default function MCPPermissionEditor(props: EditorProps) {
  const { user } = useAuthContext();
  return <Editor key={`${user?.tenantId}:${user?.id}:${props.serverId}`} {...props} />;
}

const permissionSources = {
  DIRECT: 'com_ui_mcp_grant_direct',
  INHERITED: 'com_ui_mcp_grant_inherited',
  OWNER: 'com_ui_mcp_grant_owner',
} as const;

function Editor({ serverId, server, showServerHeader = true }: EditorProps) {
  const localize = useLocalize();
  const membersQuery = useMCPPermissionMembersQuery(serverId);
  const { showToast } = useToastContext();
  const t = useRoleLabelText();
  const roleLabelName = useRoleLabelName();
  const [principal, setPrincipal] = useState<TMCPPermissionPrincipal | null>(null);
  const [targetName, setTargetName] = useState('');
  const [bulkTarget, setBulkTarget] = useState<Extract<
    RoleLabelGrantTarget,
    { type: 'members' }
  > | null>(null);
  const principalType = principal?.principalType;
  const stateQuery = useMCPPermissionStateQuery(serverId, principal);
  const updatePermissions = useUpdateMCPPermissionMutation();
  const updateMembers = useUpdateMCPPermissionLabelMembersMutation();
  const isSaving = updatePermissions.isLoading || updateMembers.isLoading;
  const [serverAllowed, setServerAllowed] = useState(false);
  const [tools, setTools] = useState<TMCPPermissionTool[]>([]);
  // Keep inherited USER access active until the direct server draft is changed.
  // Once it diverges from the persisted direct grant, the draft checkbox is authoritative.
  const serverAccessEffectiveInDraft =
    serverAllowed ||
    stateQuery.data?.serverLabelAllowed === true ||
    (principalType === PrincipalType.USER &&
      (stateQuery.data?.serverRoleAllowed ||
        (stateQuery.data?.serverAllowed === serverAllowed &&
          stateQuery.data?.serverEffectiveAllowed === true)));
  const toolSelectionDisabled =
    !serverAccessEffectiveInDraft || stateQuery.data?.discoveryStatus !== 'ready' || isSaving;
  const selectedToolCount = tools.reduce((count, tool) => count + Number(tool.allowed), 0);
  const allToolsSelected = tools.length > 0 && selectedToolCount === tools.length;
  const someToolsSelected = selectedToolCount > 0 && !allToolsSelected;
  const hasInheritedRoleAccess =
    stateQuery.data?.serverRoleAllowed === true ||
    stateQuery.data?.serverLabelAllowed === true ||
    stateQuery.data?.tools.some(({ roleAllowed, labelAllowed }) => roleAllowed || labelAllowed) ===
      true;
  let inheritedRoleLabel = stateQuery.data?.inheritedRole;
  if (inheritedRoleLabel === SystemRoles.ADMIN) {
    inheritedRoleLabel = localize('com_ui_account_role_admin');
  } else if (inheritedRoleLabel === SystemRoles.USER) {
    inheritedRoleLabel = localize('com_ui_account_role_user');
  }

  useEffect(() => {
    if (
      !principal ||
      !stateQuery.data ||
      stateQuery.data.principal.principalType !== principal.principalType ||
      stateQuery.data.principal.principalId !== principal.principalId
    ) {
      setServerAllowed(false);
      setTools([]);
      return;
    }
    setServerAllowed(bulkTarget ? true : stateQuery.data.serverAllowed);
    setTools(
      bulkTarget
        ? stateQuery.data.tools.map((tool) => ({ ...tool, allowed: false }))
        : stateQuery.data.tools,
    );
  }, [bulkTarget, principal, stateQuery.data]);

  const renderEffectivePermission = (
    {
      directAllowed,
      effectiveAllowed,
      roleAllowed,
      labelAllowed,
    }: {
      directAllowed: boolean;
      effectiveAllowed: boolean;
      roleAllowed?: boolean;
      labelAllowed?: boolean;
    },
    inline = false,
    muted = false,
  ) => {
    const sources: string[] = [];
    if (directAllowed) {
      sources.push(
        principalType === PrincipalType.GROUP
          ? t('com_ui_role_label_direct_grant', '角色标签授权')
          : localize('com_ui_mcp_source_direct_user'),
      );
    }
    if (roleAllowed && inheritedRoleLabel) {
      sources.push(localize('com_ui_mcp_source_role', { 0: inheritedRoleLabel }));
    }
    const labelPath =
      stateQuery.data?.inheritedLabels ??
      (stateQuery.data?.inheritedLabel ? [stateQuery.data.inheritedLabel] : []);
    if (labelAllowed && labelPath.length) {
      sources.push(
        t('com_ui_role_label_inherited_path', '通过角色标签继承 · {{0}}', {
          0: labelPath.map(roleLabelName).join(' / '),
        }),
      );
    }
    if (!sources.length && effectiveAllowed) sources.push(localize('com_ui_mcp_source_inherited'));

    return (
      <div
        className={`mt-3 grid gap-1 text-xs ${muted ? 'text-text-secondary opacity-50' : 'text-text-secondary'} ${
          inline ? 'sm:grid-cols-2 sm:gap-4' : ''
        }`}
      >
        <div>
          <span>{localize('com_ui_mcp_effective_permission')}: </span>
          <span
            className={
              effectiveAllowed && !muted ? 'text-green-700 dark:text-green-400' : undefined
            }
          >
            {effectiveAllowed
              ? localize('com_ui_mcp_authorized')
              : localize('com_ui_mcp_not_authorized')}
          </span>
        </div>
        <div className={inline ? 'sm:text-right' : undefined}>
          <span>{localize('com_ui_mcp_permission_source')}: </span>
          <span>{sources.join(' · ') || localize('com_ui_mcp_source_none')}</span>
        </div>
      </div>
    );
  };

  const choosePrincipal = (next: TMCPPermissionPrincipal, name: string) => {
    setBulkTarget(null);
    setTargetName(name);
    setPrincipal(next);
  };

  const chooseTarget = (target: RoleLabelGrantTarget) => {
    if (target.type === 'label') {
      choosePrincipal(
        { principalType: PrincipalType.GROUP, principalId: target.label.id },
        roleLabelName(target.label),
      );
    } else if (target.members.length === 1) {
      const [member] = target.members;
      choosePrincipal({ principalType: PrincipalType.USER, principalId: member.id }, member.name);
    } else {
      setBulkTarget(target);
      setTargetName(
        t('com_ui_role_label_bulk_grant', '授权给 {{0}} 个账号', {
          0: String(target.members.length),
        }),
      );
      setPrincipal({ principalType: PrincipalType.GROUP, principalId: target.label.id });
    }
  };

  const savePermissions = async () => {
    if (!principal || !stateQuery.data || stateQuery.isError) {
      return;
    }
    try {
      const configuredTools = tools.map(({ name, allowed }) => ({ name, allowed }));
      if (bulkTarget) {
        await updateMembers.mutateAsync({
          serverId,
          payload: {
            labelId: bulkTarget.label.id,
            userIds: bulkTarget.members.map(({ id }) => id),
            serverAllowed,
            tools: configuredTools,
          },
        });
        setBulkTarget(null);
        setPrincipal(null);
      } else {
        await updatePermissions.mutateAsync({
          serverId,
          payload: { ...principal, serverAllowed, tools: configuredTools },
        });
      }
      showToast({ status: 'success', message: localize('com_ui_mcp_permissions_saved') });
    } catch (error) {
      showToast({
        status: 'error',
        message: getApiError(error, localize('com_ui_mcp_permissions_save_error')),
      });
    }
  };

  const setToolAllowed = (toolName: string, allowed: boolean) => {
    if (toolSelectionDisabled) {
      return;
    }
    setTools((current) =>
      current.map((tool) => (tool.name === toolName ? { ...tool, allowed } : tool)),
    );
  };

  const setAllToolsAllowed = (allowed: boolean) => {
    if (toolSelectionDisabled) {
      return;
    }
    setTools((current) => current.map((tool) => ({ ...tool, allowed })));
  };

  const serverToolsByName = useMemo(
    () => new Map((server?.tools ?? []).map((tool) => [tool.name, tool])),
    [server?.tools],
  );

  return (
    <section className="mcp-permission-editor min-w-0">
      {showServerHeader && server ? (
        <div className="mb-6">
          <h2 className="text-xl font-semibold">
            {getMCPDisplayName(server, localize('com_ui_mcp_service_information_unavailable'))}
          </h2>
          {server.description ? (
            <p className="mt-1 text-sm text-text-secondary">{server.description}</p>
          ) : null}
        </div>
      ) : null}

      <div className="mcp-permission-workspace">
        <section
          className="mcp-permission-members min-w-0 space-y-4 rounded-2xl border border-border-light bg-surface-primary p-3 text-sm sm:p-4"
          aria-label={t('com_ui_mcp_authorized_regular_members', '已授权的普通成员')}
        >
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">
              {t('com_ui_mcp_authorized_regular_members', '已授权的普通成员')}
            </h3>
            {membersQuery.isLoading && (
              <div role="status" aria-label={localize('com_ui_loading')}>
                <Spinner className="size-5" />
              </div>
            )}
            {membersQuery.isError && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-sm text-text-secondary"
              >
                {localize('com_ui_mcp_members_error')}
                <Button variant="outline" size="sm" onClick={() => membersQuery.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {membersQuery.isSuccess && membersQuery.data.members.length === 0 && (
              <p className="text-sm text-text-secondary">
                {t('com_ui_mcp_regular_members_empty', '暂无已授权的普通成员。')}
              </p>
            )}
            {membersQuery.isSuccess && membersQuery.data.members.length > 0 && (
              <ul className="max-h-64 divide-y divide-border-light overflow-y-auto rounded-xl border border-border-light">
                {membersQuery.data.members.map((member) => (
                  <li key={member.id}>
                    <button
                      type="button"
                      className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-surface-secondary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--rate-accent)]"
                      onClick={() =>
                        choosePrincipal(
                          { principalType: PrincipalType.USER, principalId: member.id },
                          member.name ?? localize('com_ui_unknown'),
                        )
                      }
                    >
                      <span className="break-words font-medium">
                        {member.name ?? localize('com_ui_unknown')}
                      </span>
                      <span className="text-xs text-text-secondary">
                        {localize('com_ui_mcp_member_service_allowed')}
                      </span>
                      <span className="text-xs text-text-secondary">
                        {member.allowedTools === null
                          ? localize('com_ui_mcp_tool_count_unverified')
                          : localize('com_ui_mcp_member_tool_count', {
                              0: String(member.allowedTools),
                              1: String(membersQuery.data.toolCount),
                            })}
                      </span>
                      <span className="text-xs text-text-secondary">
                        {member.sources
                          .map((source) => localize(permissionSources[source]))
                          .join(' · ')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {Boolean(membersQuery.data?.authorizedLabels?.length) && (
            <div className="space-y-2 border-t border-border-light pt-4">
              <h3 className="text-sm font-semibold">
                {t('com_ui_role_label_configured', '已授权角色标签')}
              </h3>
              <div className="flex flex-wrap gap-2">
                {membersQuery.data?.authorizedLabels?.map((label) => (
                  <Button
                    key={label.id}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => chooseTarget({ type: 'label', label })}
                  >
                    {roleLabelName(label)}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </section>
        <RoleLabelGrantPicker
          contained
          onChoose={chooseTarget}
          onScopeChange={() => {
            setPrincipal(null);
            setBulkTarget(null);
            setTargetName('');
          }}
          disabled={isSaving}
        />
      </div>

      {principal && stateQuery.isLoading ? (
        <div className="flex justify-center py-16">
          <Spinner className="size-7" />
        </div>
      ) : null}
      {principal && stateQuery.isError ? (
        <div className="mt-6 space-y-3">
          <p className="text-sm text-text-secondary" role="alert">
            {localize('com_ui_mcp_permission_state_error')}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={stateQuery.isFetching}
            onClick={() => stateQuery.refetch()}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      ) : null}
      {principal && stateQuery.data && !hasBlockingReadError(stateQuery) ? (
        <div className="mt-6 space-y-6">
          {targetName && <h3 className="break-words font-semibold">{targetName}</h3>}
          {bulkTarget && (
            <p className="text-sm text-text-secondary">
              {t(
                'com_ui_role_label_bulk_grant_help',
                '选中的权限会添加给这些账号，保留它们已有的授权。',
              )}
            </p>
          )}
          {hasInheritedRoleAccess ? (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
              {localize('com_ui_mcp_inherited_grant_notice')}
            </div>
          ) : null}
          <div
            data-testid="mcp-server-permission"
            className="rounded-lg border border-border-light p-4"
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="font-medium">{localize('com_ui_mcp_server_access')}</div>
                <div className="mt-1 text-xs text-text-secondary">
                  {localize('com_ui_mcp_server_access_description')}
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={serverAllowed}
                  disabled={Boolean(bulkTarget)}
                  onChange={(event) => setServerAllowed(event.target.checked)}
                  aria-label={
                    principalType === PrincipalType.USER
                      ? localize('com_ui_mcp_direct_user_grant')
                      : t('com_ui_role_label_direct_grant', '角色标签授权')
                  }
                  className="lorehelm-accent-checkbox h-4 w-4"
                />
                <span className="font-medium">{localize('com_ui_mcp_allow_use')}</span>
              </label>
            </div>
            {stateQuery.data && !bulkTarget
              ? renderEffectivePermission(
                  {
                    directAllowed: stateQuery.data.serverAllowed,
                    effectiveAllowed: stateQuery.data.serverEffectiveAllowed,
                    roleAllowed: stateQuery.data.serverRoleAllowed,
                    labelAllowed: stateQuery.data.serverLabelAllowed,
                  },
                  true,
                )
              : null}
          </div>

          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3
                className={`font-semibold ${serverAccessEffectiveInDraft ? '' : 'text-text-secondary opacity-50'}`}
              >
                {localize('com_ui_tools')}
              </h3>
              <div className="flex flex-wrap items-center justify-end gap-3">
                {!serverAccessEffectiveInDraft ? (
                  <span className="text-xs text-text-destructive">
                    {localize('com_ui_mcp_server_access_required')}
                  </span>
                ) : null}
                {stateQuery.data?.discoveryStatus === 'ready' && tools.length > 0 ? (
                  <>
                    <span className="text-xs tabular-nums text-text-secondary">
                      {localize('com_ui_agent_mcp_selected_tool_count', {
                        0: `${selectedToolCount} / ${tools.length}`,
                      })}
                    </span>
                    <label
                      className={`flex items-center gap-2 rounded-lg border border-border-light bg-surface-primary px-3 py-1.5 text-sm ${toolSelectionDisabled ? 'cursor-not-allowed text-text-secondary opacity-50' : 'cursor-pointer text-text-primary'}`}
                    >
                      <input
                        type="checkbox"
                        ref={(checkbox) => {
                          if (checkbox) checkbox.indeterminate = someToolsSelected;
                        }}
                        checked={allToolsSelected}
                        aria-checked={someToolsSelected ? 'mixed' : allToolsSelected}
                        aria-label={localize(
                          allToolsSelected ? 'com_ui_deselect_all' : 'com_ui_select_all',
                        )}
                        disabled={toolSelectionDisabled}
                        onChange={(event) => setAllToolsAllowed(event.target.checked)}
                        className="lorehelm-accent-checkbox size-4 shrink-0 disabled:cursor-not-allowed"
                      />
                      {localize(allToolsSelected ? 'com_ui_deselect_all' : 'com_ui_select_all')}
                    </label>
                  </>
                ) : null}
              </div>
            </div>
            {stateQuery.data?.discoveryStatus === 'unavailable' ? (
              <div className="rounded-lg border border-border-light px-4 py-8 text-center text-sm text-text-secondary">
                {localize('com_ui_mcp_tools_unavailable')}
              </div>
            ) : (
              <div
                data-testid="mcp-tool-permission-list"
                className={`space-y-2 rounded-lg border p-2 ${serverAccessEffectiveInDraft ? 'border-transparent bg-transparent' : 'bg-surface-tertiary/60 border-border-light/60'}`}
              >
                {tools.map((tool) => (
                  <MCPToolAccordionItem
                    key={tool.name}
                    testId={`mcp-tool-${tool.name}`}
                    tool={{
                      name: tool.name,
                      description:
                        tool.description ?? serverToolsByName.get(tool.name)?.description,
                      inputSchema: serverToolsByName.get(tool.name)?.inputSchema,
                    }}
                    checked={tool.allowed}
                    onCheckedChange={(allowed) => setToolAllowed(tool.name, allowed)}
                    muted={!serverAccessEffectiveInDraft}
                    control={
                      <label
                        className={`flex max-w-44 shrink-0 items-center gap-2 text-sm ${serverAccessEffectiveInDraft ? 'cursor-pointer text-text-primary' : 'cursor-not-allowed text-text-secondary'}`}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={tool.allowed}
                          disabled={toolSelectionDisabled}
                          onChange={(event) => setToolAllowed(tool.name, event.target.checked)}
                          aria-label={`${tool.name} ${
                            principalType === PrincipalType.USER
                              ? localize('com_ui_mcp_direct_user_grant')
                              : t('com_ui_role_label_direct_grant', '角色标签授权')
                          }`}
                          className="lorehelm-accent-checkbox h-4 w-4 shrink-0 disabled:cursor-not-allowed disabled:opacity-60"
                        />
                        <span className="grid min-w-0 gap-0.5">
                          <span
                            className={`text-xs text-text-secondary ${serverAccessEffectiveInDraft ? '' : 'opacity-50'}`}
                          >
                            {principalType === PrincipalType.USER
                              ? localize('com_ui_mcp_direct_user_grant')
                              : t('com_ui_role_label_direct_grant', '角色标签授权')}
                          </span>
                          <span
                            className={`font-medium ${serverAccessEffectiveInDraft ? '' : 'text-text-secondary opacity-50'}`}
                          >
                            {tool.allowed
                              ? localize('com_ui_mcp_authorized')
                              : localize('com_ui_mcp_not_authorized')}
                          </span>
                        </span>
                      </label>
                    }
                    metadata={
                      principalType === PrincipalType.USER || tool.labelAllowed
                        ? renderEffectivePermission(
                            {
                              directAllowed:
                                stateQuery.data?.tools.find(({ name }) => name === tool.name)
                                  ?.allowed ?? false,
                              effectiveAllowed: tool.effectiveAllowed,
                              roleAllowed: tool.roleAllowed,
                              labelAllowed: tool.labelAllowed,
                            },
                            true,
                            !serverAccessEffectiveInDraft,
                          )
                        : null
                    }
                  />
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              variant="submit"
              onClick={savePermissions}
              disabled={isSaving || stateQuery.isError}
            >
              {isSaving ? <Spinner className="size-4" /> : localize('com_ui_save_changes')}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
