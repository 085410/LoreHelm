module.exports = {
  ...require('../overview/jest.config.cjs'),
  rootDir: '../..',
  moduleNameMapper: { '\\.css$': '<rootDir>/test/workflows/style.cjs', '^~/(.*)$': '<rootDir>/src/$1' },
  testMatch: ['<rootDir>/test/mcp/*.test.cjs'],
};
