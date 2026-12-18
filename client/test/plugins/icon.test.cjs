const React = require('react');
const { test, expect, afterEach } = require('@jest/globals');
const { render, fireEvent, cleanup } = require('@testing-library/react');
const Icon = require('../../src/components/Plugins/Icon').default;
const { retryPluginQuery } = require('../../src/data-provider/Plugins/status');
afterEach(cleanup);
test('category icon, upstream image and image failure fallback render without tracking referrers', () => {
  const view = render(<Icon category="data-analysis" />);
  expect(view.container.querySelector('[data-plugin-fallback]')).toBeTruthy();
  view.rerender(
    <Icon url="https://cloudcache.tencent-cloud.com/fixture.png" category="data-analysis" />,
  );
  const image = view.container.querySelector('img');
  expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
  fireEvent.error(image);
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('[data-plugin-fallback]')).toBeTruthy();
  view.rerender(<Icon url="https://cloudcache.tencent-cloud.com/other.png" />);
  expect(view.container.querySelector('img')).toBeTruthy();
});
test('only transient reads retry and retries are bounded; access, response validation and integrity failures do not retry', () => {
  expect(retryPluginQuery(0, { code: 'ERR_NETWORK' })).toBe(true);
  expect(retryPluginQuery(1, { code: 'ERR_NETWORK' })).toBe(false);
  for (const error of [
    'MARKET_KEY_REQUIRED',
    'MARKET_RESPONSE_INVALID',
    'MARKET_RATE_LIMITED',
    'FILE_DIGEST_MISMATCH',
  ])
    expect(retryPluginQuery(0, { response: { status: 502, data: { error } } })).toBe(false);
});
