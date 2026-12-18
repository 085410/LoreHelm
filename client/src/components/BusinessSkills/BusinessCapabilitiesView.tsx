/* eslint-disable i18next/no-literal-string */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import StatusDot from '~/components/ui/StatusDot';
import { createPath, useLocation, useSearchParams } from 'react-router-dom';
import type { BlockerFunction } from 'react-router-dom';
import { ChevronRight, MoreHorizontal, Plus, Search, Trash2 } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type {
  TCapabilityCatalogItem,
  TCapabilityMappingInput,
  TCapabilityToolMapping,
  TCapabilityToolOption,
  TMCPToolInputSchema,
} from '@lorehelm/data-provider';
import {
  useAddBusinessSkillCapabilityMappingMutation,
  useBusinessSkillCapabilitiesQuery,
  useBusinessSkillCapabilityMappingsQuery,
  useBusinessSkillCapabilityUsageQuery,
  useBusinessSkillCapabilityToolsQuery,
  useCreateBusinessSkillCapabilityMutation,
  useDeleteBusinessSkillCapabilityMappingMutation,
  useDeleteBusinessSkillCapabilityMutation,
  useSetBusinessSkillCapabilityStatusMutation,
  useUpdateBusinessSkillCapabilityMutation,
} from '~/data-provider';
import BusinessSkillSegmentedControl from './BusinessSkillSegmentedControl';
import Header, { BackToAssistant } from './Header';
import CapabilityToolSelectorDialog from './CapabilityToolSelectorDialog';
import { capabilityToolIdentity as toolValue, refreshSelectedToolNames } from './names';
import { classifyContractChange } from './contracts';
import ContractDiffs from './ContractDiffs';
import { CatalogCardMeta, CatalogDetailTimestamps } from './timestamps';
import {
  capabilitySaveErrorMessage,
  isCapabilityDraftDirty,
  skillSaveErrorMessage,
  skillUnsavedToneClass,
} from './draft';
import UnsavedDraftDialog from './unsaved';
import useDraftBlocker from '~/hooks/Nav/useDraftBlocker';
import { useLocalize } from '~/hooks';
import { isCapabilityAvailable } from './availability';
import useRateWeaveNavigation from './navigation';

type Scope = 'PLATFORM' | 'TENANT';
type Draft = {
  name: string;
  description: string;
};
const emptyDraft: Draft = { name: '', description: '' };

function listedSkillNames(names: string[]): string {
  if (!names.length) return '';
  const shown = names.slice(0, 5);
  if (names.length <= shown.length) return shown.join('、');
  return `${shown.join('、')} 等 ${names.length} 个`;
}

type DeleteErrorPayload = {
  error?: string;
  skillNames?: string[];
};

function deleteErrorPayload(error: unknown): DeleteErrorPayload {
  if (typeof error !== 'object' || error === null || !('response' in error)) return {};
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('data' in response)) return {};
  const data = response.data;
  if (typeof data !== 'object' || data === null) return {};
  const payload = data as DeleteErrorPayload;
  return {
    error: typeof payload.error === 'string' ? payload.error : undefined,
    skillNames: Array.isArray(payload.skillNames)
      ? payload.skillNames.filter((item) => typeof item === 'string' && Boolean(item.trim()))
      : undefined,
  };
}

function capabilityDeleteErrorMessage(
  error: unknown,
  localize: ReturnType<typeof useLocalize>,
): string {
  const payload = deleteErrorPayload(error);
  const names = listedSkillNames(payload.skillNames ?? []);
  if (payload.error === 'CAPABILITY_IN_USE') {
    if (names) {
      return localize('com_ui_business_skills_capability_in_use_named', { names });
    }
    return localize('com_ui_business_skills_capability_in_use');
  }
  if (payload.error === 'VERSION_CONFLICT') {
    return '内容已更新，请刷新后再试。';
  }
  return skillSaveErrorMessage(error, '删除失败，请稍后重试。', localize);
}

