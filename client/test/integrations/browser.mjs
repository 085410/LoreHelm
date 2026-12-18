import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer as netServer } from 'node:net';
import { promisify } from 'node:util';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
const directory = path.dirname(fileURLToPath(import.meta.url)),
  root = path.resolve(directory, '../../..'),
  work = path.join(root, '.git/codex-integration-20261111/browser');
fs.mkdirSync(work, { recursive: true });
const require = createRequire(path.join(root, 'api/package.json'));
const mongoose = require('mongoose'),
  express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, createMethods, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createIntegrationService,
  createIntegrationRouter,
  createIntegrationAttachments,
} = require('@lorehelm/api');
const userId = new mongoose.Types.ObjectId().toString(),
  tenantId = 'integration-browser-fixture';
const user = {
  id: userId,
  _id: new mongoose.Types.ObjectId(userId),
  tenantId,
  name: '集成验收账号',
  role: 'USER',
};
const agent = {
  id: 'agent-integration-browser',
  name: '益阳市环保信息助手',
  provider: 'openAI',
  model: 'fixture',
  workflowRequired: false,
  configVersion: 1,
};
const translations = Object.fromEntries(
  ['en', 'zh-Hans'].map((locale) => [
    locale,
    JSON.parse(
      fs.readFileSync(path.join(root, 'client/src/locales', locale, 'translation.json'), 'utf8'),
    ),
  ]),
);
const source = (p) => path.join(root, p);
const hooks = `export const useLocalize=()=> (key,opts={})=>(${JSON.stringify(translations)}[document.documentElement.lang]?.[key]||key).replace(/\\{\\{(\\w+)\\}\\}/g,(_,n)=>String(opts[n]??''));export const useAuthContext=()=>({user:${JSON.stringify(user)}});`;
const modules = {
  '~/hooks': hooks,
  '~/hooks/AuthContext': hooks,
  '~/utils': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/utils/': `export {cn} from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/svgs': `export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';`,
  '~/components/Nav/AccountSettings': `export default () => null;`,
  '~/components/Chat/Menus/OpenSidebar': `export default () => null;`,
  '~/components/RemoteKnowledge/Icon': `export default () => null;`,
  [source('client/src/components/ui/brand/Guide.tsx')]: `export default () => null;`,
  '~/data-provider': `export * from '${source('client/src/data-provider/Integrations/queries.ts')}';export const useListAgentsQuery=()=>({data:{data:[${JSON.stringify(agent)}]}});`,
  '@lorehelm/client': `export {CloseButton} from '${source('packages/client/src/components/CloseButton.tsx')}';export {Button} from '${source('packages/client/src/components/Button.tsx')}';export {Input} from '${source('packages/client/src/components/Input.tsx')}';export {Textarea} from '${source('packages/client/src/components/Textarea.tsx')}';export * from '${source('packages/client/src/components/OriginalDialog.tsx')}';export {default as OGDialogTemplate} from '${source('packages/client/src/components/OGDialogTemplate.tsx')}';export * from '${source('packages/client/src/components/Select.tsx')}';export {default as Spinner} from '${source('packages/client/src/svgs/Spinner.tsx')}';export const MCPIcon = () => null;`,
};
for (const [id, value] of Object.entries(modules))
  if (id.startsWith('~/')) modules[source('client/src/' + id.slice(2))] = value;
