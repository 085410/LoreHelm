module.exports = {
  ...require('../navigation/jest.config.cjs'),
  rootDir: '../..',
  transform: {
    '^.+\\.[cm]?[jt]sx?$': Object.values(require('../navigation/jest.config.cjs').transform)[0],
  },
  testMatch: ['<rootDir>/test/avatars/*.test.cjs'],
};
