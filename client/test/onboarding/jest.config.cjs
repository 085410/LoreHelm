module.exports = {
  ...require('../avatars/jest.config.cjs'),
  rootDir: '../..',
  moduleNameMapper: {
    '^~/svgs$': '<rootDir>/../packages/client/src/svgs/index.ts',
    ...require('../navigation/jest.config.cjs').moduleNameMapper,
  },
  testMatch: ['<rootDir>/test/onboarding/*.test.cjs'],
};
