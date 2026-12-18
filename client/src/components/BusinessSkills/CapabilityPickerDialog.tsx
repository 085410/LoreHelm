import { useMemo, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import { Button, Input, OGDialog, OGDialogTemplate } from '@lorehelm/client';
import type { TCapabilityCatalogItem } from '@lorehelm/data-provider';
import { MAX_SKILL_CAPABILITIES } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

type CapabilityPickerDialogProps = {
  capabilities: TCapabilityCatalogItem[];
  selectedKeys: ReadonlySet<string>;
  onConfirm: (capabilities: TCapabilityCatalogItem[]) => void;
};

export default function CapabilityPickerDialog({
  capabilities,
  selectedKeys,
  onConfirm,
}: CapabilityPickerDialogProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(new Set());
  const close = () => {
    setOpen(false);
    setSearch('');
    setPendingKeys(new Set());
  };
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return capabilities.filter((capability) =>
      [capability.name, capability.description, capability.key]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query),
    );
  }, [capabilities, search]);

  if (selectedKeys.size >= MAX_SKILL_CAPABILITIES) return null;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-10"
        onClick={() => {
          setPendingKeys(new Set(selectedKeys));
          setOpen(true);
        }}
      >
        <Plus className="mr-1 size-4" aria-hidden="true" />
        {localize('com_ui_business_skills_add_capability')}
      </Button>
      <OGDialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setSearch('');
            setPendingKeys(new Set());
          }
        }}
      >
        <OGDialogTemplate
          title={localize('com_ui_business_skills_add_capability')}
          showCancelButton={false}
          className="max-h-[82vh] max-w-2xl bg-surface-primary"
          mainClassName="min-h-0 overflow-y-auto px-1"
          main={
            <div className="space-y-4">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary"
                  aria-hidden="true"
                />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={localize('com_ui_business_skills_search_capabilities')}
                  className="pl-9"
                />
              </div>
              <div className="space-y-1.5">
                {filtered.map((capability) => {
                  const alreadyAdded = selectedKeys.has(capability.key);
                  const selected = pendingKeys.has(capability.key);
                  return (
                    <button
                      key={capability.key}
                      type="button"
                      disabled={alreadyAdded}
                      aria-pressed={selected}
                      className="flex w-full items-start justify-between gap-3 rounded-lg border border-border-light bg-surface-secondary px-3 py-2.5 text-left hover:border-border-medium disabled:cursor-default disabled:opacity-70"
                      onClick={() =>
                        setPendingKeys((current) => {
                          const next = new Set(current);
                          if (next.has(capability.key)) next.delete(capability.key);
                          else {
                            next.clear();
                            next.add(capability.key);
                          }
                          return next;
                        })
                      }
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-text-primary">
                          {capability.name}
                        </span>
                        <span className="mt-0.5 block text-xs text-text-secondary">
                          {capability.description}
                        </span>
                      </span>
                      {selected ? (
                        <span className="flex shrink-0 items-center gap-1 text-xs text-green-700 dark:text-green-400">
                          <Check className="size-4" aria-hidden="true" />
                          {localize('com_ui_business_skills_selected')}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              {!filtered.length ? (
                <p className="py-8 text-center text-sm text-text-secondary">
                  {localize('com_ui_business_skills_no_capability_results')}
                </p>
              ) : null}
            </div>
          }
          buttons={
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>
                {localize('com_ui_cancel')}
              </Button>
              <Button
                type="button"
                variant="submit"
                onClick={() => {
                  onConfirm(
                    capabilities.filter(
                      (capability) =>
                        pendingKeys.has(capability.key) && !selectedKeys.has(capability.key),
                    ),
                  );
                  close();
                }}
              >
                {localize('com_ui_business_skills_confirm_capability_selection')}
              </Button>
            </div>
          }
        />
      </OGDialog>
    </>
  );
}
