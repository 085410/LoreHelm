import { recordSkillEvidence, skillEvidence, redactSkillOutput } from '../../src/sandbox/evidence';
test('deep encoded JSON cannot bypass credential redaction; only sandbox export is blocked', () => {
  let nested: object = { api_key: 'never-export-this-secret' };
  for (let i = 0; i < 40; i++) nested = { next: nested };
  const text = JSON.stringify(nested),
    scope = {};
  expect(() =>
    recordSkillEvidence(scope, 'deep', { result: { content: [{ type: 'text', text }] } }),
  ).not.toThrow();
  expect(() => skillEvidence(scope)).toThrow('SKILL_DATA_INPUT_TOO_LARGE');
  expect(redactSkillOutput(text)).toBe('[OUTPUT_REDACTION_LIMIT]');
  expect(redactSkillOutput('NameError: missing_chart')).toBe('NameError: missing_chart');
});
