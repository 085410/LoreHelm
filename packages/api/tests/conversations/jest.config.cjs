module.exports = {
  ...require('../../jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/conversations/*.test.ts'],
  transformIgnorePatterns: ['/node_modules/(?!marked/)'],
};
