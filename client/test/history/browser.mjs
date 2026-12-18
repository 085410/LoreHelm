import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createServer as createNetServer } from 'node:net';
import { build } from 'vite';
import { chromium } from 'playwright';
const directory = path.dirname(fileURLToPath(import.meta.url)),
  root = path.resolve(directory, '../../..'),
  work = path.join(root, '.git/codex-history-20261110'),
  source = (f) => path.join(root, f),
  require = createRequire(path.join(root, 'api/package.json'));
fs.mkdirSync(work, { recursive: true });
process.env.MEILI_HOST = '';
process.env.MEILI_MASTER_KEY = '';
const mongoose = require('mongoose'),
  express = require('express'),
  jwt = require('jsonwebtoken'),
  sharp = require('sharp');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, createMethods, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createConversationPdfHandler,
  persistFirstHistoryQuestion,
  historyLimitResponse,
} = require('@lorehelm/api');
const user = new mongoose.Types.ObjectId().toString(),
  other = new mongoose.Types.ObjectId().toString(),
  tenant = 'history-browser-fixture',
  key = randomBytes(48);
const token = jwt.sign({ sub: user, tenant, role: 'ADMIN', name: '测试用户' }, key, {
    expiresIn: '20m',
  }),
  otherToken = jwt.sign({ sub: other, tenant, role: 'USER' }, key, { expiresIn: '20m' });
const config = { conversations: {}, branchParent: null, lastMessage: null };
const sourcePath = path.join(directory, 'fixtures/synthetic-radar.md');
const realMarkdown = fs.readFileSync(sourcePath, 'utf8');
const translations = {
  ...JSON.parse(fs.readFileSync(source('client/src/locales/en/translation.json'))),
  ...JSON.parse(fs.readFileSync(source('client/src/locales/zh-Hans/translation.json'))),
};
const modules = {
  '~/hooks': `import {useState} from 'react';export {default as useElementSize} from '${source('client/src/hooks/Generic/useElementSize.ts')}';export {default as useNavScrolling} from '${source('client/src/hooks/Nav/useNavScrolling.ts')}';export const useLocalize=()=> (key,opts={})=>(${JSON.stringify(translations)}[key]||key).replace(/\\{\\{(\\w+)\\}\\}/g,(_,n)=>String(opts[n]??''));export const useAuthContext=()=>({isAuthenticated:true});export const useLocalStorage=(_key,value)=>useState(value);export const useNewConvo=()=>({newConversation:()=>window.__new()});export const useNavigateToConvo=()=>({navigateToConvo:c=>window.__open(c.conversationId)});`,
  '~/utils': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';export * from '${source('client/src/utils/convos.ts')}';export const isNotFoundError=e=>e?.response?.status===404;export const getAgentAvatarUrl=()=>undefined;`,
  '~/data-provider': `export {useConversationsInfiniteQuery,useGetConvoIdQuery} from '${source('client/src/data-provider/queries.ts')}';export const useGetStartupConfig=()=>({data:{}});export const useActiveJobs=()=>({data:{activeJobIds:[]}});export const useListAgentsQuery=()=>({data:{data:[]}});`,
  '~/store': `import {atom,atomFamily} from 'recoil';export default {sidebarExpanded:atom({key:'fixture-nav',default:false}),search:atom({key:'fixture-search',default:{query:'',enabled:false,isTyping:false}}),conversationByIndex:atomFamily({key:'fixture-conversation',default:null}),isSubmittingFamily:atomFamily({key:'fixture-generating',default:false}),messagesSiblingIdxFamily:atomFamily({key:'fixture-branch',default:0})};`,
  '~/hooks/Agents/useSelectAgent': `export default()=>({onSelect:async()=>{}});`,
  '~/components/Conversations/Convo': `import {Button} from '@lorehelm/client';export default({conversation,toggleNav})=><Button size="sm" variant="ghost" className="h-10 w-full justify-start truncate" data-conversation={conversation.conversationId} onClick={()=>{window.__open(conversation.conversationId);toggleNav();}}>{conversation.title}</Button>;`,
  '~/components/Chat/Menus/Endpoints/ModelSelector': `export default()=> <span className="rounded-xl border border-border-light px-3 py-2 text-sm">测试模型身份</span>;`,
  '~/components/Chat/AssistantIdentity': `export default()=> <span>测试智能体身份</span>;`,
  '~/components/Nav/AccountSettings': `export default()=> <span aria-label="账户">👤</span>;`,
  '~/components/Chat/Menus': `export const OpenSidebar=()=> <span className="px-1">☰</span>;`,
  '@lorehelm/client': `export {Button} from '${source('packages/client/src/components/Button.tsx')}';export {Input} from '${source('packages/client/src/components/Input.tsx')}';export * from '${source('packages/client/src/components/OriginalDialog.tsx')}';export {default as OGDialogTemplate} from '${source('packages/client/src/components/OGDialogTemplate.tsx')}';export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';export {default as NewChatIcon} from '${source('packages/client/src/svgs/NewChatIcon.tsx')}';export {default as useMediaQuery} from '${source('packages/client/src/hooks/useMediaQuery.tsx')}';export const TooltipAnchor=({render})=>render;export const useToastContext=()=>({showToast:({message})=>window.__toast(message)});`,
};
modules['fixture-open-sidebar'] = `export default()=> <span className="px-1">☰</span>;`;
modules['~/hooks/useKeyboardShortcuts'] =
  `export const useShortcutHint=()=>'';export const useShortcutAriaKey=()=>undefined;export const useKeyboardShortcuts=()=>{};`;
