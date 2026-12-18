module.exports = {
  ...require('../markdown/jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/test/knowledge/*.test.cjs'],
  moduleNameMapper: { '^~/(.*)$': '<rootDir>/src/$1' },
};
