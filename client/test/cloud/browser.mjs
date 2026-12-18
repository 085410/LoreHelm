import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const source = (file) => path.join(root, file);
const work = source('.git/codex-cloud-connection-preview');
fs.mkdirSync(work, { recursive: true });
const modules = {
  '~/hooks': `export {default as useLocalize} from '${source('client/src/hooks/useLocalize.ts')}';`,
  '~/utils': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/utils/': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/svgs': `export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';`,
  '@lorehelm/client': `export * from '${source('packages/client/src/components/OriginalDialog.tsx')}';export * from '${source('packages/client/src/components/Select.tsx')}';export * from '${source('packages/client/src/components/DropdownMenu.tsx')}';export * from '${source('packages/client/src/components/Switch.tsx')}';export {CloseButton} from '${source('packages/client/src/components/CloseButton.tsx')}';`,
  '~/components/Skills/display/SkillMarkdownRenderer':
    'export default function Markdown(){return null}',
  '~/data-provider/Cloud': `
    import {useQuery,useMutation,useQueryClient} from '@tanstack/react-query';
    const base={id:'fixture-one',listingId:'dddddddddddddddddddddddddddddddd',name:'新闻头条',provider:'modelscope',auth:'none-or-oauth',enabled:true,disconnected:false,configRevision:1,credentialRevision:1,schemaRevision:'fixture-schema',authentication:'ANONYMOUS',discovery:'COMPLETE',health:'READY',toolCount:3,principal:'UNKNOWN',sourceUrl:'https://modelscope.cn/mcp/servers/dingtalk/news',fields:[{key:'endpoint',label:'Private HTTPS endpoint',required:false,secret:true,location:'endpoint'}]};
    const rows=[base,{...base,id:'fixture-two',enabled:false,disconnected:true}];
    const key=['cloud-connection-preview'];
    export function useCloudConnectionTools(connection){return {data:{...connection,tools:[{name:'get_news_list',description:'查询最新新闻列表，支持国内、国际、体育、娱乐、科技等分类查询。',inputSchema:{type:'object',properties:{type:{type:'string',description:'新闻分类'},page:{type:'integer',description:'页码'},page_size:{type:'integer',description:'每页数量'}}}},{name:'get_news_content',description:'根据新闻标识获取新闻详细内容。',inputSchema:{type:'object',properties:{uniquekey:{type:'string',description:'新闻唯一标识'}},required:['uniquekey']}},{name:'fixture_layout_tool',description:'仅用于长列表排版验证的模拟工具。',inputSchema:{type:'object',properties:{}}}]}}}
    export function useCloudConnections(){return useQuery(key,()=>rows,{initialData:rows,staleTime:Infinity})}
    export function useCloudMarket(){return {data:{listings:[],cache:'FRESH'}}}
    export function useCloudDetail(){return {data:{listing:{id:base.listingId,provider:'modelscope',publisher:'dingtalk',sourceUrl:base.sourceUrl,description:'云端新闻头条服务，轻松获取最新资讯与详情，对话框中即刻体验。',availability:'EXTERNAL_SETUP'},document:{status:'MISSING'}}}}
    export function useCloudMutation(){const client=useQueryClient();return useMutation(async(input)=>{
      const current=client.getQueryData(key);
      if(input.remove){client.setQueryData(key,current.filter(row=>row.id!==input.remove));return {removed:true}}
      const row=current.find(row=>row.id===input.id);
      const action=input.change.action;
      const updated={...row,configRevision:row.configRevision+1,enabled:['enable','reconnect','configure'].includes(action),disconnected:action==='disconnect'};
      client.setQueryData(key,current.map(row=>row.id===input.id?updated:row));return updated;
    })}
  `,
};
await build({
  root,
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  plugins: [
    {
      name: 'cloud-connection-component-preview',
      enforce: 'pre',
      resolveId(id) {
        if (modules[id]) return '\0preview:' + id;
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
        if (id.startsWith('\0preview:')) return modules[id.slice(9)];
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
      entry: source('client/test/cloud/browser.tsx'),
      formats: ['es'],
      fileName: () => 'preview.js',
      cssFileName: 'preview',
    },
  },
});
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://preview').pathname;
  if (pathname === '/preview.js' || pathname === '/preview.css') {
    res.setHeader(
      'Content-Type',
      pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
    );
    res.end(fs.readFileSync(path.join(work, pathname.slice(1))));
    return;
  }
  if (pathname === '/assets/default-enterprise-assistant.png') {
    res.setHeader('Content-Type', 'image/png');
    res.end(fs.readFileSync(source('client/public' + pathname)));
    return;
  }
  if (pathname !== '/') {
    res.writeHead(404).end();
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<!doctype html><html lang="zh-CN" class="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>云端 MCP 连接组件预览</title><link rel="stylesheet" href="/preview.css"><style>body{margin:0;min-height:100vh;background:linear-gradient(120deg,#edf4fc,#eef9f6 60%,#faf3fc)}</style><div id="root"></div><script type="module" src="/preview.js"></script></html>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
console.log(
  'CLOUD_CONNECTION_PREVIEW_READY ' + JSON.stringify({ port, url: `http://127.0.0.1:${port}/` }),
);
async function cleanup() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  await new Promise((resolve) => probe.close(resolve));
  console.log('CLOUD_CONNECTION_PREVIEW_STOPPED_PORT_RELEASED ' + port);
  process.exit(0);
}
process.once('SIGTERM', cleanup);
process.once('SIGINT', cleanup);
