module.exports = {
  ...require('../markdown/jest.config.cjs'),
  rootDir: '../..',
  setupFilesAfterEnv: ['<rootDir>/test/audit/setup.cjs'],
  transform: {
    '^.+\\.[cm]?[jt]sx?$': Object.values(require('../markdown/jest.config.cjs').transform)[0],
  },
  testMatch: ['<rootDir>/test/audit/*.test.cjs'],
  moduleNameMapper: { '^~/(.*)$': '<rootDir>/src/$1' },
};
