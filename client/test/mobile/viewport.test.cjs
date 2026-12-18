const React = require('react');
const { render, act, cleanup } = require('@testing-library/react');
const useMobileViewport = require('../../src/hooks/useMobileViewport').default;
let viewport, phone;
const originalViewport = window.visualViewport;
const originalMatchMedia = window.matchMedia;
beforeEach(() => {
  viewport = new EventTarget();
  Object.assign(viewport, { height: 800, offsetTop: 0, scale: 1 });
  phone = new EventTarget();
  phone.matches = true;
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  window.matchMedia = () => phone;
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  window.matchMedia = originalMatchMedia;
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalViewport });
});
function Fixture({ authenticated = true, mounted = true, keyboardOnly = false }) {
  const ref = useMobileViewport(authenticated, { keyboardOnly });
  return authenticated && mounted ? (
    <div ref={ref} data-testid="viewport">
      <textarea aria-label="Composer" />
    </div>
  ) : null;
}
test('the phone app keeps its CSS height during viewport bounce and only shrinks for the keyboard', () => {
  const view = render(<Fixture keyboardOnly />);
  const element = view.getByTestId('viewport');
  const composer = view.getByLabelText('Composer');
  act(() => {
    viewport.height = window.innerHeight - 200;
    viewport.offsetTop = 25;
    viewport.dispatchEvent(new Event('scroll'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('');
  act(() => composer.focus());
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe(
    `${window.innerHeight - 175}px`,
  );
  act(() => {
    viewport.height = window.innerHeight - 40;
    viewport.offsetTop = 0;
    viewport.dispatchEvent(new Event('resize'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('');
});
test('phone keyboard resize/pan follows visible bounds and releases overrides for zoom, desktop and unmount', () => {
  const view = render(<Fixture />);
  const element = view.getByTestId('viewport');
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('800px');
  act(() => {
    viewport.height = 420;
    viewport.offsetTop = 30;
    viewport.dispatchEvent(new Event('resize'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('450px');
  expect(element.style.getPropertyValue('--rate-viewport-top')).toBe('30px');
  act(() => {
    viewport.scale = 2;
    viewport.dispatchEvent(new Event('resize'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('');
  act(() => {
    viewport.scale = 1;
    phone.matches = false;
    phone.dispatchEvent(new Event('change'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('');
  act(() => {
    phone.matches = true;
    phone.dispatchEvent(new Event('change'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('450px');
  view.unmount();
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('');
});
test('authentication mounting and absence of the viewport API keep the default layout working', () => {
  const view = render(<Fixture authenticated={false} />);
  view.rerender(<Fixture />);
  expect(view.getByTestId('viewport').style.getPropertyValue('--rate-viewport-height')).toBe(
    '800px',
  );
  view.unmount();
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined });
  const fallback = render(<Fixture />);
  expect(fallback.getByTestId('viewport').style.getPropertyValue('--rate-viewport-height')).toBe(
    '',
  );
});
test('a portal mounting after its parent still follows the keyboard viewport', () => {
  const view = render(<Fixture mounted={false} />);
  view.rerender(<Fixture mounted />);
  const element = view.getByTestId('viewport');
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('800px');
  act(() => {
    viewport.height = 380;
    viewport.dispatchEvent(new Event('resize'));
  });
  expect(element.style.getPropertyValue('--rate-viewport-height')).toBe('380px');
});
