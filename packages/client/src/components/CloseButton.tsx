import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '~/utils';

export const closeButtonFocusClassName: string =
  'focus:outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background dark:focus-visible:ring-emerald-400/70';

export const closeButtonClassName: string = cn(
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border-0 bg-transparent p-0 text-text-secondary transition-colors hover:bg-emerald-500/10 hover:text-text-primary disabled:pointer-events-none disabled:opacity-50 dark:hover:bg-emerald-400/10',
  closeButtonFocusClassName,
);

interface CloseButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  'aria-label': string;
}

export const CloseButton: React.ForwardRefExoticComponent<
  CloseButtonProps & React.RefAttributes<HTMLButtonElement>
> = React.forwardRef<HTMLButtonElement, CloseButtonProps>(
  ({ className, children, type = 'button', ...props }, ref) => (
    <button ref={ref} type={type} className={cn(closeButtonClassName, className)} {...props}>
      {children ?? <X className="h-5 w-5" aria-hidden="true" />}
    </button>
  ),
);
CloseButton.displayName = 'CloseButton';
