import * as Ariakit from '@ariakit/react';
import { Plus } from 'lucide-react';
import { Button } from '@lorehelm/client';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import Picker from './Picker';

export default function Insert({
  position,
  disabled,
  onAdd,
}: {
  position: { x: number; y: number };
  disabled: boolean;
  onAdd: (type: WorkflowNode['type'], source?: 'mcp' | 'builtin') => void;
}) {
  const localize = useLocalize();
  const popover = Ariakit.usePopoverStore({ placement: 'bottom' });
  return (
    <>
      <Ariakit.PopoverDisclosure
        store={popover}
        render={<Button type="button" size="icon" variant="ghost" />}
        disabled={disabled}
        className="rateweave-edge-insert"
        style={{ left: position.x - 14, top: position.y - 14 }}
        aria-label={localize('com_ui_rw_insert_node')}
      >
        <Plus className="size-4" aria-hidden="true" />
      </Ariakit.PopoverDisclosure>
      <Ariakit.Popover
        store={popover}
        portal
        gutter={10}
        modal
        fitViewport
        className="rateweave-editor rateweave-insert-popup"
        aria-label={localize('com_ui_rw_insert_node')}
      >
        <Picker
          variant="insert"
          disabled={disabled}
          onClose={() => popover.hide()}
          onAdd={(type, source) => {
            onAdd(type, source);
            popover.hide();
          }}
        />
      </Ariakit.Popover>
    </>
  );
}
