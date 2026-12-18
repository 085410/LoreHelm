module.exports = {
  ...require('../../jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/integrations/*.test.ts'],
  moduleNameMapper: {
    ...require('../../jest.config.cjs').moduleNameMapper,
    '^compression$': require.resolve('compression', {
      paths: [require('node:path').resolve(__dirname, '../../../../api')],
    }),
  },
  transformIgnorePatterns: ['/node_modules/(?!marked/)'],
};
