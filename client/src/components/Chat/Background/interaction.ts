const CONTENT_SELECTOR = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'label',
  'form',
  'summary',
  'details',
  'canvas',
  'svg',
  'iframe',
  'video',
  'audio',
  'p',
  'pre',
  'code',
  'table',
  'li',
  'h1,h2,h3,h4,h5,h6',
  '[contenteditable]:not([contenteditable="false"])',
  '[draggable="true"]',
  '[tabindex]',
  '[role="button"],[role="textbox"],[role="slider"],[role="menu"],[role="dialog"]',
  '.markdown,.prose,.lorehelm-chart',
  '[data-background-interactive="false"]',
].join(',');

export function isRippleTarget(target: EventTarget | null, workspace: HTMLElement): boolean {
  return (
    target instanceof Element && workspace.contains(target) && !target.closest(CONTENT_SELECTOR)
  );
}
