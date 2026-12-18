import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PlusCircle } from 'lucide-react';
import { assistantRuntimeVariables } from '@lorehelm/data-provider';
import type { RefObject } from 'react';
import type { TSpecialVarLabel } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function RuntimeVariableMenu({
  textareaRef,
  value,
  onChange,
  className,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const localize = useLocalize();
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selectionRef = useRef<{ start: number; end: number } | null>(null);

  const captureSelection = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    selectionRef.current = {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    };
  }, [textareaRef]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }

    textarea.addEventListener('select', captureSelection);
    textarea.addEventListener('click', captureSelection);
    textarea.addEventListener('keyup', captureSelection);
    return () => {
      textarea.removeEventListener('select', captureSelection);
      textarea.removeEventListener('click', captureSelection);
      textarea.removeEventListener('keyup', captureSelection);
    };
  }, [captureSelection, textareaRef]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) {
        return;
      }
      setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const insertVariable = (variable: string) => {
    const fallback = value.length;
    const selection = selectionRef.current;
    const start = Math.min(selection?.start ?? fallback, fallback);
    const end = Math.min(Math.max(selection?.end ?? start, start), fallback);
    const placeholder = `{{${variable}}}`;
    onChange(`${value.slice(0, start)}${placeholder}${value.slice(end)}`);
    setIsOpen(false);
    const cursor = start + placeholder.length;
    selectionRef.current = { start: cursor, end: cursor };
    requestAnimationFrame(() => {
      const currentTextarea = textareaRef.current;
      currentTextarea?.focus();
      currentTextarea?.setSelectionRange(cursor, cursor);
    });
  };

  return (
    <div
      ref={rootRef}
      className="relative inline-block shrink-0"
      title={localize('com_ui_agent_insert_runtime_variable')}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={menuId}
        aria-haspopup="true"
        aria-label={localize('com_ui_agent_insert_runtime_variable')}
        className="flex h-7 min-w-max shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border-medium bg-surface-secondary px-2 py-0 text-sm text-text-primary transition-colors duration-200 hover:bg-surface-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary"
        onClick={() => {
          captureSelection();
          setIsOpen((current) => !current);
        }}
      >
        <PlusCircle className="size-3 text-text-secondary" aria-hidden="true" />
        {localize('com_ui_agent_insert_runtime_variable')}
      </button>

      {isOpen ? (
        <div
          id={menuId}
          className={cn(
            'pointer-events-auto absolute right-0 top-full z-[200] mt-1 w-72 max-w-[calc(100vw-1rem)] rounded-lg border border-border-medium bg-surface-primary p-1 shadow-lg',
            className,
          )}
        >
          {assistantRuntimeVariables.map((variable) => (
            <button
              key={variable}
              type="button"
              className="pointer-events-auto flex w-full cursor-pointer select-none items-center justify-between gap-4 rounded-md px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary"
              onClick={() => insertVariable(variable)}
            >
              <span className="whitespace-nowrap">
                {localize(`com_ui_special_var_${variable}` as TSpecialVarLabel)}
              </span>
              <code className="shrink-0 whitespace-nowrap text-xs text-text-secondary">{`{{${variable}}}`}</code>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
