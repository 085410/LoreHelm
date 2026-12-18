import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, Spinner, Switch } from '@lorehelm/client';
import type { TTenantRoleLabel } from '@lorehelm/data-provider';
import {
  useTenantRoleLabelMembersQuery,
  useTenantRoleLabelsQuery,
} from '~/data-provider/TenantRoleLabels';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import RoleLabelTree from './Tree';

export type RoleLabelGrantTarget =
  | { type: 'label'; label: TTenantRoleLabel }
  | { type: 'members'; label: TTenantRoleLabel; members: Array<{ id: string; name: string }> };

export function useRoleLabelName() {
  const t = useRoleLabelText();
  return (label: Pick<TTenantRoleLabel, 'name' | 'isDefault'>) =>
    label.isDefault ? t('com_ui_role_label_default', '默认') : label.name;
}

export function useRoleLabelText() {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (
    key: Parameters<typeof localize>[0],
    chinese: string,
    options?: Parameters<typeof localize>[1],
  ) =>
    localize(key, {
      ...options,
      ...(/^zh(?:-|$)/i.test(i18n.language) && { defaultValue: chinese, fallbackLng: [] }),
    });
}

export default function RoleLabelGrantPicker({
  onChoose,
  onScopeChange,
  disabled,
  contained = false,
}: {
  onChoose: (target: RoleLabelGrantTarget) => void;
  onScopeChange?: () => void;
  disabled?: boolean;
  contained?: boolean;
}) {
  const t = useRoleLabelText();
  const roleLabelName = useRoleLabelName();
  const labels = useTenantRoleLabelsQuery();
  const [labelId, setLabelId] = useState('');
  const label = labels.data?.labels.find((entry) => entry.id === labelId);
  const labelNames = new Map(labels.data?.labels.map((entry) => [entry.id, roleLabelName(entry)]));

  return (
    <div
      className={cn(
        'min-w-0 rounded-2xl border border-border-light bg-surface-primary p-3 text-sm sm:p-4',
        contained && 'mcp-permission-label-picker',
      )}
    >
      <div
        className={cn(
          'grid gap-3',
          contained
            ? 'mcp-permission-label-grid'
            : label && 'lg:grid-cols-[minmax(12rem,1fr)_minmax(0,1.8fr)]',
        )}
      >
        <section
          className="min-w-0 space-y-2"
          aria-label={t('com_ui_role_label_select', '选择角色标签')}
        >
          <h3 className="font-semibold">{t('com_ui_role_label_select', '选择角色标签')}</h3>
          <div className="max-h-64 overflow-auto rounded-xl bg-surface-secondary p-1.5">
            {labels.isLoading && <Spinner className="m-2 size-5" />}
            <RoleLabelTree
              labels={(labels.data?.labels ?? []).map((entry) => ({
                ...entry,
                name: roleLabelName(entry),
              }))}
              selectedId={labelId}
              onSelect={(entry) => {
                if (labelId === entry.id) return;
                setLabelId(entry.id);
                onScopeChange?.();
              }}
              disabled={disabled}
            />
            {labels.isError && (
              <Button type="button" variant="outline" size="sm" onClick={() => labels.refetch()}>
                {t('com_ui_role_label_load_error', '加载角色标签失败，点击重试')}
              </Button>
            )}
          </div>
        </section>
        {label && (
          <GrantScope
            key={label.id}
            label={label}
            labelNames={labelNames}
            disabled={disabled}
            onChoose={onChoose}
            onScopeChange={onScopeChange}
          />
        )}
      </div>
    </div>
  );
}

