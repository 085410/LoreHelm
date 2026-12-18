const {
  skillPublishErrorMessage,
  toSkillUpdatePayload,
} = require('../../src/components/BusinessSkills/draft');
const { test, expect } = globalThis;

const messages = {
  fallback: '发布失败',
  invalidCondition: '场景条件不可用',
  invalidOption: '条件选项不可用',
  invalidCapability: '能力配置不可用',
  capabilityRequired: '请选择工具能力',
};

test('shows the affected scenario when a publish option reference is invalid', () => {
  expect(
    skillPublishErrorMessage(
      {
        response: {
          data: {
            error: 'INVALID_CONDITION',
            field: 'resources.conditions.values',
            resourceName: '湖南空气质量业务规则',
          },
        },
      },
      messages,
    ),
  ).toBe('“湖南空气质量业务规则”：条件选项不可用');
});

test('keeps stable condition keys in the update request payload', () => {
  const payload = toSkillUpdatePayload({
    name: '大气数据获取技能',
    role: 'DATA_ACCESS',
    routingDescriptor: '获取空气质量数据',
    instructions: 'BASE',
    requiredCapabilities: [{ key: 'air-tools' }],
    resources: [
      {
        resourceKey: 'hunan-rule',
        name: '湖南空气质量业务规则',
        conditions: [{ dimensionKey: 'business-region', values: ['option-stable-hunan'] }],
        content: 'HUNAN',
        status: 'ACTIVE',
      },
    ],
  });
  expect(payload.resources?.[0].conditions?.[0].values).toEqual(['option-stable-hunan']);
  expect(payload).not.toHaveProperty('role');
  expect(payload.requiredCapabilities).toEqual([{ key: 'air-tools' }]);
});
