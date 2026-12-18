import { useRef } from 'react';
import {
  CloseButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@lorehelm/client';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';

export default function Modal({
  open,
  serverId,
  editing = false,
  title,
  onClose,
  children,
}: {
  open: boolean;
  serverId?: string;
  editing?: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const localize = useLocalize();
  const lastTrigger = useRef<string>();

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        className="mcp-center-detail-dialog"
        showCloseButton={false}
        onOpenAutoFocus={() => {
          const activeId = document.activeElement?.id;
          const validTriggers = ['card', 'tools', 'edit'].map((name) => `mcp-${name}-${serverId}`);
          lastTrigger.current =
            activeId && validTriggers.includes(activeId)
              ? activeId
              : `mcp-${editing ? 'edit' : 'card'}-${serverId}`;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (lastTrigger.current) document.getElementById(lastTrigger.current)?.focus();
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">
          {editing
            ? localize('com_ui_mcp_connection_configuration')
            : localize('com_ui_mcp_card_dialog_description', {
                defaultValue: '查看服务详情，管理当前服务及已授权工具的启用状态。',
              })}
        </DialogDescription>
        <CloseButton
          className="mcp-center-detail-close"
          aria-label={localize('com_ui_close')}
          onClick={onClose}
        />
        <div className="mcp-center-detail-body">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
