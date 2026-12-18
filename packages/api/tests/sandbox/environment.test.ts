import { skillExecutionEnvironment } from '../../src/sandbox/environment';
import { health } from './fixtures';

test('verified capabilities explain the correct interpreter and existing PDF conversion path', () => {
  const info = skillExecutionEnvironment(health);
  expect(info).toContain('docx=1.2.0');
  expect(info).toContain('sys.executable');
  expect(info).toContain('separate system interpreter');
  expect(info).toContain('internal supervisor');
  expect(info).toContain('/usr/bin/libreoffice');
  expect(info).toContain('uuid.uuid4().hex');
  expect(info).toContain('output_files in the SAME call');
  expect(info).toContain('At most 6 calls');
  expect(info).toContain('not previous assistant prose');
  expect(info).toContain('LOSSLESS_ROWS_V1');
  expect(info).not.toContain('reportlab=');
});

test.each([undefined, { ...health, ready: false }, { ...health, imageId: undefined }])(
  'missing/unverified profile never claims PDF or dependency readiness',
  (input) => {
    const info = skillExecutionEnvironment(input);
    expect(info).toContain('unverified/unavailable');
    expect(info).not.toContain('Verified PDF generation');
  },
);

test('unrelated backend fields and arbitrary dependency metadata are not exposed to the model', () => {
  const info = skillExecutionEnvironment({
    ...health,
    reason: 'secret-token',
    dependencies: { ...health.dependencies, privateKey: 'secret-token', numpy: 'https://private' },
  });
  expect(info).not.toContain('secret-token');
  expect(info).not.toContain('https://private');
});

test('template editing retains original sections and run styles rather than rebuilding a report', () => {
  const info = skillExecutionEnvironment(health);
  expect(info).toContain('open the ORIGINAL DOCX');
  expect(info).toContain('FIRST read /inputs/manifest.json');
  expect(info).toContain('filename is a display name, NOT a filesystem path');
  expect(info).toContain('every w:sectPr');
  expect(info).toContain('retain ALL sections');
  expect(info).toContain('without resetting paragraph.text or cell.text');
  expect(info).toContain('never eval template expressions');
  expect(info).toContain('Missing original fonts may be substituted');
  expect(info).not.toContain('verifies checksum-pinned Noto Emoji');
  expect(
    skillExecutionEnvironment({
      ...health,
      dependencies: { ...health.dependencies, 'noto-emoji': '3.002' },
    }),
  ).toContain('monochrome outline glyphs and their actual PDF font embedding');
});
