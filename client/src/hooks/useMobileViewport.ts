import { useEffect, useState } from 'react';

/** Match the visible phone viewport when its software keyboard resizes or pans it. */
export default function useMobileViewport(enabled = true, { keyboardOnly = false } = {}) {
  // Dialog portals may mount after their parent's effects have run.
  const [element, setElement] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !element || !viewport) return;
    const phone = window.matchMedia('(max-width: 640px) and (pointer: coarse)');
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const hasKeyboard =
          document.activeElement?.matches('textarea, input, [contenteditable="true"]') &&
          window.innerHeight - viewport.height > 100;
        if (
          !phone.matches ||
          Math.abs(viewport.scale - 1) > 0.01 ||
          (keyboardOnly && !hasKeyboard)
        ) {
          element.style.removeProperty('--rate-viewport-height');
          element.style.removeProperty('--rate-viewport-top');
          return;
        }
        element.style.setProperty(
          '--rate-viewport-height',
          `${Math.round(viewport.height + viewport.offsetTop)}px`,
        );
        element.style.setProperty('--rate-viewport-top', `${Math.round(viewport.offsetTop)}px`);
      });
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    phone.addEventListener('change', update);
    if (keyboardOnly) {
      element.addEventListener('focusin', update);
      element.addEventListener('focusout', update);
    }
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      phone.removeEventListener('change', update);
      element.removeEventListener('focusin', update);
      element.removeEventListener('focusout', update);
      element.style.removeProperty('--rate-viewport-height');
      element.style.removeProperty('--rate-viewport-top');
    };
  }, [element, enabled, keyboardOnly]);
  return setElement;
}
