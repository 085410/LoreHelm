import { Check, Info, TriangleAlert, X } from 'lucide-react';
import * as RadixToast from '@radix-ui/react-toast';
import type { JSX } from 'react';
import { NotificationSeverity } from '~/common';
import { useToast } from '~/hooks';

const severityIcons = {
  [NotificationSeverity.INFO]: Info,
  [NotificationSeverity.SUCCESS]: Check,
  [NotificationSeverity.WARNING]: TriangleAlert,
  [NotificationSeverity.ERROR]: X,
};

export function Toast(): JSX.Element {
  const { toast, onOpenChange } = useToast();
  const Icon = severityIcons[toast.severity];

  return (
    <RadixToast.Root
      open={toast.open}
      onOpenChange={onOpenChange}
      className="toast-root"
      data-severity={toast.severity}
    >
      <div className="toast-card">
        {toast.showIcon && (
          <span className="toast-icon" aria-hidden="true">
            <Icon size={18} strokeWidth={2.5} />
          </span>
        )}
        <RadixToast.Description className="toast-message">{toast.message}</RadixToast.Description>
      </div>
    </RadixToast.Root>
  );
}
