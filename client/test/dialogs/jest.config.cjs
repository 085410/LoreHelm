module.exports = {
  ...require('../avatars/jest.config.cjs'),
  rootDir: '../..',
  moduleNameMapper: {
    '\\.(css)$': '<rootDir>/test/workflows/style.cjs',
    '^~/utils/?$': '<rootDir>/../packages/client/src/utils/utils.ts',
    '^~/hooks$': '<rootDir>/../packages/client/src/hooks/index.ts',
    '^~/(.*)$': '<rootDir>/src/$1',
  },
  testMatch: ['<rootDir>/test/dialogs/*.test.cjs'],
};
