import { z } from 'zod';
import yauzl from 'yauzl';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { PluginManifest, PluginRequirements } from '@lorehelm/data-provider';
import { parseSkillMarkdown } from '~/skills/parse';
import { PluginError } from './errors';

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function declaredRuntimeRequirements(root: object): boolean {
  const pending: Array<{ value: object; depth: number }> = [{ value: root, depth: 0 }];
  const seen = new Set<object>();
  let fields = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (item.depth > 8 || seen.has(item.value)) return true;
    seen.add(item.value);
    const entries: Array<[string, unknown]> = Object.entries(item.value);
    for (const [key, value] of entries) {
      if (++fields > 1000) return true;
      if (
        /^(?:requires?|dependencies|install|allowed.tools|mcp|permissions?|tools|bins|env|runtime|host)$/i.test(
          key,
        ) &&
        value != null &&
        value !== false
      )
        return true;
      if (value && typeof value === 'object') pending.push({ value, depth: item.depth + 1 });
    }
  }
  return false;
}
export function pluginPath(value: string): string {
  if (
    !value ||
    value.length > 240 ||
    /[\\:]/.test(value) ||
    Array.from(value).some((char) => char.charCodeAt(0) < 32) ||
    value.startsWith('/') ||
    value.normalize('NFC') !== value ||
    value.split('/').some((v) => !v || v === '.' || v === '..') ||
    path.posix.normalize(value) !== value
  )
    throw new PluginError('PACKAGE_PATH_INVALID');
  return value;
}
export async function readPluginZip(
  bytes: Buffer,
  signal?: AbortSignal,
  onlyPath?: string,
): Promise<Map<string, Buffer>> {
  if (bytes.length > 20 * 1024 * 1024) throw new PluginError('PACKAGE_TOO_LARGE');
  const cancellation = AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]);
  return new Promise((resolve, reject) => {
    const files = new Map<string, Buffer>();
    const paths = new Map<string, boolean>();
    let total = 0;
    let entries = 0;
    let zip: yauzl.ZipFile | undefined;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      cancellation.removeEventListener('abort', abort);
      zip?.close();
      if (error) reject(error);
      else resolve(files);
    };
    const abort = () => finish(new PluginError('PACKAGE_CANCELLED_OR_TIMEOUT'));
    cancellation.addEventListener('abort', abort, { once: true });
    if (cancellation.aborted) return abort();
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, opened) => {
        if (error || !opened) return finish(new PluginError('PACKAGE_ZIP_INVALID'));
        zip = opened;
        if (finished) {
          zip.close();
          return;
        }
        zip.on('error', () => finish(new PluginError('PACKAGE_ZIP_INVALID')));
        zip.on('end', () => {
          for (const [name, directory] of paths) {
            const segments = name.split('/');
            segments.pop();
            while (segments.length) {
              if (paths.get(segments.join('/')) === false)
                return finish(new PluginError('PACKAGE_PATH_CONFLICT'));
              segments.pop();
            }
            if (directory && files.has(name))
              return finish(new PluginError('PACKAGE_PATH_CONFLICT'));
          }
          finish();
        });
        zip.on('entry', (entry: yauzl.Entry) => {
          try {
            if (++entries > 512) throw new PluginError('PACKAGE_ENTRY_LIMIT');
            const directory = entry.fileName.endsWith('/');
            const name = pluginPath(directory ? entry.fileName.slice(0, -1) : entry.fileName);
            const folded = name.toLocaleLowerCase('en-US');
            if (paths.has(folded)) throw new PluginError('PACKAGE_PATH_CONFLICT');
            paths.set(folded, directory);
            const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
            if (
              (mode && mode !== 0x8000 && mode !== 0x4000) ||
              (directory && mode === 0x8000) ||
              (!directory && mode === 0x4000)
            )
              throw new PluginError('PACKAGE_LINK_OR_SPECIAL_FILE');
            if (entry.generalPurposeBitFlag & 1) throw new PluginError('PACKAGE_ENCRYPTED');
            if (
              entry.uncompressedSize > 8 * 1024 * 1024 ||
              total + entry.uncompressedSize > 50 * 1024 * 1024 ||
              entry.uncompressedSize > Math.max(1, entry.compressedSize) * 200
            )
              throw new PluginError('PACKAGE_EXPANSION_LIMIT');
            total += entry.uncompressedSize;
            if (directory || (onlyPath && name !== onlyPath)) {
              zip!.readEntry();
              return;
            }
            zip!.openReadStream(entry, (streamError, stream) => {
              if (streamError || !stream) return finish(new PluginError('PACKAGE_ZIP_INVALID'));
              const chunks: Buffer[] = [];
              let count = 0;
              stream.on('data', (chunk: Buffer) => {
                count += chunk.length;
                if (
                  count > entry.uncompressedSize ||
                  count > 8 * 1024 * 1024 ||
                  cancellation.aborted
                ) {
                  stream.destroy();
                  finish(new PluginError('PACKAGE_EXPANSION_LIMIT'));
                  return;
                }
                chunks.push(chunk);
              });
              stream.on('error', () => finish(new PluginError('PACKAGE_ZIP_INVALID')));
              stream.on('end', () => {
                if (finished) return;
                if (count !== entry.uncompressedSize)
                  return finish(new PluginError('PACKAGE_ZIP_INVALID'));
                files.set(name, Buffer.concat(chunks));
                zip!.readEntry();
              });
            });
          } catch (error) {
            finish(error instanceof PluginError ? error : new PluginError('PACKAGE_ZIP_INVALID'));
          }
        });
        zip.readEntry();
      },
    );
  });
}
export async function verifyPluginPackage(
  bytes: Buffer,
  manifest: PluginManifest,
  signal?: AbortSignal,
  externalId?: string,
): Promise<{ files: Map<string, Buffer>; digest: string; requirements: PluginRequirements }> {
  const files = await readPluginZip(bytes, signal);
  const seen = new Set<string>();
  const metadata = files.get('_meta.json');
  const metadataListed = manifest.files.some((file) => file.path === '_meta.json');
  const payloadCount = files.size - (metadata && !metadataListed ? 1 : 0);
  if (metadata) {
    if (metadata.length > 8192) throw new PluginError('PACKAGE_METADATA_INVALID');
    try {
      const parsed = z
        .object({ slug: z.string(), version: z.string() })
        .parse(JSON.parse(metadata.toString('utf8')));
      if (parsed.version !== manifest.version || (externalId && parsed.slug !== externalId))
        throw new Error('mismatch');
    } catch {
      throw new PluginError('PACKAGE_METADATA_INVALID');
    }
  }
  if (manifest.files.length !== payloadCount || manifest.count !== payloadCount)
    throw new PluginError('PACKAGE_FILE_LIST_MISMATCH');
  for (const expected of manifest.files) {
    pluginPath(expected.path);
    if (seen.has(expected.path.toLowerCase())) throw new PluginError('PACKAGE_PATH_CONFLICT');
    seen.add(expected.path.toLowerCase());
    const buffer = files.get(expected.path);
    if (!buffer || buffer.length !== expected.size || sha256(buffer) !== expected.sha256)
      throw new PluginError('FILE_DIGEST_MISMATCH');
  }
  const body = files.get('SKILL.md');
  if (!body || !body.length || body.length > 256 * 1024)
    throw new PluginError('SKILL_FILE_MISSING_OR_TOO_LARGE');
  const parsed = parseSkillMarkdown(body.toString('utf8'));
  if (parsed.parseError) throw new PluginError('SKILL_FRONTMATTER_INVALID');
  const front = z
    .object({
      license: z.string().max(200).optional(),
      compatibility: z.string().max(2000).optional(),
    })
    .passthrough()
    .parse(parsed.frontmatter ?? {});
  const names = [...files.keys()];
  const dependencies = names.filter((p) =>
    /(?:^|\/)(?:requirements[^/]*\.txt|package\.json|pyproject\.toml|uv\.lock|Pipfile|environment\.ya?ml)$/.test(
      p,
    ),
  );
  const hasCode =
    /```/.test(body.toString('utf8')) ||
    names.some(
      (p) =>
        /^scripts\//i.test(p) ||
        /\.(?:py|js|ts|sh|bash|ps1|exe|so|wasm|jar|rb|go|php|bin)$/i.test(p),
    );
  const declaresDependencies = declaredRuntimeRequirements(front);
  const hostUnsupported = Boolean(
    front.compatibility && !/^LoreHelm instructions$/i.test(front.compatibility),
  );
  const externalService =
    /https?:\/\/|\b(?:API_KEY|api key|curl|wget|pip install|npm install|bash_tool|execute_code|python3?\b|node\s)/i.test(
      body.toString('utf8'),
    );
  const reasons: string[] = [];
  if (hasCode) reasons.push('SCRIPT_EXECUTION_REQUIRED');
  if (dependencies.length || declaresDependencies) reasons.push('DEPENDENCIES_UNVERIFIED');
  if (hostUnsupported) reasons.push('HOST_UNSUPPORTED');
  if (externalService) reasons.push('EXTERNAL_REQUIREMENTS_UNVERIFIED');
  const license =
    front.license ??
    (names.some((p) => /(^|\/)licen[cs]e(?:\.[^/]*)?$/i.test(p)) ? 'LICENSE_FILE' : null);
  if (!license) reasons.push('LICENSE_UNKNOWN');
  const requirements: PluginRequirements = {
    mode:
      hasCode || dependencies.length || declaresDependencies || externalService
        ? 'EXECUTION'
        : 'INSTRUCTIONS',
    dependencies,
    reasons,
    compatible: !hostUnsupported,
    license,
    licenseStatus: license ? 'DECLARED' : 'UNKNOWN',
  };
  return { files, digest: sha256(bytes), requirements };
}
