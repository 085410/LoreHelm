import { useRef, useMemo, useEffect, useCallback } from 'react';
import throttle from 'lodash/throttle';
import type { RefObject } from 'react';
import { scrollMessageToBottom } from './Messages/messageLayout';

type TUseScrollToRef = {
  targetRef: RefObject<HTMLDivElement>;
  callback: () => void;
  smoothCallback: () => void;
};

type ThrottledFunction = (() => void) & {
  cancel: () => void;
  flush: () => void;
};

type ScrollToRefReturn = {
  scrollToRef?: ThrottledFunction;
  scrollToRefImmediate: () => void;
  handleSmoothToRef: React.MouseEventHandler<HTMLButtonElement>;
};

export default function useScrollToRef({
  targetRef,
  callback,
  smoothCallback,
}: TUseScrollToRef): ScrollToRefReturn {
  const callbacks = useRef({ callback, smoothCallback });
  callbacks.current = { callback, smoothCallback };
  const scroll = useCallback(() => {
    if (scrollMessageToBottom(targetRef.current)) callbacks.current.callback();
  }, [targetRef]);
  const scrollToRef = useMemo(() => throttle(scroll, 145, { leading: true }), [scroll]);
  const scrollToRefImmediate = useCallback(() => {
    scrollToRef.cancel();
    scroll();
  }, [scroll, scrollToRef]);

  const scrollToRefSmooth = useMemo(
    () =>
      throttle(
        () => {
          if (scrollMessageToBottom(targetRef.current, 'smooth'))
            callbacks.current.smoothCallback();
        },
        750,
        { leading: true },
      ),
    [targetRef],
  );

  useEffect(
    () => () => {
      scrollToRef.cancel();
      scrollToRefSmooth.cancel();
    },
    [scrollToRef, scrollToRefSmooth],
  );

  const handleSmoothToRef: React.MouseEventHandler<HTMLButtonElement> = (e) => {
    e.preventDefault();
    scrollToRefSmooth();
  };

  return {
    scrollToRef,
    scrollToRefImmediate,
    handleSmoothToRef,
  };
}
