import type { ComponentPropsWithoutRef } from 'react';

export default function WorkspaceBackground({
  children,
  className = '',
  ...props
}: ComponentPropsWithoutRef<'main'>) {
  return (
    <main {...props} className={`rate-ui-page h-full min-h-0 min-w-0 overflow-auto ${className}`}>
      {children}
    </main>
  );
}
