const { test, expect } = require('@jest/globals');
const {
  knowledgeCatalogsPollingInterval,
} = require('../../src/data-provider/KnowledgeBases/indexing');

const catalog = (status, currentVersion = 1) => [
  {
    version: 2,
    materializations: [{ status, currentVersion, targetVersion: 2 }],
  },
];

test('continues polling when the first refresh precedes the background SYNCING state', () => {
  expect(knowledgeCatalogsPollingInterval(catalog('IDLE'))).toBe(5000);
  expect(knowledgeCatalogsPollingInterval(catalog('SYNCING'))).toBe(2000);
  expect(knowledgeCatalogsPollingInterval(catalog('SYNCED', 2))).toBe(false);
});

test('failed and current versions stop polling, while another active tenant keeps it running', () => {
  expect(knowledgeCatalogsPollingInterval(catalog('FAILED'))).toBe(false);
  expect(knowledgeCatalogsPollingInterval(catalog('IDLE', 2))).toBe(false);
  expect(knowledgeCatalogsPollingInterval(undefined)).toBe(false);
  expect(knowledgeCatalogsPollingInterval([...catalog('FAILED'), ...catalog('SYNCING')])).toBe(
    2000,
  );
});
