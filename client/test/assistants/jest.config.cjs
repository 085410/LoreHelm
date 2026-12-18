module.exports = {
  ...require('../avatars/jest.config.cjs'),
  rootDir: '../..',
  transformIgnorePatterns: ['/node_modules/(?!sse.js/)'],
  testMatch: ['<rootDir>/test/assistants/*.test.cjs'],
};
