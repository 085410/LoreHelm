import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const api = require(path.join(root, 'packages/api/dist/index.cjs'));
const jobs = new Map();
const requests = [];
const timers = new Set();
const work = path.join(root, '.git/codex-custom-model-browser');
fs.mkdirSync(work, { recursive: true });
const server = http.createServer(async (req, res) => {
  if (req.url === '/fixture.js') {
    res.setHeader('content-type', 'application/javascript');
    res.end(fs.readFileSync(path.join(work, 'fixture.js')));
    return;
  }
  if (req.url === '/fixture.css') {
    res.setHeader('content-type', 'text/css');
    res.end(fs.readFileSync(path.join(work, 'fixture.css')));
    return;
  }
  if (req.method === 'POST' && req.url === '/start') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const conversationId = body.conversationId === 'new' ? randomUUID() : body.conversationId;
    const scope = {};
    api.startExecutionTrace(scope, {
      conversationId,
      messageId: body.messageId + '_',
      parentMessageId: body.messageId,
    });
    api.auditEvent(scope, {
      id: 'fixture-route',
      type: 'SKILL',
      title: '智能体编排方案',
      status: 'SUCCESS_WITH_DATA',
      shortSummary: '已选中测试噪声方案',
      facts: [{ key: 'selectionStatus', value: 'SELECTED' }],
    });
    const failure =
      body.model === 'success'
        ? undefined
        : await api.agentInitializationFailure(
            scope,
            Object.assign(new Error('Unsupported tools'), { status: 400, param: 'tools' }),
            { conversationId, messageId: body.messageId + '_', parentMessageId: body.messageId },
          );
    const job = { body, conversationId, failure };
    jobs.set(conversationId, job);
    res.setHeader('content-type', 'application/json');
    if (body.model === 'post') {
      res.statusCode = 400;
      res.end(JSON.stringify(failure));
      return;
    }
    res.end(JSON.stringify({ streamId: conversationId }));
    return;
  }
  if (req.method === 'POST' && req.url === '/cancel') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const job = jobs.get(JSON.parse(raw).streamId);
    if (job?.response && !job.response.destroyed)
      job.response.end(
        'event: message\ndata: ' +
          JSON.stringify({
            final: true,
            aborted: true,
            conversation: { conversationId: job.conversationId },
          }) +
          '\n\n',
      );
    res.end('{}');
    return;
  }
  if (req.url.startsWith('/api/agents/chat/stream/')) {
    const id = new URL(req.url, 'http://fixture').pathname.split('/').at(-1);
    const job = jobs.get(id);
    if (!job) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.flushHeaders();
    job.response = res;
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        if (res.destroyed) return;
        if (job.body.model === 'success') {
          const user = { ...job.body.userMessage, conversationId: id };
          const response = {
            ...job.body.initialResponse,
            conversationId: id,
            messageId: job.body.messageId + '-saved',
            text: '本地测试回答成功，可以继续发送。',
            content: [{ type: 'text', text: '本地测试回答成功，可以继续发送。' }],
            error: false,
          };
          res.write(
            'event: message\ndata: ' + JSON.stringify({ created: true, message: user }) + '\n\n',
          );
          res.end(
            'event: message\ndata: ' +
              JSON.stringify({
                final: true,
                requestMessage: user,
                responseMessage: response,
                conversation: { conversationId: id, endpoint: 'agents', model: job.body.model },
                title: 'Fixture',
              }) +
              '\n\n',
          );
        } else
          res.end(
            'event: error\ndata: ' +
              JSON.stringify({ error: JSON.stringify(job.failure) }) +
              '\n\n',
          );
      },
      job.body.model === 'delayed' ? 8000 : 150,
    );
    timers.add(timer);
    return;
  }
  if (req.url === '/requests') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(requests));
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    '<!doctype html><html lang="zh-CN" class="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LoreHelm 模型恢复回归</title><link rel="stylesheet" href="/fixture.css"><style>body{margin:0;padding:24px;background:linear-gradient(120deg,#eef5fc,#eaf7f7 60%,#f6f0fa);min-height:100vh}main{max-width:960px;min-width:0;margin:auto;padding:24px;border-radius:24px;background:#ffffffc9}main>h1{margin:0 0 12px;font-size:24px;font-weight:600}main>p{color:var(--text-secondary);font-size:14px;line-height:1.7}main>article{min-width:0;padding:16px 0;border-top:1px solid var(--border-light)}[data-fixture-controls]{margin:20px 0;padding:16px;border-radius:16px;background:#f5f7f9}[data-fixture-controls] label,[data-fixture-controls] output{display:block;margin:12px 0}[data-fixture-controls] textarea{display:block;width:100%;padding:12px;border:1px solid var(--border-medium);border-radius:12px}[data-fixture-controls] button,[data-fixture-controls] select{padding:8px 12px;margin:4px;border-radius:10px;border:1px solid var(--border-medium);background:white}[data-fixture-controls] button:disabled{opacity:.4}[data-fixture-controls] output{font:12px monospace;color:#326254;overflow-wrap:anywhere}@media(max-width:640px){body{padding:12px}main{padding:16px}main>h1{font-size:20px}}</style><div id="root"></div><script type="module" src="/fixture.js"></script></html>',
  );
});
const realProvider = path.join(root, 'packages/data-provider/dist/index.mjs');
const noop = 'const noop=()=>{};';
const modules = {
  '~/store': `import {atomFamily} from 'recoil';const f=n=>atomFamily({key:'browser-'+n,default:null});export default {activeRunFamily:f('run'),submissionByIndex:f('submission'),showStopButtonByIndex:f('stop'),pendingQuotesByConvoId:f('quotes')};`,
  '~/hooks/AuthContext': `export const useAuthContext=()=>({token:'fixture-only',isAuthenticated:true});`,
  '~/utils': `export {markStreamStartFailedMetadata} from '${path.join(root, 'client/src/utils/messages.ts')}';${noop}export const logger={log:noop,debug:noop,dir:noop};export const clearAllDrafts=noop,removeConvoFromAllQueries=noop,upsertConvoInAllQueries=noop,updateConvoInAllQueries=noop,setDraft=noop;export const countTrailingOutputChars=()=>0,getAllContentText=()=>'',findConversationInInfinite=()=>undefined;export const cn=(...a)=>a.filter(Boolean).join(' ');`,
  '~/data-provider': `${noop}export const useGetUserBalance=()=>({refetch:noop}),useGetStartupConfig=()=>({data:{balance:{enabled:false}}});export const queueTitleGeneration=noop,markTitleGenerationProcessed=noop,startupConfigKey='startup',streamStatusQueryKey=id=>['stream',id];`,
  '~/hooks/Agents': `${noop}export const useApplyAgentTemplate=()=>noop;`,
  '~/Providers': `import {createContext} from 'react';${noop}export const useLiveAnnouncer=()=>({announcePolite:noop}),useMessageContext=()=>({isSubmitting:false,isLatestMessage:true}),MessageContext=createContext({});`,
  '~/common': `export const MESSAGE_UPDATE_INTERVAL=50;`,
  '~/hooks': `import zh from '${path.join(root, 'client/src/locales/zh-Hans/translation.json')}';export const useLocalize=()=>((key,o={})=>o.defaultValue??zh[key]??key);`,
  'react-i18next': `export const useTranslation=()=>({i18n:{language:'zh-CN'}});`,
  '@lorehelm/client': `export const DelayedRender=({children})=>children;`,
};
const leaf = {
  useUsageHandler: `${noop}export default()=>({contextHandler:noop,usageHandler:noop,tapStream:noop,tapContent:noop,finalizeUsage:noop,backfillUsage:noop,resetLive:noop,seedLive:noop});`,
  useContentHandler: `${noop}export default()=>({contentHandler:noop,resetContentHandler:noop});`,
  useStepHandler: `${noop}export default()=>({stepHandler:noop,clearStepMaps:noop,resetSubagentAtoms:noop,syncStepMessage:noop});`,
  useAttachmentHandler: `${noop}export default()=>noop;`,
  useFocusRegeneratedResponse: `${noop}export default()=>noop;`,
};
const provider = `export * from '${realProvider}';export const apiBaseUrl=()=>'',request={post:async(url,payload,{signal}={})=>{const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal});const data=await r.json();if(!r.ok)throw Object.assign(new Error(data.message),{response:{status:r.status,data}});return data;},refreshToken:async()=>({token:'fixture-only'}),dispatchTokenUpdatedEvent:()=>{}};export const createPayload=s=>({server:'/start',payload:{conversationId:s.conversation.conversationId,model:s.conversation.model,messageId:s.userMessage.messageId,userMessage:s.userMessage,initialResponse:s.initialResponse}});`;
modules['@lorehelm/data-provider'] = provider;
const plugin = {
  name: 'controlled-model-fixture',
  enforce: 'pre',
  resolveId(source, importer) {
    if (importer === '\0fixture:@lorehelm/data-provider' && source === realProvider) return source;
    if (modules[source]) return '\0fixture:' + source;
    const name = path.basename(source).replace(/\.[tj]sx?$/, '');
    if (leaf[name]) return '\0leaf:' + name;
    if (
      importer?.endsWith('/Content/MessageContent.tsx') &&
      [
        'Container',
        'Markdown',
        'MarkdownLite',
        'EditMessage',
        'ResultWindow',
        'ResultTables',
      ].includes(name)
    )
      return '\0render:' + name;
    if (source.startsWith('~/')) {
      const target = path.join(root, 'client/src', source.slice(2));
      return [
        target,
        target + '.ts',
        target + '.tsx',
        target + '.js',
        target + '.jsx',
        path.join(target, 'index.ts'),
        path.join(target, 'index.tsx'),
      ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    }
  },
  load(id) {
    if (id.startsWith('\0fixture:')) return modules[id.slice(9)];
    if (id.startsWith('\0leaf:')) return leaf[id.slice(6)];
    if (id.startsWith('\0render:')) return 'export default ({children})=>children??null;';
  },
};
await build({
  configFile: false,
  root: path.join(root, 'client'),
  logLevel: 'error',
  plugins: [plugin],
  css: {
    postcss: {
      plugins: [
        require('postcss-import'),
        require('postcss-preset-env'),
        require('tailwindcss')({
          ...require(path.join(root, 'client/tailwind.config.cjs')),
          content: [
            path.join(root, 'client/src/**/*.{js,jsx,ts,tsx}'),
            path.join(root, 'packages/client/src/**/*.{js,jsx,ts,tsx}'),
          ],
        }),
        require('autoprefixer'),
      ],
    },
  },
  resolve: { dedupe: ['react', 'react-dom', 'recoil'] },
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
      entry: path.join(root, 'client/test/streaming/browser.tsx'),
      formats: ['es'],
      fileName: () => 'fixture.js',
      cssFileName: 'fixture',
    },
  },
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
fs.writeFileSync(
  path.join(work, 'runtime.json'),
  JSON.stringify({ port, url: `http://127.0.0.1:${port}/c/new` }, null, 2),
);
console.log(
  'BROWSER_FIXTURE_READY ' + JSON.stringify({ port, url: `http://127.0.0.1:${port}/c/new` }),
);
async function cleanup() {
  for (const timer of timers) clearTimeout(timer);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.writeFileSync(path.join(work, 'requests.json'), JSON.stringify(requests, null, 2));
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  await new Promise((resolve) => probe.close(resolve));
  console.log('BROWSER_FIXTURE_STOPPED_PORT_RELEASED ' + port);
  process.exit(0);
}
process.once('SIGTERM', cleanup);
process.once('SIGINT', cleanup);