modules['~/hooks/useNewConvo'] = `export default()=>({newConversation:()=>window.__new()});`;
modules['~/utils'] += `export const clearMessagesCache=()=>{};`;
modules['~/components/Conversations'] =
  `export {default as Conversations} from '${source('client/src/components/Conversations/Conversations.tsx')}';`;
modules['~/utils/'] = modules['~/utils'];
modules['~/svgs'] =
  `export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';`;
for (const [id, value] of Object.entries(modules))
  if (id.startsWith('~/')) modules[source('client/src/' + id.slice(2))] = value;
const plugin = {
  name: 'history-ui-fixture',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id.startsWith('fixture:')) return '\0fixture:' + id.slice(8) + '.tsx';
    if (modules[id]) return '\0fixture:' + id + '.tsx';
    const bare = id.replace(/\.[jt]sx?$/, '');
    if (modules[bare]) return '\0fixture:' + bare + '.tsx';
    if (importer && id.startsWith('.')) {
      const resolved = path.resolve(path.dirname(importer), id).replace(/\.tsx?$/, '');
      if (modules[resolved]) return '\0fixture:' + resolved + '.tsx';
    }
  },
  load(id) {
    if (id.startsWith('\0fixture:')) return modules[id.slice(9, -4)];
    const bare = id
      .split('?')[0]
      .replace(/\.[jt]sx?$/, '')
      .replace(/\/index$/, '');
    if (modules[bare]) return modules[bare];
  },
};
if (!process.env.SKIP_BUILD)
  await build({
    configFile: false,
    publicDir: false,
    root: source('client'),
    logLevel: 'error',
    plugins: [plugin],
    resolve: {
      alias: [
        { find: /^.*\/OpenSidebar(?:\.tsx)?$/, replacement: 'fixture:fixture-open-sidebar' },
        {
          find: /^.*\/Conversations\/Convo(?:\.tsx)?$/,
          replacement: 'fixture:~/components/Conversations/Convo',
        },
        { find: /^\.\/Menus$/, replacement: 'fixture:~/components/Chat/Menus' },
        { find: /^\.\/Convo$/, replacement: 'fixture:~/components/Conversations/Convo' },
        ...Object.keys(modules).map((id) => ({
          find: new RegExp('^' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'),
          replacement: 'fixture:' + id,
        })),
        { find: '~', replacement: source('client/src') },
      ],
      dedupe: ['react', 'react-dom'],
    },
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    esbuild: { jsx: 'automatic' },
    css: {
      postcss: {
        plugins: [
          require('postcss-import'),
          require('postcss-preset-env'),
          require('tailwindcss')({
            ...require(source('client/tailwind.config.cjs')),
            content: [
              source('client/src/**/*.{ts,tsx}'),
              source('packages/client/src/**/*.{ts,tsx}'),
              path.join(directory, 'ui.jsx'),
            ],
          }),
          require('autoprefixer'),
        ],
      },
    },
    build: {
      outDir: path.join(work, 'ui'),
      emptyOutDir: true,
      lib: {
        entry: path.join(directory, 'ui.jsx'),
        name: 'HistoryFixture',
        formats: ['iife'],
        fileName: () => 'fixture.js',
        cssFileName: 'fixture',
      },
    },
  });
let mongo, server, browser;
const downloads = source('output/pdf/LoreHelm_history_export_20261110');
fs.mkdirSync(downloads, { recursive: true });
const evidence = { screens: [], checks: [], pdfs: [] };
let mongoPort, httpPort;
try {
  mongo = await MongoMemoryServer.create({
    instance: { dbName: 'history_browser_fixture' },
  });
  mongoPort = new URL(mongo.getUri()).port;
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  const db = createMethods(mongoose);
  const within = (fn) => tenantStorage.run({ tenantId: tenant, userId: user }, async () => fn());
  const now = new Date();
  const ids = Array.from({ length: 35 }, () => randomUUID());
  await within(async () => {
    await mongoose.models.Conversation.insertMany(
      ids.map((conversationId, i) => ({
        conversationId,
        user,
        endpoint: 'openAI',
        conversationMode: i % 2 ? 'ASSISTANT' : 'NORMAL',
        title: i === 34 ? '往年末项 · 完整历史' : '验收会话 ' + String(i).padStart(2, '0'),
        createdAt: new Date(now.getTime() - i * 86400000 * 18),
        updatedAt: new Date(now.getTime() - i * 86400000 * 18),
      })),
    );
    const rootParent = '00000000-0000-0000-0000-000000000000';
    const imagePath = '/images/' + user + '/conversation-image.png';
    const imageBytes = await sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="210"><rect width="900" height="210" rx="20" fill="#edf4ff"/><text x="60" y="110" fill="#2563eb" font-size="44">PDF image fixture · 图片测试</text></svg>',
      ),
    )
      .png()
      .toBuffer();
    const fileId = randomUUID();
    await mongoose.models.File.create({
      file_id: fileId,
      user,
      tenantId: tenant,
      filename: '图片测试.png',
      filepath: imagePath,
      bytes: imageBytes.length,
      type: 'image/png',
      source: 'local',
      object: 'file',
    });
    const short = [
      {
        messageId: randomUUID(),
        parentMessageId: rootParent,
        isCreatedByUser: true,
        text: 'SHORT_OLDEST：请整理中文列表、单位与代码。',
      },
      {
        messageId: randomUUID(),
        isCreatedByUser: false,
        content: [
          { type: 'think', think: 'NEVER_EXPORT_PRIVATE_REASONING' },
          {
            type: 'text',
            text: '## 已选中分支 A\n\n- 中文：空气质量\n- 单位：μg/m³，PM~2.5~，m^3^，SO₂，O₃\n\n| 项目 | 结果 |\n|---|---|\n| 中文兼容 | 正常 |',
          },
        ],
      },
      { messageId: randomUUID(), isCreatedByUser: false, text: 'NEVER_EXPORT_OTHER_BRANCH' },
      { messageId: randomUUID(), isCreatedByUser: true, text: '继续这个分支。' },
      {
        messageId: randomUUID(),
        isCreatedByUser: false,
        text:
          'SHORT_BRANCH_FINAL：已保留最早问题与完整分支。\n\n```js\nconst message = "中文代码 <safe>";\nconsole.log(message);\n```\n\n![图片](' +
          imagePath +
          ')',
        attachments: [
          {
            filename: '说明材料.docx',
            filepath: '/private/not-embedded.docx',
            conversationId: ids[0],
          },
        ],
      },
    ];
    short[1].parentMessageId = short[0].messageId;
    short[2].parentMessageId = short[0].messageId;
    short[3].parentMessageId = short[1].messageId;
    short[4].parentMessageId = short[3].messageId;
    config.branchParent = short[0].messageId;
    config.lastMessage = short[4];
    const rows = Array.from(
      { length: 180 },
      (_, i) =>
        `| 布局样例 ${i + 1} | ${(i + 1).toFixed(1)} | 第 ${i + 1} 行中文说明，保留原值，不代表业务观测 |`,
    ).join('\n');
    const code = Array.from(
      { length: 75 },
      (_, i) => `const row_${i + 1} = "中文代码第 ${i + 1} 行 ${'x'.repeat(70)}";`,
    ).join('\n');
    const long = [
      {
        messageId: randomUUID(),
        parentMessageId: rootParent,
        isCreatedByUser: true,
        text: 'LONG_OLDEST：这是一份长会话分页验收，表格数值为合成排版数据。',
      },
      {
        messageId: randomUUID(),
        isCreatedByUser: false,
        text:
          '## 多页明细\n\n| 项目 | 数值 | 说明 |\n|---|---:|---|\n' +
          rows +
          '\n\n## 长代码\n\n```ts\n' +
          code +
          '\n```\n\nLONG_FINAL：最终正文，不能漏页。',
      },
    ];
    long[1].parentMessageId = long[0].messageId;
    const real = [
      {
        messageId: randomUUID(),
        parentMessageId: rootParent,
        isCreatedByUser: true,
        text: '请导出已留存的合成数据雷达图分析。',
      },
      {
        messageId: randomUUID(),
        isCreatedByUser: false,
        text:
          '本样本复用合成测试数据生成的图表快照；导出不调用 MCP 或模型、不重新计算指标。\n\n' +
          realMarkdown,
      },
    ];
    real[1].parentMessageId = real[0].messageId;
    for (const [index, kind, fields, title] of [
      [0, 'short', short, '短会话_中文与分支'],
      [1, 'long', long, '长会话_多页表格与代码'],
      [2, 'real', real, '合成图表_会话快照'],
    ]) {
      for (let j = 0; j < fields.length; j++)
        await db.saveMessage(
          { userId: user },
          {
            ...fields[j],
            conversationId: ids[index],
            endpoint: 'openAI',
            sender: fields[j].isCreatedByUser ? 'User' : 'LoreHelm',
            createdAt: new Date(now.getTime() + j),
          },
        );
      const saved = await db.saveConvo(
        { userId: user },
        { conversationId: ids[index], title },
        { noUpsert: true },
      );
      config.conversations[kind] = JSON.parse(JSON.stringify(saved));
    }
    config.imageBytes = imageBytes;
  });
  const app = express();
  app.use(express.json());
  let generating = false,
    failOnce = false;
  let listCalls = 0,
    models = 0;
  const pdfBodies = [];
  app.get('/', (_req, res) =>
    res
      .type('html')
      .send(
        '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>',
      ),
  );
  const auth = (req, res, next) => {
    try {
      const claims = jwt.verify((req.headers.authorization || '').replace(/^Bearer /, ''), key);
      req.user = { id: claims.sub, tenantId: claims.tenant, name: claims.name, role: claims.role };
      tenantStorage.run({ tenantId: claims.tenant, userId: claims.sub }, async () => next());
    } catch {
      res.status(401).json({ message: 'unauthorized' });
    }
  };
  app.use(['/api', '/fixture'], auth);
  app.post('/fixture/state', (req, res) => {
    if (req.body.generating !== undefined) generating = !!req.body.generating;
    if (req.body.failOnce) failOnce = true;
    res.json({ ok: true });
  });
  app.get('/api/convos/history/usage', async (req, res) =>
    res.json(await db.getConversationHistoryUsage(req.user.id)),
  );
  app.get('/api/convos', async (req, res) => {
    listCalls++;
    res.json(
      await db.getConvosByCursor(req.user.id, {
        cursor: req.query.cursor,
        search: req.query.search,
        limit: 25,
      }),
    );
  });
  app.get('/api/convos/:id', async (req, res) => {
    const c = await db.getConvo(req.user.id, req.params.id);
    c ? res.json(c) : res.status(404).end();
  });
  app.get('/api/messages/:id', async (req, res) => {
    if (!(await db.getConvo(req.user.id, req.params.id))) return res.status(404).end();
    res.json(await db.getMessages({ user: req.user.id, conversationId: req.params.id }));
  });
  const pdfHandler = createConversationPdfHandler({
    db,
    isGenerating: async () => generating,
    readImage: async (_req, file) => {
      assert.equal(file.user.toString(), user);
      return config.imageBytes;
    },
  });
  app.post('/api/convos/:conversationId/pdf', async (req, res) => {
    pdfBodies.push(req.body);
    if (failOnce) {
      failOnce = false;
      return res
        .status(503)
        .json({ code: 'EXPORT_FAILED', message: '模拟导出失败，会话仍已保留，请重试。' });
    }
    await pdfHandler(req, res);
  });
  app.post('/api/first', async (req, res) => {
    try {
      await persistFirstHistoryQuestion(db, {
        userId: req.user.id,
        conversationId: req.body.conversationId || randomUUID(),
        messageId: req.body.messageId || randomUUID(),
        text: '浏览器专用新增问题',
        endpoint: 'openAI',
      });
      models++;
      res.json({ ok: true });
    } catch (error) {
      if (!historyLimitResponse(error, res)) res.status(500).json({ message: 'fixture failed' });
    }
  });
  app.delete('/api/convos/:id', async (req, res) =>
    res.json(await db.deleteConvos(req.user.id, { conversationId: req.params.id })),
  );
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  httpPort = server.address().port;
  const origin = 'http://127.0.0.1:' + httpPort;
  const api = (url, method = 'GET', body, selectedToken = token) =>
    fetch(origin + url, {
      method,
      headers: { Authorization: 'Bearer ' + selectedToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  assert.equal((await api('/api/first', 'POST', {})).status, 409);
  assert.equal(models, 0);
  evidence.checks.push('quota blocked before synthetic business callback');
  assert.equal(
    (await api('/api/convos/' + ids[0] + '/pdf', 'POST', { leafId: shortId(config) }, otherToken))
      .status,
    404,
  );
  function shortId(c) {
    return c.lastMessage.messageId;
  }
  assert.equal(
    (await api('/api/convos/' + ids[0] + '/pdf', 'POST', { leafId: randomUUID() })).status,
    409,
  );
  const before = await within(() => db.getConvo(user, ids[0]));
  browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-background-networking'],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
    extraHTTPHeaders: { Authorization: 'Bearer ' + token },
  });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.goto(origin);
  await page.evaluate(
    (c) => (window.__fixtureConfig = c),
    JSON.parse(JSON.stringify(config, (k, v) => (k === 'imageBytes' ? undefined : v))),
  );
  await page.addStyleTag({ path: path.join(work, 'ui/fixture.css') });
  await page.addScriptTag({ path: path.join(work, 'ui/fixture.js') });
  for (const kind of ['short', 'long', 'real']) {
    await page.getByRole('button', { name: kind, exact: true }).click();
    const button = page.getByRole('button', { name: '导出 PDF', exact: true });
    await button.waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-label="导出 PDF"]').disabled);
    const downloadPromise = page.waitForEvent('download', { timeout: 150000 });
    downloadPromise.catch(() => {});
    await button.click();
    await page.waitForFunction(
      () => document.querySelector('[aria-label="导出 PDF"]').getAttribute('aria-busy') === 'true',
    );
    const download = await downloadPromise;
    const target = path.join(downloads, download.suggestedFilename());
    await download.saveAs(target);
    assert.equal(await download.failure(), null);
    evidence.pdfs.push({
      kind,
      path: path.relative(root, target),
      bytes: fs.statSync(target).size,
    });
  }
  assert.equal((await (await api('/api/convos/history/usage')).json()).current, 35);
  assert.equal(
    (await within(() => db.getConvo(user, ids[0]))).updatedAt.toISOString(),
    before.updatedAt.toISOString(),
  );
  assert.equal(pdfBodies[2].leafId, shortId(config)); // first two requests were permission/branch probes
  evidence.checks.push(
    'three real browser downloads; complete selected branch despite partial cache; export preserves 35 histories and timestamps',
  );
  await page.getByRole('button', { name: '模拟生成', exact: true }).click();
  await page.waitForTimeout(100);
  assert.equal(
    (await api('/api/convos/' + ids[2] + '/pdf', 'POST', { leafId: pdfBodies.at(-1).leafId }))
      .status,
    409,
  );
  assert.equal(
    await page
      .getByRole('button', { name: '会话正在生成，请待回答完成后再导出 PDF。', exact: true })
      .isDisabled(),
    true,
  );
  await page.getByRole('button', { name: '结束生成', exact: true }).click();
  await page.getByRole('button', { name: '模拟失败', exact: true }).click();
  await page.waitForTimeout(100);
  await page.getByRole('button', { name: '导出 PDF', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '模拟导出失败' }).waitFor();
  assert(await within(() => db.getConvo(user, ids[2])));
  evidence.checks.push(
    'generation disabled/rejected; failed export shows retry and preserves conversation',
  );
  const retry = page.waitForEvent('download', { timeout: 150000 });
  await page.getByRole('button', { name: '重试', exact: true }).click();
  const retried = await retry;
  assert.equal(await retried.failure(), null);
  await page.getByRole('button', { name: '历史', exact: true }).click();
  await page.locator('[aria-label="Conversations"]').waitFor();
  for (let i = 0; i < 12 && (await page.evaluate(() => window.__historyCount())) < 35; i++) {
    await page.locator('[aria-label="Conversations"]').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await page.waitForTimeout(500);
  }
  assert.equal(await page.evaluate(() => window.__historyCount()), 35);
  assert(listCalls >= 2);
  evidence.checks.push('35 histories load over multiple cursor pages, including years-old rows');
  await page.getByTestId('nav-search-input').fill('往年末项');
  await page.getByRole('button', { name: /往年末项/ }).waitFor();
  await page.screenshot({ path: path.join(work, 'history-search.png') });
  await page.getByRole('button', { name: /往年末项/ }).click();
  await page.getByRole('button', { name: 'short', exact: true }).click();
  for (const [label, width, height] of [
    ['se', 375, 667],
    ['phone', 393, 852],
    ['max', 440, 956],
    ['tablet', 768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    const r = await page.getByRole('button', { name: '导出 PDF', exact: true }).boundingBox();
    assert(r.x >= 0 && r.x + r.width <= width && r.y >= 0);
    await page.screenshot({ path: path.join(work, 'export-' + label + '.png') });
    evidence.screens.push({ label, width, height, button: r });
  }
  await page.getByRole('button', { name: '空白新会话', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '导出 PDF', exact: true }).count(), 0);
  assert.equal((await (await api('/api/convos/history/usage')).json()).current, 35);
  evidence.checks.push('blank navigation does not consume capacity');
  for (const id of ids.slice(3, 9)) await api('/api/convos/' + id, 'DELETE');
  assert.equal((await (await api('/api/convos/history/usage')).json()).current, 29);
  const newId = randomUUID();
  assert.equal((await api('/api/first', 'POST', { conversationId: newId })).status, 200);
  assert.equal((await api('/api/first', 'POST', { conversationId: newId })).status, 200);
  assert.equal((await (await api('/api/convos/history/usage')).json()).current, 30);
  assert.equal((await api('/api/first', 'POST', {})).status, 409);
  evidence.checks.push(
    'deletion releases quota; retry of same ID consumes once; next creation blocked',
  );
  fs.writeFileSync(path.join(work, 'browser-results.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
  for (const port of [httpPort, mongoPort].filter(Boolean)) {
    const probe = createNetServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(Number(port), '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    console.log('released test port', port);
  }
}
