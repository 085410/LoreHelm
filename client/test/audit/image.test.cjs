/* global jest, afterEach, test, expect */
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');

jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => require('../../src/locales/en/translation.json')[key] ?? key,
}));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jest.mock('@lorehelm/client', () => ({
  Button: require('../../../packages/client/src/components/Button').Button,
  Skeleton: () => <div data-image-loading />,
}));
jest.mock('../../src/components/Chat/Messages/Content/DialogImage', () => ({
  __esModule: true,
  default: ({ isOpen }) => (isOpen ? <div role="dialog">Image viewer</div> : null),
}));
const Image = require('../../src/components/Chat/Messages/Content/Image').default;

afterEach(cleanup);

test('a native tool image renders independently, opens its existing viewer and can retry a compact load failure', () => {
  render(
    <Image
      imagePath="/images/tenant/user/generated.png"
      altText="词云.png"
      width={760}
      height={520}
    />,
  );
  const image = screen.getByRole('img', { name: '词云.png' });
  expect(image.getAttribute('src')).toContain('/images/tenant/user/generated.png');
  fireEvent.click(screen.getByRole('button', { name: '词云.png' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.error(image);
  const failure = screen.getByRole('status');
  expect(failure.textContent).toContain('Preview unavailable');
  expect(failure.className).toContain('rounded-xl');
  expect(failure.className).not.toMatch(/red-|amber-|yellow-/);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole('img', { name: '词云.png' }).getAttribute('src')).toBe(
    image.getAttribute('src'),
  );
});
