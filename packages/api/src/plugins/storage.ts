import path from 'node:path';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, link, unlink } from 'node:fs/promises';
import { PluginError } from './errors';
import { sha256 } from './archive';

export class PluginStorage {
  constructor(
    private readonly root: string = path.resolve(
      process.env.PLUGIN_PACKAGE_DIR ?? 'data/plugin-packages',
    ),
  ) {}

  private file(digest: string): string {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new PluginError('PACKAGE_STORAGE_INVALID', 500);
    return path.join(this.root, digest + '.zip');
  }

  async save(digest: string, bytes: Buffer): Promise<void> {
    if (sha256(bytes) !== digest) throw new PluginError('PACKAGE_DIGEST_MISMATCH');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.root, '.' + randomUUID() + '.tmp');
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temporary, this.file(digest));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        await this.read(digest);
      }
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async read(digest: string): Promise<Buffer> {
    const handle = await open(this.file(digest), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 20 * 1024 * 1024)
        throw new PluginError('PACKAGE_STORAGE_INVALID');
      const bytes = await readFile(handle);
      if (sha256(bytes) !== digest) throw new PluginError('PACKAGE_DIGEST_MISMATCH');
      return bytes;
    } finally {
      await handle.close();
    }
  }
}