function SelectedToolsList({
  tools,
  onRemove,
  disabled = false,
}: {
  tools: TCapabilityToolOption[];
  onRemove: (tool: TCapabilityToolOption) => void;
  disabled?: boolean;
}) {
  if (!tools.length) {
    return <p className="text-sm text-text-secondary">尚未选择 MCP 工具</p>;
  }
  return (
    <div className="space-y-2">
      {tools.map((tool) => (
        <div
          key={toolValue(tool)}
          className="lorehelm-constraint-wallpaper flex min-w-0 items-center justify-between gap-4 rounded-xl border border-border-light p-4"
        >
          <div className="min-w-0">
            <p className="truncate text-xs text-text-secondary" title={tool.providerName}>
              {tool.providerName}
            </p>
            <p className="mt-1 truncate font-mono text-sm font-medium" title={tool.toolName}>
              {tool.toolName}
            </p>
            <p className="mt-1 line-clamp-1 text-xs text-text-secondary">
              {tool.description || '该工具未提供描述'}
            </p>
          </div>
          {!disabled ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0"
              onClick={() => onRemove(tool)}
            >
              取消选择
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function CapabilityListStatus({
  status,
  legacyScopePending,
  requiresManualUpdate,
  available,
}: {
  status: 'ACTIVE' | 'DISABLED';
  legacyScopePending?: boolean;
  requiresManualUpdate?: boolean;
  available?: boolean;
}) {
  const localize = useLocalize();
  if (requiresManualUpdate) {
    return (
      <span className="mt-1.5 inline-flex rounded-full bg-surface-secondary px-2 py-0.5 text-[11px] text-text-secondary">
        {localize('com_ui_business_manual_update', { defaultValue: '需人工更新', fallbackLng: [] })}
      </span>
    );
  }
  if (legacyScopePending) {
    return (
      <span className="mt-1.5 flex items-center">
        <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-800">
          待处理
        </span>
      </span>
    );
  }
  if (status === 'DISABLED') {
    return (
      <span className="mt-1.5 flex items-center">
        <span className="inline-flex rounded-full bg-surface-secondary px-2 py-0.5 text-[11px] text-text-secondary">
          已停用
        </span>
      </span>
    );
  }
  if (available === undefined) return null;
  if (!available) {
    return (
      <span className="mt-1.5 inline-flex rounded-full bg-surface-secondary px-2 py-0.5 text-[11px] text-text-secondary">
        {localize('com_ui_mcp_unavailable')}
      </span>
    );
  }
  return (
    <span className="mt-1.5 flex items-center">
      <span className="inline-flex rounded-full bg-green-500 px-2 py-0.5 text-[11px] text-white">
        已启用
      </span>
    </span>
  );
}

function schemaTypeLabel(schema: TMCPToolInputSchema | undefined): string {
  if (!schema) return '—';
  if (typeof schema.type === 'string') {
    if (schema.type !== 'array') return schema.type;
    return `array<${schemaTypeLabel(schema.items)}>`;
  }
  if (Array.isArray(schema.type) && schema.type.length > 0) return schema.type.join(' | ');
  if ((schema.oneOf?.length ?? 0) > 0 || (schema.anyOf?.length ?? 0) > 0) return 'union';
  return 'object';
}

function MappingStatus({ review, available }: { review: boolean; available: boolean }) {
  const localize = useLocalize();
  if (review) {
    return (
      <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] text-amber-800">
        {localize('com_ui_business_manual_update', { defaultValue: '需人工更新', fallbackLng: [] })}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] ${available ? 'bg-green-100 text-green-800' : 'bg-surface-secondary text-text-secondary'}`}
    >
      <StatusDot available={available} className="size-1.5" />
      {available
        ? localize('com_ui_service_status_available', { defaultValue: '正常', fallbackLng: [] })
        : localize('com_ui_mcp_unavailable')}
    </span>
  );
}

function SchemaTable({ schema }: { schema?: TMCPToolInputSchema }) {
  const properties = Object.entries(schema?.properties ?? {});
  if (!schema) {
    return <p className="text-xs text-text-secondary">暂无参数信息</p>;
  }
  if (!properties.length) {
    return <p className="text-xs text-text-secondary">该工具未声明参数</p>;
  }
  const required = new Set(schema.required ?? []);
  return (
    <div className="overflow-hidden rounded-xl border border-border-light">
      <table className="w-full table-fixed text-left text-sm">
        <thead className="bg-surface-secondary/80 text-xs text-text-secondary">
          <tr>
            <th className="w-[22%] px-3 py-2 font-medium">参数</th>
            <th className="w-[16%] px-3 py-2 font-medium">类型</th>
            <th className="w-[12%] px-3 py-2 font-medium">约束</th>
            <th className="px-3 py-2 font-medium">说明</th>
          </tr>
        </thead>
        <tbody>
          {properties.map(([name, field], index) => (
            <tr
              key={name}
              className={index % 2 === 0 ? 'bg-white dark:bg-gray-800' : 'bg-surface-secondary/40'}
            >
              <td className="truncate px-3 py-2.5 font-mono text-xs font-medium" title={name}>
                {name}
              </td>
              <td className="truncate px-3 py-2.5 text-xs text-text-secondary">
                {schemaTypeLabel(field)}
              </td>
              <td className="px-3 py-2.5">
                <span
                  className={
                    required.has(name)
                      ? 'inline-flex rounded-full bg-green-100 px-2 py-0.5 text-[11px] text-green-800'
                      : 'inline-flex rounded-full bg-surface-secondary px-2 py-0.5 text-[11px] text-text-secondary'
                  }
                >
                  {required.has(name) ? '必填' : '可选'}
                </span>
              </td>
              <td className="px-3 py-2.5 text-xs leading-5 text-text-secondary">
                <span className="whitespace-pre-wrap break-words">{field.description || '—'}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatSyncedAt(value?: string | Date) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString();
}

function liveToolForMapping(mapping: TCapabilityToolMapping, tools: TCapabilityToolOption[] = []) {
  return tools.find(
    (tool) =>
      tool.providerKind === mapping.providerKind &&
      tool.providerId === mapping.providerId &&
      tool.toolName === mapping.toolName,
  );
}

function CapabilityToolDetailDialog({
  mapping,
  liveTool,
  onClose,
}: {
  mapping?: TCapabilityToolMapping;
  liveTool?: TCapabilityToolOption;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const current = liveTool ?? mapping?.contractSnapshot;
  const contractChanged = Boolean(
    mapping && liveTool && mapping.contractFingerprint !== liveTool.currentFingerprint,
  );
  const needsContractReview = mapping?.status === 'STALE' || contractChanged;
  const diffs =
    mapping && liveTool ? classifyContractChange(mapping.contractSnapshot, liveTool).diffs : [];
  const latestSync = formatSyncedAt(mapping?.updatedAt ?? mapping?.contractSnapshot.capturedAt);
  return (
    <Dialog open={Boolean(mapping)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        disableScroll
        className="left-1/2 top-1/2 flex max-h-[min(80vh,40rem)] w-[calc(100vw-2rem)] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col gap-0 overflow-hidden rounded-2xl border border-border-light p-0 shadow-xl"
      >
        <DialogHeader className="shrink-0 px-5 py-4">
          <DialogTitle className="pr-8 font-mono text-base">
            {current?.toolName ?? '工具详情'}
          </DialogTitle>
        </DialogHeader>
        {mapping ? (
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-surface-secondary px-2.5 py-1 text-xs text-text-secondary">
                {current?.providerName ?? mapping.contractSnapshot.providerName}
              </span>
              <MappingStatus
                review={Boolean(needsContractReview || mapping.legacyScopePending)}
                available={mapping.status === 'ACTIVE' && Boolean(liveTool)}
              />
              {latestSync ? (
                <span className="text-xs text-text-secondary">最近同步 {latestSync}</span>
              ) : null}
            </div>
            <section>
              <h3 className="text-sm font-semibold text-text-primary">工具说明</h3>
              <p className="mt-2 max-h-36 overflow-y-auto rounded-xl border border-border-light bg-surface-secondary px-3 py-3 text-sm leading-6 text-text-primary">
                {current?.description || '该工具未提供描述'}
              </p>
            </section>
            {needsContractReview ? (
              <section className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3">
                <p className="text-sm font-medium text-amber-800">工具接口发生变化</p>
                <p className="mt-1 text-xs text-text-secondary">
                  {localize('com_ui_business_skills_review_tools')}
                </p>
                <div className="mt-2 text-amber-900">
                  {diffs.length ? (
                    <ContractDiffs diffs={diffs} />
                  ) : (
                    <p className="text-xs text-text-secondary">
                      {localize('com_ui_tool_contract_snapshot_changed', {
                        defaultValue:
                          '领域方案发布时的接口快照与当前声明不一致，详细差异暂未核验。请管理员核对业务配置中的该工具。',
                        fallbackLng: [],
                      })}
                    </p>
                  )}
                </div>
                {!liveTool ? (
                  <p className="mt-2 text-xs text-text-secondary">
                    {localize('com_ui_tool_contract_live_unavailable', {
                      defaultValue:
                        '暂未读取到当前工具接口。请先在 MCP 管理中刷新目录，并核对服务与工具是否启用。此处显示的是原接口快照。',
                      fallbackLng: [],
                    })}
                  </p>
                ) : null}
                <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
                  <details className="min-w-0">
                    <summary className="cursor-pointer text-xs font-medium">
                      {localize('com_ui_tool_contract_view_before', {
                        defaultValue: '查看原完整声明',
                        fallbackLng: [],
                      })}
                    </summary>
                    <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border-light bg-surface-secondary p-2 text-xs text-text-primary">
                      {JSON.stringify(mapping.contractSnapshot, null, 2)}
                    </pre>
                  </details>
                  {liveTool ? (
                    <details className="min-w-0">
                      <summary className="cursor-pointer text-xs font-medium">
                        {localize('com_ui_tool_contract_view_after', {
                          defaultValue: '查看当前完整声明',
                          fallbackLng: [],
                        })}
                      </summary>
                      <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border-light bg-surface-secondary p-2 text-xs text-text-primary">
                        {JSON.stringify(
                          {
                            providerName: liveTool.providerName,
                            providerDescription: liveTool.providerDescription,
                            coverageDescription: liveTool.coverageDescription,
                            toolName: liveTool.toolName,
                            description: liveTool.description,
                            inputSchema: liveTool.inputSchema,
                            outputSchema: liveTool.outputSchema,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    </details>
                  ) : null}
                </div>
              </section>
            ) : null}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-text-primary">输入参数</h3>
              <SchemaTable schema={current?.inputSchema} />
            </section>
            {current && 'outputSchema' in current && current.outputSchema ? (
              <section>
                <h3 className="mb-2 text-sm font-semibold text-text-primary">输出结构</h3>
                <SchemaTable schema={current.outputSchema} />
              </section>
            ) : null}
          </div>
        ) : null}
        <div className="flex shrink-0 justify-end gap-2 border-t border-border-light px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CapabilityActionsMenu({
  capability,
  onDelete,
}: {
  capability: TCapabilityCatalogItem;
  onDelete: (capability: TCapabilityCatalogItem) => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 w-7 p-0 text-text-secondary"
          aria-label="更多操作"
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="z-[1000] w-max min-w-0 !border-border-light !bg-white p-1 !shadow-lg dark:!bg-gray-800"
        onClick={(event) => event.stopPropagation()}
      >
        <DropdownMenuItem variant="destructive" onSelect={() => onDelete(capability)}>
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function BusinessCapabilitiesView({
  scope,
  canManagePlatform,
  canManageTenant,
}: {
  scope: Scope;
  canManagePlatform: boolean;
  canManageTenant: boolean;
}) {
  const navigate = useRateWeaveNavigation();
  const [params] = useSearchParams();
  const localize = useLocalize();
  const location = useLocation();
  const { showToast } = useToastContext();
  const saveError = (error: unknown) =>
    capabilitySaveErrorMessage(error, {
      fallback: localize('com_ui_business_skills_draft_save_failed'),
      contractChanged: localize('com_ui_capability_contract_save_conflict', {
        defaultValue:
          '所选 MCP 工具的接口在编辑期间已更新。请重新打开「添加工具」，查看当前接口详情，重新确认所选工具后保存。已有领域方案还需检查并重新发布。',
        fallbackLng: [],
      }),
      toolMissing: localize('com_ui_capability_tool_save_missing', {
        defaultValue:
          '当前目录中未找到所选 MCP 工具。请先刷新 MCP 工具目录，核对服务和工具是否启用，再重新选择工具后保存。',
        fallbackLng: [],
      }),
      versionConflict: localize('com_ui_capability_save_version_conflict', {
        defaultValue: '该业务能力已被更新。请刷新页面，核对最新内容后再保存。',
        fallbackLng: [],
      }),
      forbidden: localize('com_ui_capability_save_forbidden', {
        defaultValue: '当前账号没有管理此业务能力或工具的权限，请联系对应范围的管理员。',
        fallbackLng: [],
      }),
      invalidSchema: localize('com_ui_capability_save_invalid_schema', {
        defaultValue:
          'MCP 工具声明的接口结构无效。请管理员修正工具接口并刷新目录，再重新选择工具后保存。',
        fallbackLng: [],
      }),
      duplicateName: localize('com_ui_capability_save_duplicate_name', {
        defaultValue: '此名称已在当前目录中使用，请换一个名称。',
        fallbackLng: [],
      }),
    });
  const viewScope = scope;
  const canCreateInView = scope === 'TENANT' ? canManageTenant : canManagePlatform;
  const catalog = useBusinessSkillCapabilitiesQuery(true, scope, true);
  const tools = useBusinessSkillCapabilityToolsQuery(scope, true);
  const [selectedKey, setSelectedKey] = useState<string>();
  const selected = catalog.data?.capabilities.find((item) => item.key === selectedKey);
  const mappings = useBusinessSkillCapabilityMappingsQuery(selectedKey, scope);
  const usage = useBusinessSkillCapabilityUsageQuery(selected?._id, scope);
  const create = useCreateBusinessSkillCapabilityMutation(scope);
  const update = useUpdateBusinessSkillCapabilityMutation(scope);
  const setStatus = useSetBusinessSkillCapabilityStatusMutation(scope);
  const remove = useDeleteBusinessSkillCapabilityMutation(scope);
  const addMapping = useAddBusinessSkillCapabilityMappingMutation(scope);
  const removeMapping = useDeleteBusinessSkillCapabilityMappingMutation(scope);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saveFeedback, setSaveFeedback] = useState<string>();
  const savingRef = useRef(false);
  const [selectedTools, setSelectedTools] = useState<TCapabilityToolOption[]>([]);
  const displaySelectedTools = useMemo(
    () => refreshSelectedToolNames(selectedTools, tools.data?.tools ?? []),
    [selectedTools, tools.data?.tools],
  );
  const [toolDialogOpen, setToolDialogOpen] = useState(false);
  const [queuedLeave, setQueuedLeave] = useState<
    { kind: 'select'; key: string } | { kind: 'create' } | null
  >(null);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const skipLeaveGuard = useRef(false);
  const hydratedKeyRef = useRef<string | undefined>(undefined);
  const editorScopeKey = `${scope}:${viewScope}`;
  const hydratedScopeRef = useRef(editorScopeKey);
  const [detailMapping, setDetailMapping] = useState<TCapabilityToolMapping>();
  const [deleteTarget, setDeleteTarget] = useState<'capability' | 'mapping'>();
  const [capabilityToDelete, setCapabilityToDelete] = useState<TCapabilityCatalogItem>();
  const [mappingToDelete, setMappingToDelete] = useState<TCapabilityToolMapping>();
  const canEditSelected = Boolean(canCreateInView && selected?.canEdit);
  const saving = create.isLoading || update.isLoading || addMapping.isLoading;
  const linkedToolIdentities = useMemo(
    () =>
      new Set(
        (mappings.data?.mappings ?? []).map(
          (mapping) =>
            `${mapping.providerKind}:${mapping.providerId}:${encodeURIComponent(mapping.toolName)}`,
        ),
      ),
    [mappings.data?.mappings],
  );

  useEffect(() => {
    skipLeaveGuard.current = false;
  }, [location.key]);

  useEffect(() => {
    setSaveFeedback(undefined);
  }, [creating, selectedKey]);

  useEffect(() => {
    if (hydratedScopeRef.current === editorScopeKey) return;
    hydratedScopeRef.current = editorScopeKey;
    hydratedKeyRef.current = undefined;
    setSelectedKey(undefined);
    setCreating(false);
    setDraft(emptyDraft);
    setSelectedTools([]);
    setDetailMapping(undefined);
  }, [editorScopeKey]);

  useEffect(() => {
    if (!selected) {
      hydratedKeyRef.current = undefined;
      return;
    }
    if (hydratedKeyRef.current === selected.key) return;
    hydratedKeyRef.current = selected.key;
    setDraft({
      name: selected.name,
      description: selected.description,
    });
    setCreating(false);
    setDetailMapping(undefined);
    setSelectedTools([]);
  }, [selected]);

  const filtered = useMemo(() => {
    const value = search.trim().toLocaleLowerCase();
    return (catalog.data?.capabilities ?? []).filter(
      (item) =>
        item.ownershipScope === viewScope &&
        (!value ? true : `${item.name} ${item.description}`.toLocaleLowerCase().includes(value)),
    );
  }, [catalog.data?.capabilities, search, viewScope]);
  const linkedToolCount = creating ? selectedTools.length : (mappings.data?.mappings ?? []).length;

  const savedCapabilityDraft = {
    name: creating ? '' : (selected?.name ?? ''),
    description: creating ? '' : (selected?.description ?? ''),
    toolIds: [] as string[],
  };
  const currentCapabilityDraft = {
    name: draft.name,
    description: draft.description,
    toolIds: selectedTools.map(toolValue),
  };
  const isDirty =
    (creating || Boolean(selected)) &&
    isCapabilityDraftDirty(currentCapabilityDraft, savedCapabilityDraft);
  const shouldBlockLeave = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      isDirty &&
      !skipLeaveGuard.current &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
    [isDirty],
  );
  const blocker = useDraftBlocker(shouldBlockLeave);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const beginCreate = () => {
    if (!canCreateInView || savingRef.current) return;
    if (isDirty) {
      setQueuedLeave({ kind: 'create' });
      return;
    }
    setCreating(true);
    setSelectedKey(undefined);
    setDraft(emptyDraft);
    setSelectedTools([]);
  };
  const chooseCapability = (key: string) => {
    if (savingRef.current) return;
    if (!creating && key === selectedKey) return;
    if (isDirty) {
      setQueuedLeave({ kind: 'select', key });
      return;
    }
    setSelectedKey(key);
  };
  const chooseTools = (next: TCapabilityToolOption[]) => {
    if (creating || !selected) {
      setSelectedTools(next);
      return;
    }
    void saveMapping(next);
  };
  const mappingPayload = (tool: TCapabilityToolOption): TCapabilityMappingInput => ({
    providerKind: tool.providerKind,
    providerId: tool.providerId,
    toolName: tool.toolName,
    expectedContractFingerprint: tool.currentFingerprint,
  });
  const save = async (
    snapshot: {
      creating: boolean;
      draft: Draft;
      tools: TCapabilityToolOption[];
      selected?: TCapabilityCatalogItem;
    } = {
      creating,
      draft,
      tools: selectedTools,
      selected,
    },
  ): Promise<boolean> => {
    if (savingRef.current) return false;
    setSaveFeedback(undefined);
    const name = snapshot.draft.name.trim();
    const description = snapshot.draft.description.trim();
    if (!name || !description) {
      setSaveFeedback(
        localize('com_ui_capability_save_missing_fields', {
          defaultValue: '请完整填写能力名称和说明。',
          fallbackLng: [],
        }),
      );
      return false;
    }
    savingRef.current = true;
    try {
      if (snapshot.creating) {
        if (!snapshot.tools.length) {
          setSaveFeedback(
            localize('com_ui_capability_save_no_tools', {
              defaultValue: '请先选择至少一个已授权的 MCP 工具。',
              fallbackLng: [],
            }),
          );
          return false;
        }
        const created = await create.mutateAsync({
          kind: 'TOOL_BUNDLE',
          name,
          description,
          mappings: snapshot.tools.map(mappingPayload),
        });
        setSelectedKey(created.key);
      } else if (snapshot.selected?.canEdit) {
        await update.mutateAsync({
          id: snapshot.selected._id,
          payload: { name, description, version: snapshot.selected.version },
        });
        const additions = snapshot.tools.filter(
          (tool) => !linkedToolIdentities.has(toolValue(tool)),
        );
        if (additions.length) {
          await addMapping.mutateAsync({
            key: snapshot.selected.key,
            payload: { mappings: additions.map(mappingPayload) },
          });
          setSelectedTools([]);
        }
      } else {
        return false;
      }
      showToast({
        status: 'success',
        message:
          snapshot.tools.length && !snapshot.creating
            ? localize('com_ui_business_skills_capability_saved_review')
            : localize('com_ui_saved'),
      });
      return true;
    } catch (error) {
      void tools.refetch();
      setSaveFeedback(saveError(error));
      return false;
    } finally {
      savingRef.current = false;
    }
  };
  const resetLocalDraft = () => {
    if (selected && !creating) {
      setDraft({ name: selected.name, description: selected.description });
    } else {
      setDraft(emptyDraft);
    }
    setSelectedTools([]);
  };
  const continueAfterLeave = () => {
    if (blocker.state === 'blocked') {
      const nextPath = createPath(blocker.location);
      blocker.reset();
      setQueuedLeave(null);
      navigate(nextPath);
      return;
    }
    if (queuedLeave?.kind === 'select') {
      setSelectedKey(queuedLeave.key);
    } else if (queuedLeave?.kind === 'create') {
      setCreating(true);
      setSelectedKey(undefined);
      setDraft(emptyDraft);
      setSelectedTools([]);
    }
    setQueuedLeave(null);
  };
  const leaveWithSavedDraft = async () => {
    const snapshot = {
      creating,
      draft: { ...draft },
      tools: [...selectedTools],
      selected,
    };
    const nextPath = blocker.state === 'blocked' ? createPath(blocker.location) : null;
    const queued = queuedLeave;
    setLeaveBusy(true);
    if (blocker.state === 'blocked') blocker.reset();
    const saved = await save(snapshot);
    setLeaveBusy(false);
    if (!saved) return;
    skipLeaveGuard.current = true;
    if (nextPath) {
      navigate(nextPath);
      return;
    }
    if (queued?.kind === 'select') {
      setSelectedKey(queued.key);
    } else if (queued?.kind === 'create') {
      setCreating(true);
      setSelectedKey(undefined);
      setDraft(emptyDraft);
      setSelectedTools([]);
    }
    setQueuedLeave(null);
  };
  const leaveWithDiscardedDraft = () => {
    resetLocalDraft();
    if (blocker.state === 'blocked') {
      setQueuedLeave(null);
      blocker.proceed();
      return;
    }
    continueAfterLeave();
  };
  const saveMapping = async (toolsToSave: TCapabilityToolOption[]) => {
    if (!selected) return;
    try {
      const additions = toolsToSave.filter((tool) => !linkedToolIdentities.has(toolValue(tool)));
      if (!additions.length) return;
      await addMapping.mutateAsync({
        key: selected.key,
        payload: { mappings: additions.map(mappingPayload) },
      });
      setSelectedTools([]);
      showToast({ status: 'success', message: '工具已添加' });
    } catch (error) {
      void tools.refetch();
      showToast({ status: 'error', message: saveError(error) });
    }
  };

  return (
    <WorkspaceBackground className="lorehelm-workspace-background h-full min-h-0 overflow-auto p-4 text-text-primary md:p-6">
      <Header />
      <div className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
          <BusinessSkillSegmentedControl
            variant="navigation"
            value="CAPABILITIES"
            ariaLabel={localize('com_ui_business_skills_navigation')}
            options={[
              { value: 'SKILLS', label: localize('com_ui_business_skills_skill_configuration') },
              {
                value: 'CAPABILITIES',
                label: localize('com_ui_business_skills_business_capabilities'),
              },
            ]}
            onChange={(value) => {
              if (value === 'SKILLS') {
                const returnSkillId = params.get('returnSkillId');
                navigate(
                  returnSkillId
                    ? `/business-skills/${encodeURIComponent(returnSkillId)}?scope=${scope}`
                    : `/business-skills?scope=${scope}`,
                );
              }
            }}
          />
          <BackToAssistant />
        </div>
      </div>
      <div
        data-background-interactive="false"
        data-testid="business-capabilities-panel"
        className="grid min-w-0 overflow-hidden rounded-2xl border border-border-light bg-surface-primary shadow-sm md:h-[calc(100dvh-15rem)] md:min-h-[420px] md:grid-cols-[340px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)]"
      >
        <aside className="lorehelm-index-surface min-w-0 border-b border-border-light py-4 pl-3 pr-2 md:flex md:min-h-0 md:flex-col md:border-b-0 md:border-r">
          <div className="mb-4 flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-40 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
              <Input
                className="h-9 pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={localize('com_ui_business_skills_capability_search')}
              />
            </div>
            {canCreateInView ? (
              <Button
                size="sm"
                variant="submit"
                className="h-9 shrink-0"
                aria-label={localize('com_ui_business_skills_create_capability')}
                disabled={saving}
                onClick={beginCreate}
              >
                <Plus className="size-4" aria-hidden="true" />
                新建
              </Button>
            ) : null}
          </div>
          <div
            data-testid="business-capabilities-directory"
            role="region"
            aria-label={localize('com_ui_business_skills_business_configuration')}
            tabIndex={0}
            className="lorehelm-capability-directory max-h-[min(19rem,40dvh)] space-y-1 overflow-y-auto overscroll-contain p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary md:max-h-none md:min-h-0 md:flex-1"
          >
            {catalog.isError && (
              <div className="space-y-2 p-2 text-sm" role="alert">
                <p>
                  {localize('com_ui_capability_list_failed', {
                    defaultValue: '业务能力列表加载失败。',
                    fallbackLng: [],
                  })}
                </p>
                <Button size="sm" variant="outline" onClick={() => void catalog.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {filtered.map((capability) => (
              <div
                key={capability.key}
                data-selected={selectedKey === capability.key ? 'true' : undefined}
                className="lorehelm-skill-card relative flex min-h-[68px] select-none items-start gap-1 rounded-lg p-2.5 pl-5"
              >
                {capability.available !== undefined && (
                  <StatusDot available={isCapabilityAvailable(capability)} corner />
                )}
                <button
                  type="button"
                  aria-current={selectedKey === capability.key ? 'page' : undefined}
                  className="min-w-0 flex-1 select-none text-left focus-visible:outline-none"
                  title={capability.name}
                  onClick={() => chooseCapability(capability.key)}
                >
                  <span className="block truncate text-sm font-medium">{capability.name}</span>
                  {selectedKey === capability.key && isDirty ? (
                    <span
                      className={`mt-1.5 inline-flex rounded-full px-2 py-0.5 text-[11px] ${skillUnsavedToneClass}`}
                    >
                      {localize('com_ui_business_skills_unsaved_draft')}
                    </span>
                  ) : (
                    <CapabilityListStatus
                      status={capability.status}
                      legacyScopePending={capability.legacyScopePending}
                      requiresManualUpdate={capability.requiresManualUpdate}
                      available={capability.available}
                    />
                  )}
                </button>
                <CatalogCardMeta
                  updatedAt={capability.updatedAt}
                  requiresManualUpdate={capability.requiresManualUpdate}
                >
                  {capability.canEdit && canCreateInView ? (
                    <CapabilityActionsMenu
                      capability={capability}
                      onDelete={(target) => {
                        setCapabilityToDelete(target);
                        setDeleteTarget('capability');
                      }}
                    />
                  ) : null}
                </CatalogCardMeta>
              </div>
            ))}
          </div>
        </aside>
        <section className="lorehelm-content-surface max-h-[680px] min-w-0 overflow-y-auto overscroll-contain p-5 md:max-h-none md:min-h-0 md:p-8">
          {catalog.isLoading ? <Spinner className="mx-auto my-20 size-8" /> : null}
          {!creating && !selected && !catalog.isLoading ? (
            <div className="flex h-full min-h-48 items-center justify-center text-sm text-text-secondary md:min-h-0">
              {localize('com_ui_business_skills_select_capability')}
            </div>
          ) : null}
          {(creating || selected) && !catalog.isLoading ? (
            <div className="space-y-7">
              <div>
                {!creating ? (
                  <CatalogDetailTimestamps
                    createdAt={selected?.createdAt}
                    updatedAt={selected?.updatedAt}
                  />
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xl font-semibold">
                    {creating
                      ? localize('com_ui_business_skills_create_capability')
                      : selected?.name}
                  </h2>
                  <div className="flex gap-2">
                    {!creating && selected && canEditSelected ? (
                      <Button
                        variant="outline"
                        disabled={saving}
                        onClick={() =>
                          setStatus
                            .mutateAsync({
                              id: selected._id,
                              status: selected.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
                              version: selected.version,
                            })
                            .catch(() => showToast({ status: 'error', message: '状态更新失败' }))
                        }
                      >
                        {selected.status === 'ACTIVE' ? '停用' : '启用'}
                      </Button>
                    ) : null}
                    {creating || canEditSelected ? (
                      <Button
                        variant="submit"
                        disabled={saving}
                        aria-busy={saving}
                        onClick={() => void save()}
                      >
                        {saving && <Spinner className="size-4" />}
                        {saving
                          ? localize('com_ui_saving')
                          : localize(
                              creating ? 'com_ui_business_skills_create_capability' : 'com_ui_save',
                            )}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
              {saveFeedback && (
                <p className="text-sm text-red-600" role="alert">
                  {saveFeedback}
                </p>
              )}
              {!creating && selected && !canEditSelected ? (
                <p className="inline-flex rounded-full bg-surface-secondary px-2.5 py-1 text-xs text-text-secondary">
                  {localize('com_ui_agents_readonly')}
                </p>
              ) : null}
              {selected?.legacyScopePending ? (
                <p className="text-sm text-amber-700" role="status">
                  该能力仍含已退出的支持范围配置，运行前需按新模型转换；当前不会当作无约束处理。
                </p>
              ) : null}
              <section className="space-y-3">
                <h3 className="text-xl font-semibold">基本信息</h3>
                <div className="lorehelm-surface-item space-y-4 rounded-xl border border-border-light p-5">
                  <label className="block space-y-1.5">
                    <span className="block text-sm text-text-secondary">
                      能力名称
                      <span aria-hidden="true" className="ml-0.5 text-red-500">
                        *
                      </span>
                    </span>
                    <Input
                      aria-required="true"
                      autoComplete="off"
                      className="lorehelm-constraint-wallpaper"
                      disabled={saving || (!creating && !canEditSelected)}
                      maxLength={160}
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="block text-sm text-text-secondary">
                      能力说明
                      <span aria-hidden="true" className="ml-0.5 text-red-500">
                        *
                      </span>
                    </span>
                    <AutoResizeTextarea
                      aria-required="true"
                      rows={3}
                      className="lorehelm-constraint-wallpaper lorehelm-skill-textarea w-full resize-y rounded-lg border border-border-light p-3 text-sm"
                      disabled={saving || (!creating && !canEditSelected)}
                      maxLength={2000}
                      value={draft.description}
                      onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                    />
                  </label>
                </div>
              </section>
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xl font-semibold">
                      提供该能力的工具
                      {creating ? (
                        <span aria-hidden="true" className="ml-0.5 text-red-500">
                          *
                        </span>
                      ) : null}
                    </h3>
                  </div>
                  {creating || canEditSelected ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={saving}
                      data-testid="capability-manage-tools"
                      onClick={() => {
                        void tools.refetch();
                        setToolDialogOpen(true);
                      }}
                    >
                      {linkedToolCount ? '添加工具' : '选择工具'}
                    </Button>
                  ) : null}
                </div>
                <div className="lorehelm-surface-item space-y-3 rounded-xl border border-border-light p-5">
                  <p className="text-xs text-text-secondary">
                    可由多个工具提供。运行时根据任务、助手配置和当前用户权限选择实际可用工具，不代表全部调用，也不会自动授予工具权限。
                  </p>
                  {creating ? (
                    <div className="space-y-3">
                      <SelectedToolsList
                        tools={displaySelectedTools}
                        onRemove={(tool) =>
                          setSelectedTools((current) =>
                            current.filter((item) => toolValue(item) !== toolValue(tool)),
                          )
                        }
                      />
                      <p className="text-xs text-text-secondary">
                        已选 {selectedTools.length} 个工具
                      </p>
                    </div>
                  ) : null}
                  {!creating && selected ? (
                    <div className="space-y-2">
                      {(mappings.data?.mappings ?? []).map((mapping) => {
                        const liveTool = liveToolForMapping(mapping, tools.data?.tools);
                        const contractChanged = Boolean(
                          liveTool && liveTool.currentFingerprint !== mapping.contractFingerprint,
                        );
                        const deprecated = mapping.status === 'STALE' || contractChanged;
                        const needsAttention =
                          deprecated ||
                          mapping.status === 'STALE' ||
                          Boolean(mapping.legacyScopePending) ||
                          contractChanged;
                        const providerName =
                          liveTool?.providerName ?? mapping.contractSnapshot.providerName;
                        return (
                          <div
                            key={mapping._id}
                            className={`relative overflow-hidden rounded-xl border p-3 ${deprecated ? 'border-border-light bg-gray-100/70 pt-9 dark:bg-gray-800/50' : 'border-border-light'}`}
                          >
                            {deprecated && (
                              <span className="pointer-events-none absolute inset-x-0 top-0 bg-gray-200 px-2.5 py-1 text-center text-[10px] font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                                {localize('com_ui_tool_deprecated', {
                                  defaultValue: '已废弃 · 需移除',
                                  fallbackLng: [],
                                })}
                              </span>
                            )}
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <p
                                  className="truncate text-xs text-text-secondary"
                                  title={providerName}
                                >
                                  {providerName}
                                </p>
                                <p
                                  className={`mt-1 truncate font-mono text-sm font-semibold ${deprecated ? 'text-text-tertiary line-through decoration-gray-400' : ''}`}
                                  title={mapping.toolName}
                                >
                                  {mapping.toolName}
                                </p>
                                <p className="mt-1 line-clamp-2 text-xs text-text-secondary">
                                  {mapping.contractSnapshot.description || '无工具描述'}
                                </p>
                                <span className="mt-2 flex items-center">
                                  <MappingStatus
                                    review={needsAttention}
                                    available={mapping.status === 'ACTIVE' && Boolean(liveTool)}
                                  />
                                </span>
                                {mapping.legacyScopePending ? (
                                  <p className="mt-2 text-xs text-amber-700">
                                    该关联仍含已退出的支持范围，需转换后才能按新模型运行。
                                  </p>
                                ) : null}
                                {deprecated ? (
                                  <p className="mt-2 text-xs text-amber-700">
                                    {localize('com_ui_tool_deprecated_help', {
                                      defaultValue:
                                        '旧绑定已停止使用，请移除后从最新目录重新添加，再发布相关领域方案。',
                                      fallbackLng: [],
                                    })}
                                  </p>
                                ) : null}
                              </div>
                              {mapping.ownershipScope === scope ? (
                                <div className={`flex gap-1 ${deprecated ? 'pt-5' : ''}`}>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setDetailMapping(mapping)}
                                  >
                                    {deprecated ? '查看变化' : '详情'}
                                  </Button>
                                  {canEditSelected && (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      disabled={saving}
                                      className={
                                        deprecated
                                          ? 'bg-red-50 text-red-600 ring-1 ring-red-200 hover:bg-red-100 dark:bg-red-950/30 dark:ring-red-800'
                                          : undefined
                                      }
                                      aria-label={localize('com_ui_tool_remove_binding', {
                                        defaultValue: '移除工具绑定',
                                        fallbackLng: [],
                                      })}
                                      onClick={() => {
                                        setMappingToDelete(mapping);
                                        setDeleteTarget('mapping');
                                      }}
                                    >
                                      <Trash2 className="size-4" />
                                      {deprecated && (
                                        <span className="ml-1">
                                          {localize('com_ui_remove', {
                                            defaultValue: '移除',
                                            fallbackLng: [],
                                          })}
                                        </span>
                                      )}
                                    </Button>
                                  )}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </section>
              {!creating && selected ? (
                <details className="group border-t border-border-light pt-4">
                  <summary className="lorehelm-usage-summary flex cursor-pointer select-none list-none items-center gap-2 rounded-lg px-2 py-2 text-sm font-medium text-text-primary [&::-webkit-details-marker]:hidden">
                    <ChevronRight
                      className="size-4 shrink-0 text-text-secondary transition-transform group-open:rotate-90"
                      aria-hidden="true"
                    />
                    使用情况
                  </summary>
                  <p className="px-8 pt-2 text-sm text-text-secondary">
                    {localize('com_ui_business_skills_usage', {
                      tools: usage.data?.mappingCount ?? 0,
                      packs: usage.data?.skillCount ?? 0,
                    })}
                    {usage.data?.skillNames?.length
                      ? `：${listedSkillNames(usage.data.skillNames)}`
                      : ''}
                  </p>
                </details>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
      <CapabilityToolSelectorDialog
        open={toolDialogOpen}
        onOpenChange={setToolDialogOpen}
        services={tools.data?.services ?? []}
        tools={tools.data?.tools ?? []}
        initialSelected={selectedTools}
        disabledToolIdentities={creating ? undefined : linkedToolIdentities}
        loading={tools.isLoading || tools.isFetching}
        failed={tools.isError}
        onConfirm={chooseTools}
      />
      <CapabilityToolDetailDialog
        mapping={detailMapping}
        liveTool={detailMapping ? liveToolForMapping(detailMapping, tools.data?.tools) : undefined}
        onClose={() => setDetailMapping(undefined)}
      />
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(undefined);
            setCapabilityToDelete(undefined);
            setMappingToDelete(undefined);
          }
        }}
      >
        <DialogContent className="left-1/2 top-1/2 w-[min(92vw,420px)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-0 rounded-2xl border border-border-light !p-0 shadow-xl">
          <DialogHeader className="space-y-0 border-b-0 px-5 pb-0 pt-5">
            <DialogTitle className="pr-8 text-base font-semibold text-text-primary">
              确认删除
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 px-5 py-3">
            {deleteTarget === 'mapping' && mappingToDelete?.toolName ? (
              <p className="truncate font-mono text-sm font-medium text-text-primary">
                {mappingToDelete.toolName}
              </p>
            ) : null}
            {deleteTarget === 'capability' && capabilityToDelete?.name ? (
              <p className="truncate text-sm font-medium text-text-primary">
                {capabilityToDelete.name}
              </p>
            ) : null}
            <p className="text-sm leading-6 text-text-secondary">
              {deleteTarget === 'mapping'
                ? localize('com_ui_business_skills_remove_tool_confirm')
                : localize('com_ui_business_skills_delete_capability_hint')}
            </p>
          </div>
          <div className="flex justify-end gap-2 px-5 pb-5">
            <Button variant="outline" onClick={() => setDeleteTarget(undefined)}>
              取消
            </Button>
            <Button
              variant="submit"
              onClick={async () => {
                try {
                  if (deleteTarget === 'mapping' && mappingToDelete) {
                    await removeMapping.mutateAsync({
                      id: mappingToDelete._id,
                      version: mappingToDelete.version,
                    });
                    setMappingToDelete(undefined);
                  } else if (deleteTarget === 'capability' && capabilityToDelete) {
                    await remove.mutateAsync({
                      id: capabilityToDelete._id,
                      version: capabilityToDelete.version,
                    });
                    if (selectedKey === capabilityToDelete.key) setSelectedKey(undefined);
                    setCapabilityToDelete(undefined);
                  }
                  setDeleteTarget(undefined);
                  showToast({ status: 'success', message: '已删除' });
                } catch (error) {
                  const mappingConflict = deleteErrorPayload(error).error === 'VERSION_CONFLICT';
                  let message = skillSaveErrorMessage(error, '删除失败，请稍后重试。', localize);
                  if (deleteTarget === 'capability') {
                    message = capabilityDeleteErrorMessage(error, localize);
                  } else if (mappingConflict) {
                    message = '内容已更新，请刷新后再试。';
                  }
                  showToast({
                    status: 'error',
                    message,
                  });
                }
              }}
            >
              确认删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <UnsavedDraftDialog
        saveLabel={localize('com_ui_save')}
        open={blocker.state === 'blocked' || queuedLeave != null || leaveBusy}
        busy={leaveBusy || create.isLoading || update.isLoading || addMapping.isLoading}
        onOpenChange={(open) => {
          if (leaveBusy) return;
          if (open) return;
          if (blocker.state === 'blocked') blocker.reset();
          setQueuedLeave(null);
        }}
        onSave={() => void leaveWithSavedDraft()}
        onDiscard={leaveWithDiscardedDraft}
      />
    </WorkspaceBackground>
  );
}
