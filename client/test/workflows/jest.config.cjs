module.exports = {
  ...require('../overview/jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/test/workflows/*.test.cjs'],
  moduleNameMapper: {
    '\\.css$': '<rootDir>/test/workflows/style.cjs',
    '^~/(.*)$': '<rootDir>/src/$1',
  },
};
