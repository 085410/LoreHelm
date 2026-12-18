const base = require('../navigation/jest.config.cjs');
const transform = Object.values(base.transform)[0];
module.exports = {
  ...base,
  rootDir: '../..',
  testMatch: ['<rootDir>/test/streaming/*.test.cjs'],
  transform: {
    '^.+\\.[cm]?[jt]sx?$': [
      transform[0],
      {
        ...transform[1],
        plugins: [
          ({ types }) => ({
            visitor: {
              MetaProperty(path) {
                path.replaceWith(
                  types.objectExpression([
                    types.objectProperty(
                      types.identifier('env'),
                      types.objectExpression([
                        types.objectProperty(types.identifier('DEV'), types.booleanLiteral(false)),
                      ]),
                    ),
                  ]),
                );
              },
            },
          }),
        ],
      },
    ],
  },
};
