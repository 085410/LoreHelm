import JSZip from 'jszip';
import { readPluginZip, verifyPluginPackage, sha256 } from '../../src/plugins/archive';
import { fixturePackage } from './fixture';

test('verifies every fixed-version file; detects digest and missing-file failures', async () => {
  const fixture = await fixturePackage();
  const verified = await verifyPluginPackage(fixture.bytes, fixture.manifest);
  expect(verified.requirements).toMatchObject({ mode: 'INSTRUCTIONS', licenseStatus: 'DECLARED' });
  expect(verified.files.get('SKILL.md')).toEqual(fixture.files.get('SKILL.md'));
  const altered = structuredClone(fixture.manifest);
  altered.files[0].sha256 = '0'.repeat(64);
  await expect(verifyPluginPackage(fixture.bytes, altered)).rejects.toMatchObject({
    code: 'FILE_DIGEST_MISMATCH',
  });
  await expect(
    verifyPluginPackage(fixture.bytes, {
      ...fixture.manifest,
      files: fixture.manifest.files.slice(1),
    }),
  ).rejects.toMatchObject({ code: 'PACKAGE_FILE_LIST_MISMATCH' });
});
test.each(['../escape', '/absolute', 'a\\b', 'a/../escape'])(
  'rejects unsafe ZIP path %s',
  async (name) => {
    const zip = new JSZip();
    zip.file(name, 'fixture');
    await expect(
      readPluginZip(await zip.generateAsync({ type: 'nodebuffer' })),
    ).rejects.toBeDefined();
  },
);
test('rejects symlinks, conflicting paths, excessive entries and expansion bombs', async () => {
  const link = new JSZip();
  link.file('link', '/etc/passwd', { unixPermissions: 0o120777 });
  await expect(
    readPluginZip(await link.generateAsync({ type: 'nodebuffer', platform: 'UNIX' })),
  ).rejects.toMatchObject({ code: 'PACKAGE_LINK_OR_SPECIAL_FILE' });
  const conflict = new JSZip();
  conflict.file('A', 'a');
  conflict.file('a', 'b');
  await expect(
    readPluginZip(await conflict.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toMatchObject({ code: 'PACKAGE_PATH_CONFLICT' });
  const many = new JSZip();
  for (let i = 0; i < 513; i++) many.file('file' + i, 'a');
  await expect(
    readPluginZip(await many.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toMatchObject({ code: 'PACKAGE_ENTRY_LIMIT' });
  const bomb = new JSZip();
  bomb.file('large', 'A'.repeat(3 * 1024 * 1024));
  await expect(
    readPluginZip(await bomb.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })),
  ).rejects.toMatchObject({ code: 'PACKAGE_EXPANSION_LIMIT' });
});
test('scripts stay inert and are classified as unready for execution', async () => {
  const fixture = await fixturePackage('1.0.0', true);
  const result = await verifyPluginPackage(fixture.bytes, fixture.manifest);
  expect(result.requirements).toMatchObject({
    mode: 'EXECUTION',
    reasons: ['SCRIPT_EXECUTION_REQUIRED'],
  });
});
test('nested host dependency declarations cannot be mistaken for instruction-only readiness', async () => {
  const zip = new JSZip();
  const body = Buffer.from(
    '---\nname: fixture\nlicense: MIT\nmetadata:\n  host:\n    requires:\n      bins: [python3]\n---\nFollow this method.\n',
  );
  zip.file('SKILL.md', body);
  const result = await verifyPluginPackage(await zip.generateAsync({ type: 'nodebuffer' }), {
    version: '1.0.0',
    count: 1,
    files: [{ path: 'SKILL.md', size: body.length, sha256: sha256(body) }],
  });
  expect(result.requirements.mode).toBe('EXECUTION');
  expect(result.requirements.reasons).toContain('DEPENDENCIES_UNVERIFIED');
});
test('cancellation rejects before ZIP processing', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    readPluginZip((await fixturePackage()).bytes, controller.signal),
  ).rejects.toMatchObject({ code: 'PACKAGE_CANCELLED_OR_TIMEOUT' });
});
test('accepts only the observed auxiliary _meta.json, never arbitrary unlisted files', async () => {
  const fixture = await fixturePackage();
  const zip = await JSZip.loadAsync(fixture.bytes);
  zip.file('_meta.json', JSON.stringify({ slug: 'fixture-plugin', version: '1.0.0' }));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  await expect(
    verifyPluginPackage(bytes, fixture.manifest, undefined, 'fixture-plugin'),
  ).resolves.toHaveProperty('digest');
  await expect(
    verifyPluginPackage(bytes, fixture.manifest, undefined, 'other-plugin'),
  ).rejects.toMatchObject({ code: 'PACKAGE_METADATA_INVALID' });
  zip.file('unlisted.js', 'throw new Error("never execute")');
  await expect(
    verifyPluginPackage(await zip.generateAsync({ type: 'nodebuffer' }), fixture.manifest),
  ).rejects.toMatchObject({ code: 'PACKAGE_FILE_LIST_MISMATCH' });
});
