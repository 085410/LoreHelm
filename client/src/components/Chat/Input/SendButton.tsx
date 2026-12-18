import React, { forwardRef } from 'react';
import { useWatch } from 'react-hook-form';
import type { Control } from 'react-hook-form';
import { SendIcon, TooltipAnchor } from '@lorehelm/client';
import { useLocalize } from '~/hooks';

type SendButtonProps = {
  disabled: boolean;
  hasAttachments?: boolean;
  control: Control<{ text: string }>;
};

const SubmitButton = React.memo(
  forwardRef((props: { disabled: boolean }, ref: React.ForwardedRef<HTMLButtonElement>) => {
    const localize = useLocalize();
    return (
      <TooltipAnchor
        description={localize('com_nav_send_message')}
        render={
          <button
            ref={ref}
            aria-label={localize('com_nav_send_message')}
            id="send-button"
            disabled={props.disabled}
            className="lorehelm-send-button grid size-9 shrink-0 place-items-center rounded-full p-0 max-sm:size-10"
            data-testid="send-button"
            type="submit"
          >
            <SendIcon size={24} className="block text-current dark:text-current" />
          </button>
        }
      />
    );
  }),
);

const SendButton = React.memo(
  forwardRef((props: SendButtonProps, ref: React.ForwardedRef<HTMLButtonElement>) => {
    const data = useWatch({ control: props.control });
    const content = data?.text?.trim();
    return (
      <SubmitButton ref={ref} disabled={props.disabled || (!content && !props.hasAttachments)} />
    );
  }),
);

export default SendButton;
