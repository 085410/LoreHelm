import { forwardRef, useCallback, useLayoutEffect, useRef } from 'react';
import type { PointerEvent, TextareaHTMLAttributes } from 'react';

type AutoResizeTextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  maxAutoHeight?: number;
  sizingValue?: string;
};

const AutoResizeTextarea = forwardRef<HTMLTextAreaElement, AutoResizeTextareaProps>(
  (
    {
      maxAutoHeight = 360,
      sizingValue,
      onInput,
      onPointerDown,
      onPointerUp,
      className = '',
      value,
      ...props
    },
    forwardedRef,
  ) => {
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const manualHeightRef = useRef<number | null>(null);
    const resizeStartRef = useRef<number | null>(null);

    const setRef = useCallback(
      (element: HTMLTextAreaElement | null) => {
        textareaRef.current = element;
        if (typeof forwardedRef === 'function') {
          forwardedRef(element);
        } else if (forwardedRef) {
          forwardedRef.current = element;
        }
      },
      [forwardedRef],
    );

    const measure = useCallback(() => {
      const element = textareaRef.current;
      if (!element) {
        return;
      }
      if (manualHeightRef.current !== null) {
        element.style.height = `${manualHeightRef.current}px`;
      } else {
        element.style.height = 'auto';
        const borderHeight = element.offsetHeight - element.clientHeight;
        element.style.height = `${Math.min(element.scrollHeight + borderHeight, maxAutoHeight)}px`;
      }
      element.style.overflowY = element.scrollHeight > element.clientHeight + 1 ? 'auto' : 'hidden';
    }, [maxAutoHeight]);

    useLayoutEffect(() => {
      measure();
    }, [measure, sizingValue, value]);

    useLayoutEffect(() => {
      const element = textareaRef.current;
      if (!element) {
        return;
      }
      let width = element.clientWidth;
      const observer = new ResizeObserver(() => {
        if (element.clientWidth !== width) {
          width = element.clientWidth;
          measure();
        }
      });
      observer.observe(element);
      return () => observer.disconnect();
    }, [measure]);

    const handlePointerDown = (event: PointerEvent<HTMLTextAreaElement>) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (bounds.right - event.clientX <= 24 && bounds.bottom - event.clientY <= 24) {
        resizeStartRef.current = event.currentTarget.clientHeight;
      }
      onPointerDown?.(event);
    };

    const handlePointerUp = (event: PointerEvent<HTMLTextAreaElement>) => {
      if (resizeStartRef.current !== null) {
        if (Math.abs(event.currentTarget.clientHeight - resizeStartRef.current) > 2) {
          manualHeightRef.current = event.currentTarget.offsetHeight;
        }
        resizeStartRef.current = null;
      }
      onPointerUp?.(event);
    };

    return (
      <textarea
        {...props}
        ref={setRef}
        value={value}
        className={`min-h-24 resize-y ${className}`}
        onInput={(event) => {
          onInput?.(event);
          measure();
        }}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
      />
    );
  },
);

AutoResizeTextarea.displayName = 'AutoResizeTextarea';

export default AutoResizeTextarea;
