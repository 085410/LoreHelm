module.exports = {
  ...require('../navigation/jest.config.cjs'),
  rootDir: '../..',
  transformIgnorePatterns: ['/node_modules/(?!echarts/|echarts-for-react/|zrender/)'],
  transform: {
    '^.+\\.[cm]?[jt]sx?$': Object.values(require('../navigation/jest.config.cjs').transform)[0],
  },
  testMatch: ['<rootDir>/test/performance/*.test.cjs'],
};
