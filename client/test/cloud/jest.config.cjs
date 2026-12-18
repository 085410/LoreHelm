module.exports = {
  ...require('../audit/jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/test/cloud/*.test.cjs'],
};
