module.exports = {
  rootDir: '../..',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/auth/*.test.cjs'],
  moduleNameMapper: { '^~/(.*)$': '<rootDir>/$1' },
};
