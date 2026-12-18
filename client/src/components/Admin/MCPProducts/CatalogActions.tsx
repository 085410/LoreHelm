import { useEffect, useId, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Activity, CirclePause, CirclePlay, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { Button, DropdownPopup, useMediaQuery } from '@lorehelm/client';
import { useLocalize } from '~/hooks';
import { mcpDeleteActionClass, mcpDisableActionClass } from '~/components/MCP/actionStyles';
import './catalogActions.css';

type CatalogActionsProps = {
  active: boolean;
  busy: boolean;
  deleteBusy: boolean;
  name: string;
  onDistribution: () => void;
  onTest: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
};

export default function CatalogActions({
  active,
  busy,
  deleteBusy,
  name,
  onDistribution,
  onTest,
  onEdit,
  onToggle,
  onDelete,
}: CatalogActionsProps) {
  const localize = useLocalize();
  const mobile = useMediaQuery('(max-width: 640px)');
  const [open, setOpen] = useState(false);
  const id = useId();
  useEffect(() => {
    if (!mobile) setOpen(false);
  }, [mobile]);
  return (
    <div className="lorehelm-catalog-actions flex items-center justify-end gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onDistribution}>
        {localize('com_ui_mcp_distribution')}
      </Button>
      {mobile ? (
        <DropdownPopup
          menuId={id}
          isOpen={open}
          setIsOpen={setOpen}
          portal={true}
          unmountOnHide={true}
          focusLoop={true}
          className="lorehelm-catalog-menu"
          trigger={
            <Ariakit.MenuButton
              render={<Button type="button" variant="outline" size="sm" />}
              aria-label={`${name} · ${localize('com_ui_actions')}`}
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
              {localize('com_ui_actions')}
            </Ariakit.MenuButton>
          }
          items={[
            {
              label: localize('com_ui_mcp_connection_test_action'),
              icon: <Activity />,
              onClick: onTest,
            },
            { label: localize('com_ui_edit'), icon: <Pencil />, onClick: onEdit },
            {
              label: localize(active ? 'com_ui_disable' : 'com_ui_enable'),
              icon: active ? <CirclePause /> : <CirclePlay />,
              disabled: busy,
              onClick: onToggle,
            },
            {
              label: localize('com_ui_delete'),
              disabled: deleteBusy,
              icon: <Trash2 />,
              className: 'lorehelm-catalog-menu-delete',
              onClick: onDelete,
            },
          ]}
        />
      ) : (
        <>
          <Button type="button" variant="outline" size="sm" onClick={onTest}>
            <Activity className="size-4" aria-hidden="true" />
            {localize('com_ui_mcp_connection_test_action')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onEdit}
            aria-label={`${name} · ${localize('com_ui_edit')}`}
          >
            <Pencil className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={active ? mcpDisableActionClass : undefined}
            disabled={busy}
            onClick={onToggle}
          >
            {localize(active ? 'com_ui_disable' : 'com_ui_enable')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className={mcpDeleteActionClass}
            disabled={deleteBusy}
            onClick={onDelete}
            aria-label={localize('com_ui_mcp_catalog_delete_named', { 0: name })}
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {localize('com_ui_delete')}
          </Button>
        </>
      )}
    </div>
  );
}
