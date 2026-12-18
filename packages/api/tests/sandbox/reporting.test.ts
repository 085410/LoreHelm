import {
  assertReportExportMode,
  skillReportOptions,
  skillReportPlan,
} from '../../src/sandbox/reporting';
import { file } from './fixtures';

test('new report exports cannot bypass native rendering while inspections and original-file tasks remain available', () => {
  const presentation = file('presentation.json', Buffer.from('{}'));
  const data = file('data/admitted.json', Buffer.from('{}'));
  const original = file('files/owned.docx', Buffer.from('controlled original'));
  for (const inputs of [[presentation], [presentation, data]]) {
    expect(() => assertReportExportMode(['report.pdf'], inputs)).toThrow('REPORT_MODE_REQUIRED');
    expect(() => assertReportExportMode(['report.docx'], inputs)).toThrow('REPORT_MODE_REQUIRED');
    expect(() => assertReportExportMode([], inputs)).not.toThrow();
    expect(() => assertReportExportMode(['processed.xlsx'], inputs)).not.toThrow();
    expect(() => assertReportExportMode(['report.pdf'], [...inputs, original])).not.toThrow();
  }
  expect(() => assertReportExportMode(['custom.pdf'], [data])).not.toThrow();
  expect(() => assertReportExportMode(['custom.pdf'], [])).not.toThrow();
});

test('report content and source bindings are immutable data, never interpolated Python', () => {
  const report = skillReportOptions.parse({
    title: '中文报告',
    markdown: '\n"; __import__("os").system("DO_NOT_RUN") #\n',
    tables: [
      { index: 0, sourceToolCallId: 'admitted-call', columns: [{ key: 'value', label: '数值' }] },
    ],
  });
  const plan = skillReportPlan(report, ['中文报告.docx', '中文报告.pdf'], 'call-1');
  expect(plan.code).not.toContain('DO_NOT_RUN');
  expect(plan.code).not.toContain('admitted-call');
  expect(JSON.parse(Buffer.from(plan.input.bytes, 'base64').toString())).toMatchObject({
    ...report,
    pdf: true,
    output: '/workspace/output/中文报告.docx',
  });
  expect(plan.input.path).toMatch(/^report-[a-f0-9]{32}\.json$/);
  expect(plan.input).toEqual(
    skillReportPlan(report, ['中文报告.docx', '中文报告.pdf'], 'call-1').input,
  );
  expect(plan.input.path).not.toBe(
    skillReportPlan(report, ['中文报告.docx'], 'other-call').input.path,
  );
});

test.each([
  [],
  ['../escape.pdf'],
  ['/workspace/report.pdf'],
  ['report.xlsx'],
  ['a.docx', 'b.pdf'],
  ['a.pdf', 'a.pdf'],
])('rejects invalid output selection %j', (...outputs) => {
  expect(() =>
    skillReportPlan(skillReportOptions.parse({ title: 'Fixture' }), outputs, 'call'),
  ).toThrow('REPORT_OUTPUTS_INVALID');
});

test('two bindings cannot silently replace the same table', () => {
  const binding = { index: 0, sourceToolCallId: 'call', columns: [{ key: 'key', label: 'label' }] };
  expect(() =>
    skillReportPlan(
      skillReportOptions.parse({ title: 'Fixture', tables: [binding, binding] }),
      ['a.pdf'],
      'call',
    ),
  ).toThrow('REPORT_TABLE_BINDING_DUPLICATE');
});
