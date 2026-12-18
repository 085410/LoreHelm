const { classifyContractChange } = require('../../src/components/BusinessSkills/contracts');
const { capabilitySaveErrorMessage } = require('../../src/components/BusinessSkills/draft');
const { test, expect } = require('@jest/globals');

const previous = {
  toolName: 'query_air_quality',
  inputSchema: {
    type: 'object',
    properties: { time_expression: { type: 'string', description: '查询时间' } },
  },
};

test('identifies the exact default declaration that changed in the Hubei tool', () => {
  const current = {
    ...previous,
    inputSchema: {
      ...previous.inputSchema,
      properties: { time_expression: { type: 'string', description: '查询时间', default: '当前' } },
    },
  };
  expect(classifyContractChange(previous, current)).toEqual({
    compatible: false,
    diffs: [
      {
        kind: 'UNKNOWN',
        breaking: true,
        path: 'input.time_expression.default',
        before: '未声明',
        after: '"当前"',
      },
    ],
  });
});

test('compatible optional input additions stay distinguishable from breaking required changes', () => {
  const current = {
    ...previous,
    inputSchema: {
      ...previous.inputSchema,
      properties: { ...previous.inputSchema.properties, city: { type: 'string' } },
    },
  };
  expect(classifyContractChange(previous, current)).toMatchObject({
    compatible: true,
    diffs: [{ kind: 'OPTIONAL_INPUT_ADDED', path: 'input.city', breaking: false }],
  });
  expect(
    classifyContractChange(previous, {
      ...current,
      inputSchema: { ...current.inputSchema, required: ['city'] },
    }),
  ).toMatchObject({
    compatible: false,
    diffs: [{ kind: 'REQUIRED_INPUT_ADDED', path: 'input.city', breaking: true }],
  });
});

const messages = {
  fallback: '保存失败',
  contractChanged: '重新核对接口后保存',
  toolMissing: '刷新工具目录',
  versionConflict: '刷新最新业务能力',
  forbidden: '联系管理员确认权限',
  invalidSchema: '修正接口结构',
};

test.each([
  ['TOOL_CONTRACT_CONFLICT', messages.contractChanged],
  ['TOOL_NOT_FOUND', messages.toolMissing],
  ['MCP_NOT_FOUND', messages.toolMissing],
  ['VERSION_CONFLICT', messages.versionConflict],
  ['FORBIDDEN', messages.forbidden],
  ['INVALID_CONTRACT_SCHEMA', messages.invalidSchema],
])(
  'capability save %s explains the recovery action without raw server errors',
  (error, expected) => {
    expect(
      capabilitySaveErrorMessage(
        { response: { data: { error, message: 'internal details' } } },
        messages,
      ),
    ).toBe(expected);
  },
);

test('unexpected capability save errors use the localized fallback', () => {
  expect(capabilitySaveErrorMessage(new Error('internal details'), messages)).toBe(
    messages.fallback,
  );
  expect(capabilitySaveErrorMessage({ response: { data: null } }, messages)).toBe(
    messages.fallback,
  );
});
