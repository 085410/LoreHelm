module.exports = {
  ...require('../overview/jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/test/plugins/*.test.cjs'],
  moduleNameMapper: {
    '^~/utils/?$': '<rootDir>/../packages/client/src/utils/utils.ts',
    '^~/(.*)$': '<rootDir>/src/$1',
  },
};
