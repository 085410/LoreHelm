import { useState } from 'react';
import { ChevronRight, Folder, FolderOpen, Tag } from 'lucide-react';
import type { TTenantRoleLabel } from '@lorehelm/data-provider';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function RoleLabelTree({
  labels,
  selectedId,
  onSelect,
  actions,
  disabled,
}: {
  labels: TTenantRoleLabel[];
  selectedId?: string;
  onSelect?: (label: TTenantRoleLabel) => void;
  actions?: (label: TTenantRoleLabel) => ReactNode;
  disabled?: boolean;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const chinese = /^zh(?:-|$)/i.test(i18n.language);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const byParent = new Map<string, TTenantRoleLabel[]>();
  const ids = new Set(labels.map(({ id }) => id));
  for (const label of labels) {
    const parent = label.parentId && ids.has(label.parentId) ? label.parentId : '';
    const siblings = byParent.get(parent) ?? [];
    siblings.push(label);
    byParent.set(parent, siblings);
  }

  function branch(parent: string, depth = 0): ReactNode {
    return (
      <ul className="space-y-0.5" style={{ marginInlineStart: depth > 0 && depth < 6 ? 14 : 0 }}>
        {byParent.get(parent)?.map((label) => {
          const childCount = byParent.get(label.id)?.length ?? 0;
          const open = childCount > 0 && !collapsed[label.id];
          const selected = label.id === selectedId;
          const FolderIcon = open ? FolderOpen : Folder;
          const Icon = label.isDefault ? Tag : FolderIcon;
          const title = (
            <>
              <Icon className="size-4 shrink-0 text-[var(--rate-accent)]" aria-hidden="true" />
              <span className="min-w-0 break-words">{label.name}</span>
            </>
          );
          return (
            <li key={label.id}>
              <div
                className={cn(
                  'flex min-h-9 min-w-0 items-center gap-1 rounded-lg px-1',
                  selected &&
                    'bg-[color-mix(in_srgb,var(--rate-accent)_12%,transparent)] text-[var(--rate-accent)]',
                )}
              >
                {childCount > 0 ? (
                  <button
                    type="button"
                    className="grid size-7 shrink-0 place-items-center rounded hover:bg-surface-secondary"
                    aria-label={localize('com_ui_role_label_toggle_branch', {
                      0: label.name,
                      ...(chinese && { defaultValue: '展开或折叠 {{0}}', fallbackLng: [] }),
                    })}
                    aria-expanded={open}
                    onClick={() => setCollapsed((current) => ({ ...current, [label.id]: open }))}
                  >
                    <ChevronRight
                      className={cn('size-3.5 transition-transform', open && 'rotate-90')}
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <span className="size-7 shrink-0" />
                )}
                {onSelect ? (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-pressed={selected}
                    onClick={() => onSelect(label)}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-2 text-start hover:bg-[color-mix(in_srgb,var(--rate-accent)_8%,transparent)] disabled:opacity-60"
                  >
                    {title}
                  </button>
                ) : (
                  <div className="flex min-w-0 flex-1 items-center gap-2 py-1.5">{title}</div>
                )}
                {actions?.(label)}
              </div>
              {open && branch(label.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  return branch('');
}
