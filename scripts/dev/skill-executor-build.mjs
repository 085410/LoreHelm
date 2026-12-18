import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const api = path.join(root, 'packages/api');
const require = createRequire(path.join(api, 'package.json'));
const { build } = await import(pathToFileURL(require.resolve('tsdown')).href);
const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir)) {
  throw new Error('Supply an absolute deployment output directory outside the source tree.');
}
if (outDir === root || outDir.startsWith(root + path.sep)) {
  throw new Error('Deployment builds must not replace the running workspace dist directories.');
}
process.chdir(api);
await build({
  config: false,
  entry: { executor: 'src/skillExecutor.ts' },
  format: ['cjs'],
  platform: 'node',
  target: 'node24',
  dts: false,
  outDir,
  clean: false,
  sourcemap: false,
  deps: { alwaysBundle: () => true, onlyBundle: false },
});
