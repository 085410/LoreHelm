import { Switch } from '@lorehelm/client';
import type { ComponentProps } from 'react';
import { cn } from '~/utils';

export default function EnableSwitch({ className, ...props }: ComponentProps<typeof Switch>) {
  return (
    <Switch
      className={cn(
        'data-[state=checked]:!bg-surface-submit data-[state=unchecked]:!bg-switch-unchecked',
        className,
      )}
      {...props}
    />
  );
}
