const base = require('../navigation/jest.config.cjs');
module.exports = {
  ...base,
  rootDir: '../..',
  transform: { '^.+\\.[cm]?[jt]sx?$': Object.values(base.transform)[0] },
  testMatch: ['<rootDir>/test/mobile/*.test.cjs'],
};
