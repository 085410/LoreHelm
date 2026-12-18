module.exports = {
  ...require('../overview/jest.config.cjs'),
  rootDir: '../..',
  testMatch: ['<rootDir>/test/businessSkills/*.test.cjs'],
};
