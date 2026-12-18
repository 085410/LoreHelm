module.exports = {
  ...require('../markdown/jest.config.cjs'),
  rootDir: '../..',
  transform: {
    '^.+\\.[cm]?[jt]sx?$': Object.values(require('../markdown/jest.config.cjs').transform)[0],
  },
  testMatch: ['<rootDir>/test/overview/*.test.cjs'],
  moduleNameMapper: { '^~/(.*)$': '<rootDir>/src/$1' },
};
