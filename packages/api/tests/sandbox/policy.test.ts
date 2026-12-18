import { personalSkillExecutionEnabled } from '../../src/sandbox/policy';

test.each([undefined, '', 'false', '1', 'TRUE'])(
  'personal execution requires an explicit operator opt-in: %s',
  (value) => {
    expect(personalSkillExecutionEnabled({ SKILL_EXECUTOR_ENABLED: value })).toBe(false);
  },
);
test('explicit local enablement is independent of backend readiness and legacy Code API', () => {
  expect(personalSkillExecutionEnabled({ SKILL_EXECUTOR_ENABLED: 'true' })).toBe(true);
});
