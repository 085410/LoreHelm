import type { ReactNode } from 'react';
import { cn } from '~/utils';
import {
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogHeader,
  OGDialogTitle,
} from '@lorehelm/client';

export default function PlatformDistributionDrawer({
  open,
  onOpenChange,
  title,
  resourceName,
  resourceKey,
  icon,
  toolbar,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  resourceName: string;
  resourceKey?: string;
  icon?: ReactNode;
  toolbar?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <OGDialog open={open} onOpenChange={onOpenChange} modal>
      <OGDialogContent
        data-testid="platform-distribution-drawer"
        overlayClassName="bg-black/50"
        className={cn(
          'fixed left-auto right-0 top-0 flex h-[100dvh] max-h-[100dvh] w-[96vw] max-w-[1180px] translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-l border-border-light bg-surface-primary p-0 shadow-2xl data-[state=closed]:animate-none data-[state=open]:animate-none sm:w-[86vw]',
          className,
        )}
      >
        <OGDialogHeader className="shrink-0 border-b border-border-light px-5 py-5 pr-14 text-left sm:px-6">
          <OGDialogTitle className="text-xl">{title}</OGDialogTitle>
          <div className="flex min-w-0 items-center gap-3 pt-2">
            {icon ? <div className="size-10 shrink-0">{icon}</div> : null}
            <div className="min-w-0">
              <div className="truncate text-base font-semibold text-text-primary">
                {resourceName}
              </div>
              {resourceKey ? (
                <OGDialogDescription className="truncate font-mono text-xs">
                  {resourceKey}
                </OGDialogDescription>
              ) : (
                <OGDialogDescription className="sr-only">{resourceName}</OGDialogDescription>
              )}
            </div>
          </div>
        </OGDialogHeader>
        {toolbar ? <div className="shrink-0 px-5 pt-4 sm:px-6">{toolbar}</div> : null}
        <div className="lorehelm-directory-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 py-5 sm:px-6">
          {children}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
