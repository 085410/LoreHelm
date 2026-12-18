import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const api = require(path.join(root, 'packages/api/dist/index.cjs'));
const work = path.join(root, '.git/codex-model-catalog-browser');
fs.mkdirSync(work, { recursive: true });
const records = [
  {
    providerId: 'custom_111111111111111111111111',
    displayName: '白山智算',
    baseURL: 'https://example.com/v1',
    discoveredModels: [
      'BAAI/bge-m3',
      'DeepSeek-R1-0528',
      'DeepSeek-R1-0528-Qwen3-8B',
      'DeepSeek-R1-Distill-Qwen-14B',
      'DeepSeek-V3',
      'DeepSeek-V3.2',
      'DeepSeek-V4-Flash',
      'glm-4.6',
      'glm-5.2',
      'glm-5-3-flash-260828',
    ],
    enabledModels: ['DeepSeek-V4-Flash', 'DeepSeek-V3.2'],
  },
  {
    providerId: 'custom_222222222222222222222222',
    displayName: 'CherryIN',
    baseURL: 'https://open.cherryin.net/v1',
    discoveredModels: ['openai/gpt-5.6-luna', 'qwen/qwen3.8-flash'],
    enabledModels: ['qwen/qwen3.8-flash'],
    iconURL: '/assets/cherry.svg',
    modelMetadata: {
      'openai/gpt-5.6-luna': {
        capacities: {},
        capabilities: {},
        protocols: { supported: ['responses', 'anthropic'], source: 'API' },
      },
      'qwen/qwen3.8-flash': {
        capacities: {},
        capabilities: {},
        protocols: { supported: ['chat-completions', 'anthropic'], source: 'API' },
      },
    },
  },
  {
    providerId: 'custom_333333333333333333333333',
    displayName: '火山引擎',
    baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    discoveredModels: [
      'ep-202610220000-fixture',
      'doubao-seed-2-1-pro-260628',
      'deepseek-v4-flash',
      'glm-5-3-flash-260828',
    ],
    enabledModels: ['ep-202610220000-fixture'],
    modelSettings: {
      'ep-202610220000-fixture': {
        modelIdentity: 'deepseek-v4-flash',
        requestProtocol: 'chat-completions',
        outputTokenLimit: 16384,
      },
    },
    modelMetadata: {
      'ep-202610220000-fixture': {
        capacities: {},
        capabilities: {},
        protocols: { supported: ['chat-completions', 'responses'], source: 'API' },
      },
    },
  },
].map((entry) => ({
  ...entry,
  providerType: 'openai_compatible',
  enabled: true,
  manualModels: [],
  apiKeyConfigured: true,
  connectionStatus: 'connected',
}));
const service = api.createModelService({
  scope: { tenantId: 'component-fixture', userId: 'component-fixture' },
  repository: { listModelServices: async () => records },
});
const fixtures = (await service.list()).filter((entry) => entry.providerId.startsWith('custom_'));
fs.writeFileSync(path.join(work, 'projection.json'), JSON.stringify(fixtures, null, 2));
const source = (file) => path.join(root, file);
const modules = {
  'virtual:catalog-data': `export default ${JSON.stringify(fixtures)};`,
  '~/hooks': `export {default as useLocalize} from '${source('client/src/hooks/useLocalize.ts')}';`,
  '~/utils': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/utils/': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/svgs': `export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';`,
  '@lorehelm/client': `export * from '${source('packages/client/src/components/OriginalDialog.tsx')}';export * from '${source('packages/client/src/components/Select.tsx')}';export {default as OGDialogTemplate} from '${source('packages/client/src/components/OGDialogTemplate.tsx')}';export {Button} from '${source('packages/client/src/components/Button.tsx')}';export {TooltipAnchor} from '${source('packages/client/src/components/Tooltip.tsx')}';export {Skeleton} from '${source('packages/client/src/components/Skeleton.tsx')}';export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';`,
};
await build({
  configFile: false,
  root: path.join(root, 'client'),
  logLevel: 'error',
  plugins: [
    {
      name: 'model-catalog-component-fixture',
      enforce: 'pre',
      resolveId(id) {
        if (modules[id]) return '\0fixture:' + id;
        if (!id.startsWith('~/')) return;
        const base = source('client/src/' + id.slice(2));
        return [
          base,
          base + '.ts',
          base + '.tsx',
          path.join(base, 'index.ts'),
          path.join(base, 'index.tsx'),
        ].find((file) => fs.existsSync(file) && fs.statSync(file).isFile());
      },
      load(id) {
        if (id.startsWith('\0fixture:')) return modules[id.slice(9)];
      },
    },
  ],
  css: {
    postcss: {
      plugins: [
        require('postcss-import'),
        require('postcss-preset-env'),
        require('tailwindcss')({
          ...require(source('client/tailwind.config.cjs')),
          content: [
            source('client/src/**/*.{js,jsx,ts,tsx}'),
            source('packages/client/src/**/*.{js,jsx,ts,tsx}'),
          ],
        }),
        require('autoprefixer'),
      ],
    },
  },
  resolve: { dedupe: ['react', 'react-dom'] },
  define: {
    'process.env.NODE_ENV': '"production"',
    global: 'globalThis',
    'import.meta.env.DEV': 'false',
  },
  esbuild: { jsx: 'automatic' },
  build: {
    emptyOutDir: false,
    outDir: work,
    minify: false,
    lib: {
      entry: source('client/test/mcp/browser.tsx'),
      formats: ['es'],
      fileName: () => 'fixture.js',
      cssFileName: 'fixture',
    },
  },
});
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://fixture').pathname;
  if (pathname === '/fixture.js' || pathname === '/fixture.css') {
    res.setHeader(
      'content-type',
      pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
    );
    res.end(fs.readFileSync(path.join(work, pathname.slice(1))));
    return;
  }
  if (pathname.startsWith('/assets/')) {
    const asset = path.join(root, 'client/public', pathname);
    if (fs.existsSync(asset) && fs.statSync(asset).isFile()) {
      res.setHeader('content-type', pathname.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
      res.end(fs.readFileSync(asset));
      return;
    }
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    '<!doctype html><html lang="zh-CN" class="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>模型能力目录组件验证</title><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;padding:32px;background:linear-gradient(120deg,#edf4fc,#eef9f6 60%,#faf3fc);min-height:100vh}</style><div id="root"></div><script type="module" src="/fixture.js"></script></html>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
fs.writeFileSync(
  path.join(work, 'runtime.json'),
  JSON.stringify({ port, url: `http://127.0.0.1:${port}/` }, null, 2),
);
console.log(
  'MODEL_CATALOG_FIXTURE_READY ' + JSON.stringify({ port, url: `http://127.0.0.1:${port}/` }),
);
async function cleanup() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  await new Promise((resolve) => probe.close(resolve));
  console.log('MODEL_CATALOG_FIXTURE_STOPPED_PORT_RELEASED ' + port);
  process.exit(0);
}
process.once('SIGTERM', cleanup);
process.once('SIGINT', cleanup);