function GrantScope({
  label,
  labelNames,
  onChoose,
  onScopeChange,
  disabled,
}: {
  label: TTenantRoleLabel;
  labelNames: ReadonlyMap<string, string>;
  onChoose: (target: RoleLabelGrantTarget) => void;
  onScopeChange?: () => void;
  disabled?: boolean;
}) {
  const localize = useLocalize();
  const searchId = useId();
  const scopeId = useId();
  const roleLabelName = useRoleLabelName();
  const [whole, setWhole] = useState(false);
  const t = useRoleLabelText();
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Record<string, string>>({});
  const query = useTenantRoleLabelMembersQuery(whole ? '' : label.id, search.trim(), offset);
  const selectedCount = Object.keys(selected).length;
  const members = query.data?.members ?? [];
  const allSelected = members.length > 0 && members.every(({ id }) => id in selected);

  function toggleMembers(rows: typeof members, checked: boolean) {
    setSelected((current) => {
      const updated = { ...current };
      for (const { id, name } of rows) {
        if (!checked) delete updated[id];
        else if (id in updated || Object.keys(updated).length < 100) updated[id] = name;
      }
      return updated;
    });
  }

  return (
    <section className="min-w-0 space-y-3 rounded-xl border border-border-light px-3 py-2.5">
      <h4 className="break-words font-semibold">{roleLabelName(label)}</h4>
      <div className="flex items-center justify-between gap-3 rounded-lg bg-surface-secondary px-3 py-2.5">
        <div className="min-w-0">
          <label className="font-medium" htmlFor={scopeId} id={`${scopeId}-label`}>
            {t('com_ui_role_label_grant_all', '授权整个标签')}
          </label>
          <p id={`${scopeId}-help`} className="mt-0.5 text-xs leading-5 text-text-secondary">
            {label.isDefault
              ? t('com_ui_role_label_grant_future', '包含当前及以后加入的成员')
              : t(
                  'com_ui_role_label_grant_descendants',
                  '覆盖本标签及所有下级标签，包含以后加入的成员。',
                )}
          </p>
        </div>
        <Switch
          id={scopeId}
          checked={whole}
          onCheckedChange={(checked) => {
            setWhole(checked);
            onScopeChange?.();
          }}
          disabled={disabled}
          aria-labelledby={`${scopeId}-label`}
          aria-describedby={`${scopeId}-help`}
          className="data-[state=checked]:bg-[var(--rate-accent)]"
        />
      </div>
      {!whole && (
        <div className="space-y-2">
          <label className="block font-medium" htmlFor={searchId}>
            {t('com_ui_role_label_grant_individual', '选择具体账号')}
          </label>
          <Input
            id={searchId}
            type="search"
            value={search}
            onChange={(event) => {
              setOffset(0);
              setSearch(event.target.value);
            }}
            placeholder={localize('com_ui_agent_access_search_account_placeholder')}
            className="h-9 w-full rounded-lg border border-border-light bg-surface-primary px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--rate-accent)]"
          />
          {query.isLoading && <Spinner className="size-5" />}
          {query.isError && (
            <Button type="button" variant="outline" size="sm" onClick={() => query.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          )}
          {query.isSuccess && !members.length && (
            <p className="text-xs text-text-secondary">
              {localize('com_ui_agent_access_members_empty')}
            </p>
          )}
          {members.length > 0 && (
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-border-light p-2">
              <label className="flex items-center gap-2 border-b border-border-light px-2 py-1.5 text-xs font-medium">
                <input
                  className="lorehelm-accent-checkbox size-4"
                  type="checkbox"
                  checked={allSelected}
                  onChange={(event) => toggleMembers(members, event.target.checked)}
                />
                {t('com_ui_role_label_select_page', '全选本页')}
              </label>
              {members.map((member) => (
                <label
                  key={member.id}
                  className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-secondary"
                >
                  <input
                    className="lorehelm-accent-checkbox size-4 shrink-0"
                    type="checkbox"
                    checked={member.id in selected}
                    onChange={(event) => toggleMembers([member], event.target.checked)}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {member.name || localize('com_ui_unknown')}
                  </span>
                  {member.labelId && member.labelId !== label.id && (
                    <span className="max-w-[45%] truncate rounded bg-surface-secondary px-1.5 text-xs text-text-secondary">
                      {labelNames.get(member.labelId)}
                    </span>
                  )}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1">
          {!whole && offset > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setOffset((value) => Math.max(0, value - 30))}
            >
              {t('com_ui_role_label_previous_page', '上一页')}
            </Button>
          )}
          {!whole && offset + members.length < (query.data?.total ?? 0) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setOffset((value) => value + 30)}
            >
              {t('com_ui_role_label_next_page', '下一页')}
            </Button>
          )}
        </div>
        {!whole && selectedCount > 0 && (
          <span className="mr-auto text-xs text-text-secondary" aria-live="polite">
            {t('com_ui_role_label_selected_count', '已选 {{0}} 个账号', {
              0: String(selectedCount),
            })}
          </span>
        )}
        <Button
          type="button"
          variant="submit"
          size="sm"
          disabled={disabled || (!whole && !selectedCount)}
          onClick={() =>
            onChoose(
              whole
                ? { type: 'label', label }
                : {
                    type: 'members',
                    label,
                    members: Object.entries(selected).map(([id, name]) => ({ id, name })),
                  },
            )
          }
        >
          {t('com_ui_role_label_confirm_scope', '确认授权范围')}
        </Button>
      </div>
      {!whole && selectedCount === 100 && (
        <p className="text-xs text-text-secondary">
          {t('com_ui_role_label_selection_limit', '每次最多选择 100 个账号。')}
        </p>
      )}
    </section>
  );
}
