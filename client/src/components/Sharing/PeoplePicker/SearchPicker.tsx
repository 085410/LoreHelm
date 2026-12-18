import * as React from 'react';
import { Search } from 'lucide-react';
import debounce from 'lodash/debounce';
import * as Ariakit from '@ariakit/react';
import { Spinner, Skeleton } from '@lorehelm/client';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type SearchPickerProps<TOption extends { key: string }> = {
  options: TOption[];
  renderOptions: (option: TOption) => React.ReactElement;
  query: string;
  onQueryChange: (query: string) => void;
  onPick: (pickedOption: TOption) => void;
  placeholder?: string;
  inputClassName?: string;
  popoverClassName?: string;
  portal?: boolean;
  label?: string;
  resetValueOnHide?: boolean;
  isSmallScreen?: boolean;
  isLoading?: boolean;
  minQueryLengthForNoResults?: number;
  footer?: React.ReactNode;
};

export function SearchPicker<TOption extends { key: string; value: string }>({
  options,
  renderOptions,
  onPick,
  onQueryChange,
  query,
  label,
  isSmallScreen = false,
  placeholder,
  inputClassName,
  popoverClassName,
  portal = false,
  resetValueOnHide = false,
  isLoading = false,
  minQueryLengthForNoResults = 2,
  footer,
}: SearchPickerProps<TOption>) {
  const localize = useLocalize();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const pickerRef = React.useRef<HTMLDivElement>(null);
  const popoverRef = React.useRef<HTMLDivElement>(null);
  const getPortalElement = React.useCallback(
    (element: HTMLElement) =>
      pickerRef.current?.closest<HTMLElement>('[role="dialog"]') ??
      element.ownerDocument.createElement('div'),
    [],
  );
  const [localQuery, setLocalQuery] = React.useState(query);
  const combobox = Ariakit.useComboboxStore({
    resetValueOnHide,
  });

  React.useEffect(() => {
    setLocalQuery(query);
  }, [query]);

  const debouncedOnQueryChange = React.useMemo(
    () =>
      debounce((value: string) => {
        onQueryChange(value);
      }, 500),
    [onQueryChange],
  );

  React.useEffect(() => {
    return () => {
      debouncedOnQueryChange.cancel();
    };
  }, [debouncedOnQueryChange]);

  const dismissPicker = React.useCallback(() => {
    setLocalQuery('');
    onQueryChange('');
    debouncedOnQueryChange.cancel();
    combobox.setOpen(false);
  }, [combobox, debouncedOnQueryChange, onQueryChange]);

  React.useEffect(() => {
    if (!portal || !pickerRef.current?.closest('[role="dialog"]')) {
      return;
    }
    const dismissBeforeDialog = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        event.key !== 'Escape' ||
        !combobox.getState().open ||
        !(target instanceof Node) ||
        (!pickerRef.current?.contains(target) && !popoverRef.current?.contains(target))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      inputRef.current?.focus();
      dismissPicker();
    };
    window.addEventListener('keydown', dismissBeforeDialog, true);
    return () => window.removeEventListener('keydown', dismissBeforeDialog, true);
  }, [combobox, dismissPicker, portal]);

  React.useEffect(() => {
    const closeOnOutsideInteraction = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !pickerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        combobox.setOpen(false);
      }
    };
    document.addEventListener('mousedown', closeOnOutsideInteraction, true);
    document.addEventListener('pointerdown', closeOnOutsideInteraction, true);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideInteraction, true);
      document.removeEventListener('pointerdown', closeOnOutsideInteraction, true);
    };
  }, [combobox]);

  const onPickHandler = (option: TOption) => {
    setLocalQuery('');
    onQueryChange('');
    onPick(option);
    if (inputRef.current) {
      inputRef.current.focus();
    }
    combobox.setOpen(false);
  };

  return (
    <div ref={pickerRef} className="space-y-1.5">
      <Ariakit.ComboboxProvider store={combobox}>
        <Ariakit.ComboboxLabel className="block text-sm leading-none text-text-primary">
          {label}
        </Ariakit.ComboboxLabel>
        <>
          <div
            className={cn(
              'group relative flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-border-light bg-surface-primary text-text-primary transition-colors duration-200 focus-within:border-border-medium focus-within:bg-surface-hover hover:bg-surface-hover',
              isSmallScreen === true ? 'mb-2 h-14 rounded-2xl' : '',
              inputClassName,
            )}
          >
            {isLoading ? (
              <Spinner className="absolute left-3 h-4 w-4" />
            ) : (
              <Search
                className="absolute left-3 h-4 w-4 text-text-secondary group-focus-within:text-text-primary group-hover:text-text-primary"
                aria-hidden="true"
              />
            )}
            <Ariakit.Combobox
              ref={inputRef}
              onFocus={() => combobox.setOpen(true)}
              onClick={() => combobox.setOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && combobox.getState().open) {
                  e.preventDefault();
                  e.stopPropagation();
                  dismissPicker();
                }
              }}
              store={combobox}
              setValueOnClick={false}
              setValueOnChange={false}
              onChange={(e) => {
                const value = e.target.value;
                setLocalQuery(value);
                debouncedOnQueryChange(value);
              }}
              value={localQuery}
              // autoSelect
              placeholder={placeholder || localize('com_ui_select_options')}
              className="h-full w-full rounded-xl border-0 bg-transparent pl-10 text-sm leading-none text-text-primary placeholder-text-secondary placeholder-opacity-100 focus:outline-none focus-visible:outline-none group-focus-within:placeholder-text-primary group-hover:placeholder-text-primary"
            />
          </div>
        </>
        <Ariakit.ComboboxPopover
          ref={popoverRef}
          portal={portal}
          portalElement={portal ? getPortalElement : undefined}
          gutter={8}
          sameWidth
          store={combobox}
          unmountOnHide
          autoFocusOnShow={false}
          modal={false}
          className={cn(
            'animate-popover z-[9999] min-w-64 overflow-hidden rounded-xl border border-border-light bg-surface-secondary shadow-lg',
            '[pointer-events:auto]', // Override body's pointer-events:none when in modal
            popoverClassName,
          )}
        >
          {(() => {
            if (isLoading) {
              return (
                <div className="space-y-2 p-2">
                  {Array.from({ length: 3 }).map((_, index) => (
                    <div key={index} className="flex items-center gap-2 px-3 py-1.5">
                      <Skeleton className="h-6 w-6 rounded-full" />
                      <div className="flex-1 space-y-1">
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-1/2" />
                      </div>
                    </div>
                  ))}
                </div>
              );
            }

            if (options.length > 0) {
              return options.map((o) => (
                <Ariakit.ComboboxItem
                  key={o.key}
                  focusOnHover
                  // hideOnClick
                  value={o.value}
                  selectValueOnClick={false}
                  onClick={() => onPickHandler(o)}
                  className={cn(
                    'flex w-full cursor-pointer items-center px-3 text-sm',
                    'text-text-primary hover:bg-surface-tertiary',
                    'data-[active-item]:bg-surface-tertiary',
                  )}
                  render={renderOptions(o)}
                ></Ariakit.ComboboxItem>
              ));
            }

            if (localQuery.trim().length >= minQueryLengthForNoResults) {
              return (
                <div
                  className={cn(
                    'flex items-center justify-center px-4 py-8 text-center',
                    'text-sm text-text-secondary',
                  )}
                >
                  <div className="flex flex-col items-center gap-2">
                    <Search className="h-8 w-8 text-text-tertiary opacity-50" />
                    <div className="font-medium">{localize('com_ui_no_results_found')}</div>
                    <div className="text-xs text-text-tertiary">
                      {localize('com_ui_try_adjusting_search')}
                    </div>
                  </div>
                </div>
              );
            }

            return null;
          })()}
          {footer}
        </Ariakit.ComboboxPopover>
      </Ariakit.ComboboxProvider>
    </div>
  );
}
