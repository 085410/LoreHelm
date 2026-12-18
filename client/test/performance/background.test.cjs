const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, act, cleanup } = require('@testing-library/react');
jestApi.mock('../../src/components/Chat/Background/renderer', () => ({
  startBackground: jestApi.fn(),
}));
const { startBackground } = require('../../src/components/Chat/Background/renderer');
const { setAppearance } = require('../../src/appearance');
const Background = require('../../src/components/Chat/Background').default;
let media;
let initialize;
let dispose;

beforeEach(() => {
  jestApi.useFakeTimers();
  dispose = jestApi.fn();
  startBackground.mockReturnValue(dispose);
  media = { matches: false, addEventListener: jestApi.fn(), removeEventListener: jestApi.fn() };
  window.matchMedia = jestApi.fn(() => media);
  window.requestIdleCallback = jestApi.fn((callback) => {
    initialize = callback;
    return 1;
  });
  window.cancelIdleCallback = jestApi.fn();
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.lorehelmAppearance;
  localStorage.removeItem('lorehelmAppearance.v2');
  jestApi.clearAllMocks();
  jestApi.useRealTimers();
  delete window.requestIdleCallback;
  delete window.cancelIdleCallback;
});

test('shows the static background before allocating GPU resources during idle time', () => {
  const view = render(
    <div>
      <Background />
    </div>,
  );
  expect(view.container.querySelector('[data-status="fallback"]')).toBeTruthy();
  expect(startBackground).not.toHaveBeenCalled();
  act(() => initialize());
  expect(startBackground).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(dispose).toHaveBeenCalledTimes(1);
});

test('cancels initialization when navigating away before the idle callback', () => {
  const view = render(
    <div>
      <Background />
    </div>,
  );
  view.unmount();
  expect(window.cancelIdleCallback).toHaveBeenCalledWith(1);
  expect(startBackground).not.toHaveBeenCalled();
});

test('respects reduced motion changes while initialization is pending', () => {
  render(
    <div>
      <Background />
    </div>,
  );
  media.matches = true;
  act(() => media.addEventListener.mock.calls[0][1]());
  expect(window.cancelIdleCallback).toHaveBeenCalledWith(1);
  expect(startBackground).not.toHaveBeenCalled();
});

test('uses and cleans up the timer fallback without requestIdleCallback', () => {
  delete window.requestIdleCallback;
  const view = render(
    <div>
      <Background />
    </div>,
  );
  act(() => jestApi.advanceTimersByTime(199));
  expect(startBackground).not.toHaveBeenCalled();
  view.unmount();
  act(() => jestApi.advanceTimersByTime(1));
  expect(startBackground).not.toHaveBeenCalled();
  expect(jestApi.getTimerCount()).toBe(0);
});

test('switches the live wallpaper without remounting the chat or leaking the old renderer', () => {
  const view = render(
    <div>
      <Background />
    </div>,
  );
  const canvas = view.container.querySelector('canvas');
  act(() => initialize());
  expect(startBackground.mock.calls[0][3]).toBe('ember');

  act(() => setAppearance('qinglan'));
  expect(dispose).toHaveBeenCalledTimes(1);
  act(() => initialize());
  expect(view.container.querySelector('canvas')).toBe(canvas);
  expect(startBackground.mock.calls[1][3]).toBe('qinglan');
  expect(localStorage.getItem('lorehelmAppearance.v2')).toBe('qinglan');
});
