/* global jest */
const React = require('react');
const { render, cleanup } = require('@testing-library/react');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => options?.defaultValue ?? key,
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
const ServiceListItem = require('../../src/components/MCP/Center/ServiceListItem').default;
const StatusIcon = require('../../src/components/MCP/MCPServerStatusIcon').default;
const { isManagedMCPAvailable, isAuthorizedMCPAvailable } = require('../../src/components/MCP/availability');
const { isModelServiceAvailable } = require('../../src/components/ModelServices/availability');
const { isBusinessSkillAvailable, isCapabilityAvailable } = require('../../src/components/BusinessSkills/availability');
const { getStatusColor } = require('../../src/components/MCP/mcpServerUtils');
afterEach(cleanup);

test.each(['TENANT_MANAGED', 'PLATFORM_MANAGED'])('MCP %s cards keep the same left corner and turn gray on a failed or missing check', (sourceType) => {
  const props = { name: '湖北大气 MCP', sourceType, selected: true, serverEnabled: true, onClick() {} };
  const view = render(<ServiceListItem {...props} serverAvailable />);
  const dot = () => view.container.querySelector('[data-available]');
  expect(dot().className).toContain('left-1.5');
  expect(dot().className).toContain('top-1.5');
  expect(dot().className).not.toContain('right-');
  expect(dot().className).toContain('bg-green-500');
  view.rerender(<ServiceListItem {...props} serverAvailable={false} />);
  expect(dot().className).toContain('bg-gray-400');
  expect(dot().className).not.toContain('bg-green-500');
  view.rerender(<ServiceListItem {...props} />);
  expect(dot().className).toContain('bg-gray-400');
  view.rerender(<ServiceListItem {...props} serverAvailable serverEnabled={false} />);
  expect(dot().className).toContain('bg-gray-400');
});

test('management uses confirmed health, lifecycle and platform entitlement together', () => {
  const healthy = { status: 'ACTIVE', authoringAvailable: true, discoveryStatus: 'ready', healthStatus: 'AVAILABLE' };
  expect(isManagedMCPAvailable(healthy)).toBe(true);
  for (const override of [
    { status: 'DISABLED' }, { authoringAvailable: false }, { discoveryStatus: 'unavailable' },
    { healthStatus: 'UNAVAILABLE' }, { healthStatus: 'UNKNOWN' }, { healthStatus: undefined },
  ]) expect(isManagedMCPAvailable({ ...healthy, ...override })).toBe(false);
});

test('authorized services need current discovery and an enabled authorized tool', () => {
  const server = { serverEnabled: true, discoveryStatus: 'ready', tools: [{ name: 'query', enabled: true }] };
  expect(isAuthorizedMCPAvailable(server)).toBe(true);
  for (const override of [
    { serverEnabled: false }, { discoveryStatus: 'unavailable' }, { tools: [] },
    { healthStatus: 'UNAVAILABLE' },
    { tools: [{ name: 'query', enabled: false }] },
  ]) expect(isAuthorizedMCPAvailable({ ...server, ...override })).toBe(false);
});

test.each(['connected', 'disconnected', 'connecting', 'error'])('compact and menu connection dots agree for %s, including OAuth', (connectionState) => {
  for (const requiresOAuth of [false, true]) {
    const serverStatus = { connectionState, requiresOAuth };
    const view = render(<StatusIcon compact serverName="air" serverStatus={serverStatus} isInitializing={false} />);
    const dot = view.container.querySelector('[data-available]');
    expect(dot.dataset.available).toBe(connectionState === 'connected' ? 'true' : 'false');
    expect(getStatusColor('air', { air: serverStatus })).toBe(connectionState === 'connected' ? 'bg-green-500' : 'bg-gray-400');
    view.unmount();
  }
  expect(getStatusColor('air', { air: { connectionState, requiresOAuth: false } }, () => true)).toBe('bg-gray-400');
});

test('a connected model service is gray when disabled, missing its key, or lacking a selectable model', () => {
  const provider = { enabled: true, apiKeyConfigured: true, connectionStatus: 'connected', discoveredModels: ['model-a'], enabledModels: ['model-a'] };
  expect(isModelServiceAvailable(provider)).toBe(true);
  for (const override of [
    { enabled: false }, { apiKeyConfigured: false }, { connectionStatus: 'unchecked' },
    { connectionStatus: 'error' }, { enabledModels: [] }, { discoveredModels: [] },
  ]) expect(isModelServiceAvailable({ ...provider, ...override })).toBe(false);
  expect(isModelServiceAvailable({ ...provider, discoveredModels: [], manualModels: ['model-a'] })).toBe(true);
});

test('published skills and enabled capabilities lose their green status during manual review', () => {
  const skill = { status: 'ACTIVE', publishedRevisionId: 'approved-revision', available: true };
  const capability = { status: 'ACTIVE', available: true };
  expect(isBusinessSkillAvailable(skill)).toBe(true);
  expect(isBusinessSkillAvailable({ ...skill, requiresManualUpdate: true })).toBe(false);
  expect(isBusinessSkillAvailable({ ...skill, available: false })).toBe(false);
  expect(isBusinessSkillAvailable({ ...skill, status: 'DISABLED' })).toBe(false);
  expect(isBusinessSkillAvailable({ ...skill, publishedRevisionId: undefined })).toBe(false);
  expect(isCapabilityAvailable(capability)).toBe(true);
  expect(isCapabilityAvailable({ ...capability, requiresManualUpdate: true })).toBe(false);
  expect(isCapabilityAvailable({ ...capability, available: false })).toBe(false);
  expect(isCapabilityAvailable({ ...capability, legacyScopePending: true })).toBe(false);
  expect(isCapabilityAvailable({ ...capability, status: 'DISABLED' })).toBe(false);
});