const plugin = {
  name: 'integration-fixture',
  enforce: 'pre',
  resolveId(id) {
    if (modules[id]) return '\0fixture:' + id;
  },
  load(id) {
    if (id.startsWith('\0fixture:')) return modules[id.slice(9)];
  },
};
let mongo, vite, server, partner, browser, service;
let db, port, partnerPort;
const calls = { count: 0 };
try {
  process.env.MEILI_HOST = '';
  process.env.MEILI_MASTER_KEY = '';
  mongo = await MongoMemoryServer.create({
    instance: { dbName: 'integrations_browser' },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  db = createMethods(mongoose);
  const nativeFileId = randomUUID(),
    filePath = path.join(work, 'fixture-note.txt');
  fs.writeFileSync(filePath, 'Isolated integration attachment fixture. Not a business report.');
  await tenantStorage.run({ tenantId, userId }, async () =>
    mongoose.models.File.create({
      file_id: nativeFileId,
      user: userId,
      tenantId,
      filename: '验收附件.txt',
      filepath: filePath,
      bytes: fs.statSync(filePath).size,
      type: 'text/plain',
      source: 'local',
      object: 'file',
    }),
  );
  const attachments = createIntegrationAttachments({
    find: (user, tenantId, ids) => db.getFiles({ user, tenantId, file_id: { $in: ids } }),
    open: async (_req, file) => fs.createReadStream(file.filepath),
  });
  const answer = fs.readFileSync(source('client/test/history/fixtures/synthetic-radar.md'), 'utf8');
  service = createIntegrationService({
    mongoose,
    history: db,
    authorize: async () => agent,
    resolveUser: async () => user,
    cancel: async () => {},
    files: attachments.files,
    table: async () => null,
    execute: async (input) => {
      calls.count++;
      await input.progress('正在整理隔离验收样本。');
      const message = await db.saveMessage(
        { userId },
        {
          messageId: input.responseMessageId,
          conversationId: input.conversationId,
          parentMessageId: input.inputMessageId,
          text: answer,
          isCreatedByUser: false,
          sender: 'LoreHelm',
          endpoint: 'agents',
          files: [{ file_id: nativeFileId }],
        },
      );
      return message;
    },
  });
  await service.ready;
  const app = express();
  app.use(express.json());
  app.use(
    '/api/integrations',
    createIntegrationRouter(service, {
      authenticate: (req, _res, next) => {
        req.user = user;
        tenantStorage.run({ tenantId, userId }, () => next());
      },
      config: (_req, _res, next) => next(),
      download: attachments.download,
    }),
  );
  vite = await createViteServer({
    configFile: false,
    cacheDir: path.join(work, 'vite-cache'),
    optimizeDeps: { force: true, entries: [path.join(directory, 'ui.jsx')] },
    root: source('client'),
    publicDir: false,
    logLevel: 'error',
    plugins: [plugin],
    resolve: {
      alias: [
        {
          find: 'pdfjs-assets',
          replacement: path.dirname(
            createRequire(path.join(root, 'client/package.json')).resolve(
              'pdfjs-dist/package.json',
            ),
          ),
        },
        { find: '~', replacement: source('client/src') },
      ],
      dedupe: ['react', 'react-dom'],
    },
    define: { 'process.env.NODE_ENV': '"development"', global: 'globalThis' },
    esbuild: { jsx: 'automatic' },
    css: {
      postcss: {
        plugins: [
          require('postcss-import'),
          require('tailwindcss')({
            ...require(source('client/tailwind.config.cjs')),
            content: [
              source('client/src/components/Integrations/*.{tsx,css}'),
              source('packages/client/src/components/*.{tsx,ts}'),
            ],
          }),
          require('autoprefixer'),
        ],
      },
    },
    server: {
      middlewareMode: true,
      hmr: false,
      fs: { allow: [root] },
    },
  });
  app.get(['/', '/integrations/api'], async (req, res, next) => {
    try {
      const locale = req.query.lang === 'zh-Hans' ? 'zh-Hans' : 'en';
      res
        .type('html')
        .send(
          await vite.transformIndexHtml(
            '/',
            `<!doctype html><html lang="${locale}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/test/integrations/ui.jsx"></script></body></html>`,
          ),
        );
    } catch (e) {
      next(e);
    }
  });
  app.get('/favicon.ico', (_req, res) => res.status(204).end());
  app.use('/assets/resource-cards', express.static(source('client/public/assets/resource-cards')));
  app.use('/assets/atmosphere', express.static(source('client/public/assets/atmosphere')));
  app.get('/chart-check', async (_req, res) =>
    res
      .type('html')
      .send(
        await vite.transformIndexHtml(
          '/chart-check',
          '<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:24px;background:#f3f7fc;font-family:sans-serif}#charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}section{min-width:0;background:white;padding:18px;border:1px solid #dce5f2;border-radius:18px}p{font-size:12px;line-height:1.7;color:#52637a}</style></head><body><div id="charts"></div><script type="module" src="/test/integrations/charts.jsx"></script></body></html>',
        ),
      ),
  );
  app.use(vite.middlewares);
  server = await new Promise((resolve) => {
    const current = app.listen(0, '127.0.0.1', () => resolve(current));
  });
  port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }),
    errors = [];
  const settle = () =>
    page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
          .map((animation) => animation.finished.catch(() => {})),
      ),
    );
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error('pageerror', e.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('browser', msg.text());
  });
  console.log('fixture-api', (await fetch(origin + '/api/integrations')).status);
  let loaded = false;
  for (let attempt = 0; attempt < 3 && !loaded; attempt++) {
    await page.goto(origin + '/integrations/api');
    loaded = await page
      .getByText('No API channels yet.', { exact: false })
      .waitFor({ timeout: 15000 })
      .then(
        () => true,
        () => false,
      );
  }
  if (!loaded) {
    fs.writeFileSync(path.join(work, 'failed.html'), await page.content());
    await page.screenshot({ path: path.join(work, 'failed.png'), fullPage: true });
    throw new Error('Integration fixture did not render: ' + errors.join('; '));
  }
  await page.evaluate(async () => {
    await document.querySelector('.integration-hero img').decode();
  });
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    const hero = await page.locator('.integration-hero').boundingBox();
    assert(hero.x <= 28 && hero.x + hero.width >= width - 28);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const chinese = await browser.newPage({ viewport: { width: 393, height: 852 } });
  let chineseLoaded = false;
  for (let attempt = 0; attempt < 3 && !chineseLoaded; attempt++) {
    await chinese.goto(origin + '/integrations/api?lang=zh-Hans');
    chineseLoaded = await chinese
      .getByText('还没有发布记录。', { exact: false })
      .waitFor({ timeout: 10000 })
      .then(
        () => true,
        () => false,
      );
  }
  if (!chineseLoaded)
    throw new Error('Chinese fixture did not render: ' + (await chinese.content()));
  assert.doesNotMatch(
    await chinese.locator('.integration-container').innerText(),
    /MCP|智能体编排|额度/,
  );
  await chinese.screenshot({ path: path.join(work, 'hero-393.png'), fullPage: true });
  await chinese.getByRole('button', { name: '发布 API', exact: true }).click();
  const chineseDialog = chinese.getByRole('dialog');
  await chineseDialog.getByText('接入名称', { exact: true }).waitFor();
  assert.doesNotMatch(await chineseDialog.innerText(), /MCP|智能体编排|额度/);
  assert.match(
    await chineseDialog.getByRole('combobox', { name: '智能体' }).innerText(),
    /益阳市环保信息助手/,
  );
  await chinese.close();
  const publish = page.getByRole('button', { name: 'Publish API channel', exact: true });
  const usesThemeColor = await publish.evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--surface-submit)';
    element.appendChild(probe);
    const matches = getComputedStyle(element).backgroundColor === getComputedStyle(probe).backgroundColor;
    probe.remove();
    return matches;
  });
  assert(usesThemeColor);
  assert.equal(await page.getByText('Shared history quota', { exact: false }).count(), 0);
  await publish.click();
  await page.getByLabel('Channel name', { exact: true }).fill('数字人 · 演示工作区');
  await page.getByRole('combobox', { name: 'Who can connect' }).click();
  await page.getByRole('option', { name: 'API key', exact: true }).click();
  await page.getByRole('combobox', { name: 'Agent', exact: true }).click();
  await page.getByRole('option', { name: agent.name }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Publish API channel', exact: true })
    .click();
  const secretDialog = page.getByRole('dialog');
  await secretDialog.getByRole('heading', { name: 'Save this API key now' }).waitFor();
  const key = await secretDialog.locator('code').first().textContent();
  assert.match(key, /^rc_pub_/);
  const url = (await secretDialog.locator('code').nth(1).textContent()) + '/chat';
  await secretDialog.getByRole('button', { name: 'I have saved the key' }).click();
  assert(!(await page.textContent('body')).includes(key));
  await settle();
  await page.screenshot({ path: path.join(work, 'catalog.png'), fullPage: true });
  await page.getByRole('link', { name: 'Open 数字人 · 演示工作区' }).click();
  await page.getByRole('button', { name: 'Pause access', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('link', { name: 'Open 数字人 · 演示工作区' }).waitFor();
  await page.getByRole('link', { name: 'Open 数字人 · 演示工作区' }).click();
  await page.screenshot({ path: path.join(work, 'desktop.png'), fullPage: true });
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  const requestId = randomUUID(),
    question = {
      externalUserId: 'digital-human-user-1',
      requestId,
      message: '用合成历史样本验收结构化返回',
      stream: false,
    };
  const started = await fetch(url, { method: 'POST', headers, body: JSON.stringify(question) });
  assert.equal(started.status, 202);
  const run = await started.json();
  let completed;
  for (let i = 0; i < 100; i++) {
    completed = await (
      await fetch(
        `${url.replace(/\/chat$/, '')}/runs/${run.id}?externalUserId=digital-human-user-1`,
        { headers },
      )
    ).json();
    if (completed.status === 'done') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(completed.status, 'done');
  assert.equal(completed.result.blocks.filter((b) => b.type === 'chart').length, 3);
  assert.equal(completed.result.files.length, 1);
  const file = await fetch(
    origin + completed.result.files[0].downloadUrl + '?externalUserId=digital-human-user-1',
    { headers },
  );
  assert.equal(file.status, 200);
  assert.equal(await file.text(), fs.readFileSync(filePath, 'utf8'));
  assert.equal(
    (
      await fetch(
        origin + completed.result.files[0].downloadUrl + '?externalUserId=different-user',
        { headers },
      )
    ).status,
    404,
  );
  await fetch(url, { method: 'POST', headers, body: JSON.stringify(question) });
  assert.equal(calls.count, 1);
  const usageBeforeDelete = await tenantStorage.run({ tenantId, userId }, async () =>
    db.getConversationHistoryUsage(userId),
  );
  assert.equal(usageBeforeDelete.current, 0);
  const activity = page.locator('.integration-activity');
  await activity.getByText('Last request received').waitFor();
  await activity.getByText('No activity recorded').waitFor({ state: 'hidden', timeout: 20000 });
  await page.getByRole('button', { name: 'Pause access', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Pause access', exact: true }).click();
  await page.getByText('Paused', { exact: true }).waitFor();
  assert.equal(
    (await fetch(url, { method: 'POST', headers, body: JSON.stringify(question) })).status,
    401,
  );
  await page.getByRole('button', { name: 'Resume access', exact: true }).click();
  await page.getByText('Accepting requests', { exact: true }).waitFor();
  assert.equal(
    (await fetch(url, { method: 'POST', headers, body: JSON.stringify(question) })).status,
    202,
  );
  await page.getByRole('button', { name: 'Developer guide', exact: true }).click();
  await page.getByRole('dialog').getByText('Developer guide', { exact: true }).first().waitFor();
  const keyGuideDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Markdown', exact: true }).click();
  const keyGuide = await keyGuideDownload;
  assert.match(keyGuide.suggestedFilename(), /\.md$/);
  const markdown = fs.readFileSync(await keyGuide.path(), 'utf8');
  assert(markdown.includes(url.replace(/\/chat$/, '') + '/sessions/{sessionId}/messages'));
  assert(!markdown.includes(key));
  const snippets = [...markdown.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((match) => match[1]);
  assert.equal(snippets.length, 8);
  const [setup, keyPrompt, ...commands] = snippets;
  assert.match(setup, /LOREHELM_BASE=/);
  assert.match(keyPrompt, /read -rsp/);
  const { stdout } = await promisify(execFile)('bash', ['-e', '-c', commands.join('\n')], {
    env: {
      ...process.env,
      LOREHELM_BASE: url.replace(/\/chat$/, ''),
      LOREHELM_KEY: key,
      LOREHELM_TEST_USER: '',
      LOREHELM_CREATE_ID: '',
      LOREHELM_MESSAGE_ID: '',
    },
    timeout: 30_000,
  });
  assert.deepEqual(
    [...stdout.matchAll(/HTTP\/1\.1 (\d{3}) /g)].map((match) => match[1]),
    ['200', '200', '200', '200', '204'],
  );
  assert.match(stdout, /"type":"end"/);
  await settle();
  await page.screenshot({ path: path.join(work, 'desktop-guide.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'External app conversations', exact: true }).click();
  await page.getByRole('dialog').getByText(question.message, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.goBack();
  for (const width of [320, 375, 393, 440, 768]) {
    await page.setViewportSize({ width, height: width <= 375 ? 667 : 900 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', { name: 'Publish API channel', exact: true }).click();
    await settle();
    const bounds = await page.getByRole('dialog').boundingBox();
    assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert(bounds.y >= 0 && bounds.y + bounds.height <= (width <= 375 ? 667 : 900) + 1);
    await page.getByRole('combobox', { name: 'Agent', exact: true }).focus();
    await page.keyboard.press('ArrowDown');
    await page.getByRole('option', { name: agent.name }).waitFor();
    await page.keyboard.press('Enter');
    await settle();
    await page.screenshot({ path: path.join(work, `mobile-${width}.png`), fullPage: true });
    await page.keyboard.press('Escape');
    await settle();
    await page.getByRole('button', { name: 'Publish API channel', exact: true }).waitFor();
    assert(
      await page
        .getByRole('button', { name: 'Publish API channel', exact: true })
        .evaluate((el) => document.activeElement === el),
    );
  }
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await settle();
  await page.screenshot({ path: path.join(work, 'dark.png'), fullPage: true });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.getByRole('link', { name: 'Open 数字人 · 演示工作区' }).click();
  await page.getByRole('button', { name: 'Rotate key', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByRole('heading', { name: 'Save this API key now' }).waitFor();
  const newKey = await page.getByRole('dialog').locator('code').first().textContent();
  assert.notEqual(newKey, key);
  assert.equal(
    (await fetch(url, { method: 'POST', headers, body: JSON.stringify(question) })).status,
    401,
  );
  await page.getByRole('button', { name: 'I have saved the key' }).click();
  await page.getByRole('button', { name: 'External app conversations', exact: true }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const usage = await tenantStorage.run({ tenantId, userId }, async () =>
    db.getConversationHistoryUsage(userId),
  );
  assert.equal(usage.current, 0);
  const partnerApp = express();
  partnerApp.get('/', (_req, res) =>
    res.type('html').send('<!doctype html><title>Yiyang test platform</title>'),
  );
  partner = await new Promise((resolve) => {
    const current = partnerApp.listen(0, '127.0.0.1', () => resolve(current));
  });
  partnerPort = partner.address().port;
  const partnerOrigin = `http://127.0.0.1:${partnerPort}`;
  const yiyang = await browser.newPage({ viewport: { width: 393, height: 852 } });
  yiyang.on('pageerror', (error) => errors.push(error.message));
  for (let attempt = 0; attempt < 3; attempt++) {
    await yiyang.goto(origin + '/integrations/api?lang=zh-Hans');
    const loaded = await yiyang
      .getByRole('button', { name: '发布 API', exact: true })
      .waitFor({ timeout: 10000 })
      .then(
        () => true,
        () => false,
      );
    if (loaded) break;
  }
  await yiyang.getByRole('button', { name: '发布 API', exact: true }).click();
  const yiyangDialog = yiyang.getByRole('dialog');
  await yiyangDialog.getByLabel('允许访问的 IP 或网段').fill('127.0.0.1');
  await yiyangDialog.getByLabel('允许访问的网页地址').fill(partnerOrigin);
  await yiyangDialog.getByRole('button', { name: '发布 API', exact: true }).click();
  await yiyangDialog.getByText('开发者指南', { exact: true }).waitFor();
  assert.equal(await yiyangDialog.locator('.integration-api-list summary').count(), 6);
  const allowlistGuideDownload = yiyang.waitForEvent('download');
  await yiyangDialog.getByRole('button', { name: '导出 Markdown', exact: true }).click();
  const allowlistGuide = await allowlistGuideDownload;
  const allowlistMarkdown = fs.readFileSync(await allowlistGuide.path(), 'utf8');
  assert(allowlistMarkdown.includes('## 发送消息'));
  assert(!allowlistMarkdown.includes('Authorization: Bearer'));
  const guideHeader = await yiyangDialog.locator('.integration-guide-header').boundingBox();
  const downloadButton = await yiyangDialog
    .getByRole('button', { name: '导出 Markdown' })
    .boundingBox();
  assert(downloadButton.x + downloadButton.width <= guideHeader.x + guideHeader.width + 10);
  await yiyangDialog.getByText('发送消息', { exact: true }).click();
  await yiyangDialog.locator('pre').filter({ hasText: 'CONVERSATION_HISTORY_LIMIT' }).waitFor();
  await yiyang.screenshot({ path: path.join(work, 'yiyang-guide-393.png'), fullPage: true });
  await yiyang.keyboard.press('Escape');
  await yiyang.getByRole('link', { name: '打开 益阳平台' }).click();
  await yiyang.getByRole('button', { name: '后退', exact: true }).click();
  await yiyang.getByRole('link', { name: '打开 益阳平台' }).click();
  const yiyangCard = yiyang.locator('.integration-card').filter({ hasText: '益阳平台' });
  const yiyangBase = await yiyangCard.locator('code').textContent();
  assert.match(yiyangBase, /\/api\/integrations\/v1\/[a-f\d-]+$/);
  await yiyangCard.getByRole('button', { name: '访问设置', exact: true }).click();
  assert.equal(await yiyangDialog.getByLabel('允许访问的网页地址').inputValue(), partnerOrigin);
  await yiyangDialog.getByRole('button', { name: '保存', exact: true }).click();
  await yiyangDialog.waitFor({ state: 'hidden' });
  await yiyangCard.screenshot({ path: path.join(work, 'yiyang-card-393.png') });
  const partnerPage = await browser.newPage();
  await partnerPage.goto(partnerOrigin);
  const crossed = await partnerPage.evaluate(async (base) => {
    const externalUserId = 'yiyang-browser-user';
    const headers = { 'Content-Type': 'application/json' };
    const draft = await fetch(base + '/sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ externalUserId, requestId: crypto.randomUUID() }),
    });
    const session = await draft.json();
    const sent = await fetch(base + '/sessions/' + session.id + '/messages', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        externalUserId,
        requestId: crypto.randomUUID(),
        message: '浏览器跨域验证',
      }),
    });
    const events = await sent.text();
    const list = await fetch(base + '/sessions?externalUserId=' + externalUserId);
    return { created: draft.status, sent: sent.status, events, list: await list.json() };
  }, yiyangBase);
  assert.equal(crossed.created, 201);
  assert.equal(crossed.sent, 200);
  assert.match(crossed.events, /"type":"end"/);
  assert.equal(crossed.list.usage.current, 1);
  await partnerPage.close();
  await yiyangCard.getByRole('button', { name: '外部应用的会话', exact: true }).click();
  await yiyangDialog.getByLabel('平台用户编号').fill('yiyang-browser-user');
  await yiyangDialog.getByRole('button', { name: '搜索', exact: true }).click();
  await yiyangDialog.getByText('这位用户已保存 1 个会话，上限 30 个。').waitFor();
  await yiyang.close();
  assert.equal(errors.length, 0, errors.join('\n'));
  const chartPage = await browser.newPage({ viewport: { width: 1200, height: 1120 } });
  chartPage.on('pageerror', (error) => errors.push(error.message));
  await chartPage.goto(origin + '/chart-check');
  await chartPage.waitForFunction(() => typeof window.__renderIntegrationCharts === 'function');
  await chartPage.evaluate(
    (blocks) => window.__renderIntegrationCharts(blocks),
    completed.result.blocks,
  );
  assert.equal(await chartPage.locator('#charts svg').count(), 3);
  await chartPage.screenshot({ path: path.join(work, 'echarts-json.png'), fullPage: true });
  await chartPage.close();
  fs.writeFileSync(
    path.join(work, 'result.json'),
    JSON.stringify(
      {
        passed: true,
        viewports: [320, 375, 393, 440, 768, 1440],
        apiCalls: calls.count,
        structuredCharts: 3,
        privateDownload: true,
        quotaAfterDelete: usage.current,
        errors,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(work, 'response.json'), JSON.stringify(completed.result, null, 2));
  console.log(
    'Browser acceptance passed: allowlisted cross-origin conversation, user history, guide and access settings, API key, charts, pause, and mobile keyboard.',
  );
} finally {
  await browser?.close();
  await service?.close();
  await vite?.close();
  if (server)
    await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  if (partner)
    await new Promise((resolve, reject) => partner.close((e) => (e ? reject(e) : resolve())));
  await mongoose.disconnect();
  const mongoPort = mongo ? Number(new URL(mongo.getUri()).port) : null;
  await mongo?.stop();
  for (const released of [port, partnerPort, mongoPort].filter(Boolean))
    await new Promise((resolve, reject) => {
      const probe = netServer();
      probe.once('error', reject);
      probe.listen(released, '127.0.0.1', () => probe.close((e) => (e ? reject(e) : resolve())));
    });
  console.log('Fixture HTTP and MongoDB ports released.');
}
