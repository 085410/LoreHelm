const { withMCPIdentity } = require('../../src/utils/mcpIdentity');
const { MCPServiceIdentifierSchema } = require('@lorehelm/data-provider');

test.each(['serverName', 'key'])('explicit %s stays independent of business name', (field) => {
  const update = { name: '湖南空气质量', config: { title: '湖南空气质量' } };
  const create = withMCPIdentity(update, field, ' hunan-air-quality ');
  expect(create[field]).toBe('hunan-air-quality');
  expect(create.name).toBe('湖南空气质量');
  expect(create.config.title).toBe('湖南空气质量');
  expect(update).not.toHaveProperty('serverName');
  expect(update).not.toHaveProperty('key');
});

test.each(['hunan-air-quality', 'region.air_quality', 'a', '1', 'a'.repeat(128)])(
  'service identifier accepts %s',
  (value) => expect(MCPServiceIdentifierSchema.safeParse(value).success).toBe(true),
);

test.each([
  '',
  '湖南空气质量',
  'Hunan-Air',
  '-hunan',
  'hunan.',
  'a_mcp_b',
  'a'.repeat(129),
  'constructor',
  'prototype',
  'then',
])('service identifier rejects %s', (value) =>
  expect(MCPServiceIdentifierSchema.safeParse(value).success).toBe(false),
);
