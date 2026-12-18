import JSZip from 'jszip';
import type { PluginTransport } from '../../src/plugins/http';
import { sha256 } from '../../src/plugins/archive';

export async function fixturePackage(version = '1.0.0', script = false, slug = 'fixture-plugin') {
  const skill = Buffer.from(
    '---\nname: fixture-method\ndescription: Fixture domain instructions\nlicense: MIT\n---\nUse the reference to structure the response.\n',
  );
  const files = new Map([
    ['SKILL.md', skill],
    [
      'references/method.md',
      Buffer.from('Fixture reference: group findings by source. ' + version),
    ],
    [
      'elements-of-style/composition.md',
      Buffer.from(
        'Fixture custom reference folder. ' +
          version +
          '\n' +
          Array.from(
            { length: 150 },
            (_, index) => `Line ${index + 2}: ${'fixture '.repeat(35)}`,
          ).join('\n'),
      ),
    ],
  ]);
  if (script)
    files.set('scripts/run.py', Buffer.from('raise RuntimeError("fixture script must never run")'));
  const zip = new JSZip();
  for (const [name, body] of files) zip.file(name, body);
  const bytes = await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' });
  const manifest = {
    version,
    count: files.size,
    files: [...files].map(([path, body]) => ({ path, size: body.length, sha256: sha256(body) })),
  };
  const transport: PluginTransport = async (raw) => {
    const url = new URL(raw);
    if (url.pathname === '/api/v1/download') return bytes;
    if (url.pathname.endsWith('/files')) return Buffer.from(JSON.stringify(manifest));
    if (url.pathname.endsWith('/file')) return skill;
    if (url.pathname.endsWith('/versions'))
      return Buffer.from(
        JSON.stringify({ slug, versions: [{ version, versionId: 1, changelog: 'Fixture only' }] }),
      );
    return Buffer.from(
      JSON.stringify({
        skill: {
          slug,
          displayName: 'Fixture Plugin',
          summary: 'Fixture only',
          source: 'community',
          category: 'data-analysis',
        },
        latestVersion: { version },
        owner: { handle: 'fixture', displayName: 'Fixture Author' },
      }),
    );
  };
  return { bytes, manifest, files, transport };
}
