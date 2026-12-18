import { getChatModelClass, Providers } from '@librechat/agents';
jest.mock('@langchain/mistralai', () => ({}));
import { businessSkillClassificationParameters } from '../runtime/model';

test('classification adapters project only documented parameter capabilities', () => {
  expect(businessSkillClassificationParameters('deepseek', 'deepseek-flash', 'deepseek')).toEqual({
    response_format: { type: 'json_object' },
    temperature: 0,
    thinking: { type: 'disabled' },
  });
  expect(businessSkillClassificationParameters('custom', 'qwen-plus', 'alibaba-bailian')).toEqual({
    response_format: { type: 'json_object' },
    temperature: 0,
    enable_thinking: false,
  });
  expect(
    businessSkillClassificationParameters('custom', 'deepseek-v4-flash', 'alibaba-bailian'),
  ).toEqual({
    response_format: { type: 'json_object' },
    temperature: 0,
    enable_thinking: false,
  });
  expect(
    businessSkillClassificationParameters('custom', 'deepseek-v3.2', 'alibaba-bailian'),
  ).toEqual({
    temperature: 0,
    enable_thinking: false,
  });
  expect(businessSkillClassificationParameters('custom', 'deepseek-r1', 'alibaba-bailian')).toEqual(
    {},
  );
  expect(businessSkillClassificationParameters('custom', 'unverified-model', 'unverified')).toEqual(
    {},
  );
});

test('actual OpenAI-compatible adapter keeps classification JSON out of independent MAIN/title config', () => {
  const Model = getChatModelClass(Providers.OPENAI);
  const parameters = businessSkillClassificationParameters(
    'custom',
    'qwen-plus',
    'alibaba-bailian',
  );
  const classification = new Model({
    apiKey: 'offline-fixture',
    model: 'qwen-plus',
    temperature: parameters.temperature as number,
    modelKwargs: {
      response_format: parameters.response_format,
      enable_thinking: parameters.enable_thinking,
    },
  });
  const main = new Model({ apiKey: 'offline-fixture', model: 'qwen-plus', temperature: 0.7 });
  expect(classification.invocationParams()).toMatchObject({
    temperature: 0,
    response_format: { type: 'json_object' },
    enable_thinking: false,
  });
  expect(main.invocationParams()).toMatchObject({ temperature: 0.7 });
  expect(main.invocationParams().response_format).toBeUndefined();
  expect(main.invocationParams().enable_thinking).toBeUndefined();
});
