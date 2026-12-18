const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, cleanup, screen, waitFor } = require('@testing-library/react');
require('jest-canvas-mock');

jestApi.mock('@lorehelm/client', () => ({
  ThemeContext: React.createContext({ theme: 'light' }),
}));
const RateChart = require('../../src/components/Messages/Content/RateChart/RateChart').default;
const echarts = require('../../src/components/Messages/Content/RateChart/runtime').default;

beforeEach(() => {
  window.matchMedia = jestApi.fn(() => ({ matches: false }));
  jestApi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  jestApi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320);
});

afterEach(() => {
  cleanup();
  jestApi.restoreAllMocks();
});

test('mounts RateChart through the real React wrapper, draws data and disposes the chart', async () => {
  const view = render(
    <RateChart
      spec={{
        title: 'Concentrations',
        type: 'line',
        xAxis: { name: 'Time', data: ['Monday', 'Tuesday'], unit: '' },
        yAxis: { name: 'Concentration', unit: 'ppm' },
        series: [{ name: 'Sensor A', data: [12, 24] }],
      }}
    />,
  );
  const element = screen.getByRole('img', { name: 'Concentrations' });
  expect(screen.getByText('Concentrations')).toBeTruthy();
  await waitFor(() => {
    expect(echarts.getInstanceByDom(element).getOption().series[0].data).toEqual([12, 24]);
    expect(element.querySelector('canvas')).toBeTruthy();
  });
  view.unmount();
  expect(echarts.getInstanceByDom(element)).toBeUndefined();
});
