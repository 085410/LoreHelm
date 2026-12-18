import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { build } from 'vite';

const directoryMode = process.argv.includes('--directory');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const { parseWorkflowDraft, validateWorkflowDefinition } = require(
  path.join(root, 'packages/api/dist/index.cjs'),
);
const work = path.join(
  root,
  directoryMode ? '.git/codex-directory-browser' : '.git/codex-rateweave-browser',
);
fs.mkdirSync(work, { recursive: true });
const source = (file) => path.join(root, file);
const apiOption = process.argv.indexOf('--api-base');
const apiBase = apiOption < 0 ? undefined : new URL(process.argv[apiOption + 1]);
if (apiBase && (apiBase.protocol !== 'http:' || apiBase.hostname !== '127.0.0.1'))
  throw new Error('Fixture API must be an explicit loopback HTTP server');
const fixtureInfo = apiBase
  ? await fetch(new URL('/api/fixture-info', apiBase)).then((response) => {
      if (!response.ok) throw new Error('Real API fixture is unavailable');
      return response.json();
    })
  : undefined;
const fixtureIdentity = {
  userId: fixtureInfo?.userId ?? 'fixture-author',
  tenantId: fixtureInfo?.tenantId ?? 'workbench-controlled-fixture',
  assistantId: fixtureInfo?.assistantId ?? 'fixture-assistant',
  workflowId: fixtureInfo?.workflowId ?? 'f1000000-0000-4000-8000-000000000001',
  realApi: Boolean(apiBase),
};
const modules = {
  '~/hooks': `export {default as useMediaQuery} from '${source('packages/client/src/hooks/useMediaQuery.tsx')}';export { default as useLocalize } from '${source('client/src/hooks/useLocalize.ts')}';export {useAuthContext} from '~/hooks/AuthContext';export const useHasAccess=()=>true;export const useAgentModelOptions=()=>({models:window.__RATEWEAVE_FIXTURE__?.realApi?{WorkbenchFixture:['fixture-data-agent','fixture-report-agent']}:{openAI:['fixture-model','fixture-reviewer']},providers:window.__RATEWEAVE_FIXTURE__?.realApi?[{value:'WorkbenchFixture',label:'受控 HTTP 模型'}]:[{value:'openAI',label:'受控模型'}],isLoading:false});export const useSelectAgent=()=>({onSelect:async(id)=>{window.history.pushState({},'', '/fixture-chat/'+id);window.dispatchEvent(new PopStateEvent('popstate'));}});`,
  '~/hooks/AuthContext':
    'export const useAuthContext=()=>({user:{id:window.__RATEWEAVE_FIXTURE__?.userId??"fixture-author",tenantId:window.__RATEWEAVE_FIXTURE__?.tenantId??"fixture-tenant"}});',
  '~/data-provider': `export * from '${source('client/src/data-provider/Workflows/queries.ts')}';export {useMCPEnablementQuery} from '${source('client/src/data-provider/MCP/queries.ts')}';export {useFileDownload,useSharedFileDownload,useCodeOutputDownload,useFilePreview} from '${source('client/src/data-provider/Files/queries.ts')}';import {useQuery,useMutation} from '@tanstack/react-query';import {dataService,QueryKeys} from '@lorehelm/data-provider';export const useAgentManagementQuery=()=>({data:{personal:true,organization:sessionStorage.getItem('fixture-role')==='admin',catalog:sessionStorage.getItem('fixture-role')==='admin'},isLoading:false});export const useBusinessSkillManagementQuery=()=>({data:{tenant:false,platform:false},isLoading:false});export const useSharedKnowledgeBasesQuery=()=>useQuery(['fixture-knowledge'],()=>fetch('/api/knowledge/shared').then(r=>r.json()));export const useCreateAgentMutation=(options)=>{const q=useMutation(dataService.createAgent,{onSuccess:options?.onSuccess,onError:options?.onError});return q;};export const useMyAssistantsQuery=({enabled})=>useQuery([QueryKeys.agents,'fixture'],()=>fetch('/api/agents').then(r=>r.json()),{enabled});`,
  '~/hooks/Agents/useAgentEditor': `import {useQuery} from '@tanstack/react-query';export default function useAgentEditor(id){const agentQuery=useQuery(['fixture-agent',id],()=>fetch('/api/agents/'+id+'/expanded').then(r=>r.json()),{enabled:Boolean(id)});return {agentQuery,canEdit:agentQuery.data?.author===(window.__RATEWEAVE_FIXTURE__?.userId??'fixture-author')&&agentQuery.data?.sourceType!=='PLATFORM_MANAGED',isLoading:Boolean(id)&&agentQuery.isInitialLoading}}`,
  '~/Providers': 'export const useShareContext=()=>({shareId:undefined});',
  '~/store': `import {atom} from 'recoil';import user from '${source('client/src/store/user.ts')}';export default {...user,queriesEnabled:atom({key:'fixture-queries-enabled',default:true})};`,
  '~/components/SidePanel/Agents/AgentPanelSwitch': `export {default} from '${source('client/test/workflows/agent-form-fixture.tsx')}';`,
  [source('client/src/components/Agents/Center/KnowledgeBaseBinding.tsx')]:
    `import {forwardRef} from 'react';export default forwardRef(function Knowledge(){return null});`,
  [source('client/src/components/Agents/Center/Organization.tsx')]:
    `export default function Admin(){return <p>管理员权限操作不在此个人用户界面夹具中模拟。</p>}`,
  [source('client/src/components/Agents/Center/Platform.tsx')]:
    `export default function Official(){return <p>官方目录管理不在此个人用户界面夹具中模拟。</p>}`,

  '~/utils': `import React from 'react';export { cn } from '${source('packages/client/src/utils/utils.ts')}';export {isHttpDownloadTarget,triggerDownload} from '${source('client/src/utils/downloadFile.ts')}';export {addFileToCache,sortPagesByRelevance} from '${source('client/src/utils/files.ts')}';export {default as logger} from '${source('client/src/utils/logger.ts')}';export const renderAgentAvatar=(a)=>React.createElement('span',{className:'flex size-12 items-center justify-center rounded-xl bg-surface-secondary text-xl', 'aria-hidden':true},a.sourceType==='PLATFORM_MANAGED'?'R':a.name?.slice(0,1));`,
  '~/utils/': `export { cn } from '${source('packages/client/src/utils/utils.ts')}';`,
  '~/svgs': `export { default as Spinner } from '${source('packages/client/src/svgs/Spinner.tsx')}';`,
  '~/components/Chat/Menus/OpenSidebar': 'export default function Sidebar(){return null}',
  '@lorehelm/client': [
    `export {TooltipAnchor} from '${source('packages/client/src/components/Tooltip.tsx')}';`,
    `export * from '${source('packages/client/src/svgs/index.ts')}';`,
    `export const useToastContext=()=>({showToast:({message})=>window.dispatchEvent(new CustomEvent('fixture-toast',{detail:message}))});`,
    `export * from '${source('packages/client/src/components/Resizable.tsx')}';`,
    `export {default as ControlCombobox} from '${source('packages/client/src/components/ControlCombobox.tsx')}';`,
    `export * from '${source('packages/client/src/components/OriginalDialog.tsx')}';`,
    `export * from '${source('packages/client/src/components/Select.tsx')}';`,
    `export * from '${source('packages/client/src/components/DropdownMenu.tsx')}';`,
    `export * from '${source('packages/client/src/components/CloseButton.tsx')}';`,
    `export { default as OGDialogTemplate } from '${source('packages/client/src/components/OGDialogTemplate.tsx')}';`,
    `export { Button } from '${source('packages/client/src/components/Button.tsx')}';`,
    `export { Input } from '${source('packages/client/src/components/Input.tsx')}';`,
    `export { default as Spinner } from '${source('packages/client/src/svgs/Spinner.tsx')}';`,
    `export { default as useMediaQuery } from '${source('packages/client/src/hooks/useMediaQuery.tsx')}';`,
  ].join(''),
};
if (directoryMode)
  modules['~/components/SidePanel/Builder/PanelSwitch'] =
    'export default function LegacyBuilder(){return null}';
await build({
  configFile: false,
  root: source('client'),
  logLevel: 'error',
  plugins: [
    {
      name: 'rateweave-ui-fixture',
      enforce: 'pre',
      resolveId(id, importer) {
        if (importer && id.startsWith('.')) {
          const candidate = path.resolve(path.dirname(importer), id) + '.tsx';
          if (modules[candidate]) return '\0fixture:' + candidate;
        }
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
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: { 'pdfjs-assets': path.dirname(require.resolve('pdfjs-dist/package.json')) },
  },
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
      entry: source(
        directoryMode
          ? 'client/test/mcp/directory-browser.tsx'
          : 'client/test/workflows/browser.tsx',
      ),
      formats: ['es'],
      fileName: () => 'fixture.js',
      cssFileName: 'fixture',
    },
  },
});

if (process.argv.includes('--build-only')) {
  console.log('RATEWEAVE_UI_FIXTURE_BUNDLE_READY');
  process.exit(0);
}

const timestamp = () => new Date().toISOString();
const definition = {
  schemaVersion: 1,
  nodes: [
    {
      id: 'source',
      name: '读取数据',
      type: 'mcp',
      position: { x: 32, y: 200 },
      inputs: {},
      config: {
        serverName: 'fixture-source',
        toolName: 'read_numbers',
        contractFingerprint: 'fixture-contract-v1',
        effect: 'read',
      },
    },
    {
      id: 'compute',
      name: 'Python 计算',
      type: 'python',
      position: { x: 308, y: 200 },
      inputs: { data: { kind: 'node', nodeId: 'source', path: '' } },
      config: { code: "import json\nprint(json.dumps(inputs['data']))", timeoutMs: 30000 },
    },
    {
      id: 'answer',
      name: '大模型分析',
      type: 'llm',
      position: { x: 584, y: 200 },
      inputs: { data: { kind: 'node', nodeId: 'compute', path: '' } },
      config: { prompt: '{{data}}' },
    },
    {
      id: 'deliver',
      name: '对话输出',
      type: 'output',
      position: { x: 860, y: 200 },
      inputs: { text: { kind: 'node', nodeId: 'answer', path: 'text' } },
      config: {},
    },
  ],
  edges: [
    { source: 'source', target: 'compute' },
    { source: 'compute', target: 'answer' },
    { source: 'answer', target: 'deliver' },
  ],
};
const draft = {
  workflowId: 'f1000000-0000-4000-8000-000000000001',
  name: '受控演示 · 数据计算与解读',
  revision: 1,
  definition,
  publishedVersionId: 'f2000000-0000-4000-8000-000000000001',
  createdAt: timestamp(),
  updatedAt: timestamp(),
};
const drafts = new Map([[draft.workflowId, draft]]);
const versions = [
  {
    workflowId: draft.workflowId,
    versionId: 'f2000000-0000-4000-8000-000000000001',
    version: 1,
    name: draft.name,
    definition: structuredClone(definition),
    digest: createHash('sha256').update(JSON.stringify(definition)).digest('hex'),
    publishedAt: timestamp(),
  },
];
let binding = null;
const requests = [];
const { agentWorkbenchConfigSchema } = require(
  path.join(root, 'packages/data-provider/dist/index.js'),
);
let workbench = {
  assistantId: 'fixture-assistant',
  revision: 1,
  updatedAt: timestamp(),
  config: agentWorkbenchConfigSchema.parse({
    name: '经营数据分析助手',
    description: '智能体编辑弹窗与下拉菜单界面验收。接口数据、模型及工具均为受控 fixture。',
    mode: 'workflow',
    promptContextVersion: 2,
    workflow: { kind: 'draft', workflowId: draft.workflowId, revision: draft.revision },
    conversation_starters: ['分析武汉上个月的经营情况', '请生成报告'],
  }),
};
if (process.argv.includes('--debug-bridge')) {
  workbench.config.mode = 'workflow';
  workbench.config.workflow = {
    kind: 'draft',
    workflowId: draft.workflowId,
    revision: draft.revision,
  };
}
const workbenches = new Map([['fixture-assistant', workbench]]);
const toolCatalog = [
  {
    ref: {
      source: 'mcp',
      resourceId: 'fixture-source',
      operation: 'read_numbers',
      contractFingerprint: 'fixture-contract-v1',
    },
    resourceName: '经营数据服务',
    name: '查询地区期间经营数据',
    description: '受控只读数据契约，按地区和期间查询。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', description: '地区名称' },
        period: { type: 'string', description: '统计期间' },
        limit: { type: 'integer', default: 10 },
        metric: { type: 'string', enum: ['revenue', 'cost'] },
        options: { type: 'object' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['region', 'period'],
      additionalProperties: false,
    },
    output: { kind: 'mcp' },
    adapter: 'fixture',
    dependency: { status: 'READY' },
    network: 'remote',
    effect: 'read',
  },
  {
    ref: {
      source: 'builtin',
      resourceId: 'builtin.office',
      operation: 'word_report',
      version: '1',
      digest: 'fixture-package',
    },
    resourceName: '企业文档',
    name: '创建 Word 报告',
    description: '结构化章节进入受控文档执行器。此UI夹具不实际生成文件。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        sections: { type: 'array', items: { type: 'object' } },
      },
      required: ['title', 'sections'],
      additionalProperties: false,
    },
    output: {
      kind: 'schema',
      schema: {
        type: 'object',
        properties: {
          files: { type: 'array', items: { type: 'object' } },
          title: { type: 'string' },
        },
      },
    },
    adapter: 'fixture',
    dependency: { status: 'READY' },
    network: 'local',
    effect: 'artifact',
  },
];

const agents = new Map([
  [
    'fixture-assistant',
    {
      id: 'fixture-assistant',
      name: '经营数据分析助手',
      description: '将授权业务数据经 Python 计算交给大模型解读。固定入口工作流，可展开运行审计。',
      author: 'fixture-author',
      sourceType: 'TENANT_MANAGED',
      greeting: '你好，我可以帮助分析授权的经营数据。请告诉我本次关注的问题。',
      conversation_starters: ['分析本季度数据趋势', '解释主要异常项'],
      provider: 'openAI',
      model: 'fixture-model',
      instructions: '请基于证据分析。',
      workbench: { mode: 'workflow', draftRevision: 1, status: 'DRAFT' },
      workflowRequired: true,
      workflowSetup: { status: 'READY' },
    },
  ],
  [
    'fixture-official',
    {
      id: 'fixture-official',
      name: 'Rate 企业报告助理',
      description: '官方智能体只读配置示例，展示开场白与建议问题。',
      author: 'fixture-official-author',
      sourceType: 'PLATFORM_MANAGED',
      greeting: '欢迎使用 Rate 报告助理。',
      conversation_starters: ['如何开始准备报告？'],
      provider: 'openAI',
      model: 'fixture-model',
    },
  ],
  [
    'fixture-shared',
    {
      id: 'fixture-shared',
      name: '组织知识问答',
      description: '已共享给当前用户的旧版智能体，保留历史配置读取和聊天入口。',
      author: 'fixture-colleague',
      sourceType: 'TENANT_MANAGED',
      greeting: '你好，请提出你的知识问题。',
      conversation_starters: [],
      provider: 'openAI',
      model: 'fixture-model',
    },
  ],
]);
binding = {
  assistantId: 'fixture-assistant',
  mode: 'workflow',
  workflowId: draft.workflowId,
  versionId: 'f2000000-0000-4000-8000-000000000001',
  bindingVersion: 1,
  assistantConfigVersion: 1,
};
const domainId = '100000000000000000000001',
  revisionId = '200000000000000000000001';
const domain = {
  skillId: domainId,
  name: '经营分析领域能力',
  revisionId,
  revision: 1,
  instructions: '根据选定的业务规则组织分析。引用数据证据，不编造业务结论。',
  resources: [
    {
      resourceKey: 'variance-rules',
      name: '异常分析规则',
      content: '同比或环比偏差超过阈值时，明确说明口径与证据。',
      status: 'ACTIVE',
      requiredCapabilities: [{ key: 'business.read' }],
    },
  ],
  capabilities: [{ key: 'business.read' }],
  toolRefs: [
    {
      mappingId: '300000000000000000000001',
      capabilityKey: 'business.read',
      providerKind: 'MCP',
      providerId: 'fixture-source',
      toolName: 'read_numbers',
      contractFingerprint: 'fixture-contract-v1',
      inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
    },
  ],
};

const draftError = (value) => {
  try {
    parseWorkflowDraft(value);
    return undefined;
  } catch (error) {
    return error.code ?? 'WORKFLOW_INVALID_DEFINITION';
  }
};
const run = {
  runId: 'fixture-run',
  workflowId: draft.workflowId,
  versionId: 'f2000000-0000-4000-8000-000000000001',
  version: 1,
  assistantId: 'fixture-assistant',
  conversationId: 'fixture-conversation',
  messageId: 'fixture-message',
  status: 'SUCCEEDED',
  createdAt: timestamp(),
};
const events = Array.from({ length: 101 }, (_, index) => ({
  runId: run.runId,
  sequence: index + 1,
  type: index === 0 || index === 100 ? 'run' : 'node',
  status: index === 0 ? 'RUNNING' : 'SUCCEEDED',
  nodeId:
    index === 0 || index === 100
      ? undefined
      : ['source', 'compute', 'answer', 'deliver'][index % 4],
  occurredAt: timestamp(),
  durationMs: 2,
}));
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture');
  const pathname = url.pathname;
  const json = (data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (
    apiBase &&
    [
      '/api/workflows',
      '/api/files',
      '/api/fixture-files',
      '/api/agents',
      '/api/models',
      '/api/mcp',
    ].some((prefix) => pathname === prefix || pathname.startsWith(prefix + '/'))
  ) {
    const upstream = http.request(
      new URL(req.url, apiBase),
      {
        method: req.method,
        headers: {
          ...(req.headers['content-type'] ? { 'content-type': req.headers['content-type'] } : {}),
          ...(req.headers.accept ? { accept: req.headers.accept } : {}),
        },
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.on('error', () => json({ error: 'FIXTURE_UPSTREAM_UNAVAILABLE' }, 502));
    req.pipe(upstream);
    res.on('close', () => upstream.destroy());
    return;
  }
  if (pathname === '/api/knowledge/shared')
    return json([{ id: 'fixture-knowledge', name: '受控企业知识库', status: 'READY' }]);
  if (pathname === '/api/mcp/directory')
    return json({
      servers: [
        {
          serverId: 'f10000000000000000000001',
          serverName: 'fixture-source',
          displayName: '经营数据服务',
          description: '受控只读 UI 选项，不连接真实业务服务。',
          sourceType: 'TENANT_MANAGED',
          category: 'OTHER',
          serverEnabled: true,
          discoveryStatus: 'ready',
          available: true,
          tools: toolCatalog
            .filter((tool) => tool.ref.source === 'mcp')
            .map((tool) => ({
              name: tool.ref.operation,
              description: tool.description,
              inputSchema: tool.inputSchema,
              enabled: true,
            })),
        },
      ],
      management: { organization: false, catalog: false, networkPolicy: false },
    });
  if (pathname === '/api/agents' || /^\/api\/agents\/[^/]+(?:\/expanded)?$/.test(pathname)) {
    if (req.method === 'GET')
      return json(
        pathname === '/api/agents'
          ? { data: Array.from(agents.values()) }
          : agents.get(pathname.split('/')[3]),
      );
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const input = raw ? JSON.parse(raw) : {};
    const id =
      pathname === '/api/agents' ? 'fixture-created-' + agents.size : pathname.split('/')[3];
    const agent = {
      ...agents.get(id),
      ...input,
      id,
      author: 'fixture-author',
      sourceType: 'TENANT_MANAGED',
      workflowRequired: true,
      workflowSetup: { status: 'READY' },
      configVersion: (agents.get(id)?.configVersion ?? 0) + 1,
    };
    agents.set(id, agent);
    if (!workbenches.has(id))
      workbenches.set(id, {
        assistantId: id,
        revision: 1,
        updatedAt: timestamp(),
        config: agentWorkbenchConfigSchema.parse({
          name: agent.name,
          description: agent.description ?? '',
          promptContextVersion: 2,
        }),
      });
    requests.push({ method: req.method, pathname, input });
    fs.writeFileSync(path.join(work, 'requests.json'), JSON.stringify(requests, null, 2));
    return json(agent);
  }
  if (pathname.startsWith('/api/workflows')) {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const input = raw ? JSON.parse(raw) : {};
    requests.push({ method: req.method, pathname, input });
    fs.writeFileSync(path.join(work, 'requests.json'), JSON.stringify(requests, null, 2));
    if (pathname === '/api/workflows/domains')
      return url.searchParams.get('scope') === 'PLATFORM'
        ? json({ error: 'FORBIDDEN' }, 403)
        : json({
            domains: [
              {
                skillId: domainId,
                name: domain.name,
                description: '固定领域提示词、规则和已授权映射',
                revisionId,
              },
            ],
          });
    if (pathname === '/api/workflows/domains/' + domainId)
      return url.searchParams.get('scope') === 'PLATFORM'
        ? json({ error: 'FORBIDDEN' }, 403)
        : json({ domain });
    if (pathname === '/api/workflows/reusable') return json({ workflows: [] });
    if (pathname === '/api/workflows/tool-catalog') return json({ tools: toolCatalog });
    if (pathname === '/api/workflows/migration')
      return json({
        plugins: [
          {
            id: 'fixture-history',
            name: '历史市场包（受控记录）',
            version: '1',
            status: 'REPAIR_REQUIRED',
            reason: '旧市场已下线，需要映射到固定内置版本。',
          },
        ],
        connections: [],
      });
    if (/^\/api\/workflows\/agents\/[^/]+\/workbench(?:\/(?:publish|debug))?$/.test(pathname)) {
      const currentAssistantId = pathname.split('/')[4];
      let workbench = workbenches.get(currentAssistantId);
      if (!workbench) return json({ error: 'WORKBENCH_NOT_FOUND' }, 404);
      if (req.method === 'GET') return json({ workbench });
      if (input.expectedRevision !== workbench.revision)
        return json({ error: 'WORKBENCH_REVISION_CONFLICT' }, 409);
      if (pathname.endsWith('/debug')) {
        const runId = randomUUID();
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const event = {
          runId,
          sequence: 1,
          type: 'node',
          nodeId: 'fixture-agent',
          status: 'RUNNING',
          occurredAt: timestamp(),
        };
        res.write(JSON.stringify({ type: 'event', event }) + '\n');
        res.write(JSON.stringify({ type: 'text', text: '[界面受控响应] ' }) + '\n');
        const result = {
          runId,
          status: 'SUCCEEDED',
          text: '[界面受控响应] 当前草稿已调用调试接口，实际模型与业务执行由后端另行验证。',
          files: [],
          conversationId: input.conversationId ?? randomUUID(),
          versionId: randomUUID(),
          draftRevision: workbench.revision,
        };
        res.write(
          JSON.stringify({ type: 'event', event: { ...event, sequence: 2, status: 'SUCCEEDED' } }) +
            '\n',
        );
        res.end(JSON.stringify({ type: 'result', result }) + '\n');
        return;
      }
      if (pathname.endsWith('/publish')) {
        workbench = {
          ...workbench,
          published: {
            publicationId: randomUUID(),
            revision: workbench.revision,
            mode: workbench.config.mode,
            publishedAt: timestamp(),
            workflowId: workbench.config.workflow?.workflowId ?? randomUUID(),
            versionId: randomUUID(),
          },
        };
        workbenches.set(currentAssistantId, workbench);
        const agent = agents.get(currentAssistantId);
        agent.workbench = {
          mode: workbench.config.mode,
          draftRevision: workbench.revision,
          publishedRevision: workbench.revision,
          status: 'PUBLISHED',
        };
        return json({ workbench });
      }
      workbench = {
        ...workbench,
        revision: workbench.revision + 1,
        config: input.config,
        updatedAt: timestamp(),
      };
      workbenches.set(currentAssistantId, workbench);
      const agent = agents.get(currentAssistantId);
      agent.name = workbench.config.name;
      agent.workbench = {
        mode: workbench.config.mode,
        draftRevision: workbench.revision,
        publishedRevision: workbench.published?.revision,
        status: 'DRAFT',
      };
      return json({ workbench });
    }
    if (pathname === '/api/workflows/tools')
      return json({
        tools: [
          {
            serverName: 'fixture-source',
            toolName: 'read_numbers',
            contractFingerprint: 'fixture-contract-v1',
            description: '返回受控数字列表，只读数据获取。',
            inputSchema: {
              type: 'object',
              properties: { limit: { type: 'integer' } },
              required: [],
            },
            outputSchema: {
              type: 'object',
              properties: { numbers: { type: 'array', items: { type: 'number' } } },
            },
          },
        ],
      });
    if (pathname === '/api/workflows/runs')
      return json({ runs: url.searchParams.get('workflowId') === draft.workflowId ? [run] : [] });
    if (pathname === '/api/workflows/runs/fixture-run') return json({ run });
    if (pathname === '/api/workflows/runs/fixture-run/events') {
      const after = Number(url.searchParams.get('after') ?? 0);
      const page = events.filter((event) => event.sequence > after).slice(0, 50);
      return json({
        events: page,
        nextCursor: page.at(-1)?.sequence < events.length ? page.at(-1)?.sequence : undefined,
      });
    }
    if (pathname === '/api/workflows/agents/fixture-assistant/binding') {
      if (req.method === 'GET') return json({ binding });
      if (input.expectedBindingVersion !== (binding?.bindingVersion ?? 0))
        return json({ error: 'WORKFLOW_BINDING_CONFLICT' }, 409);
      binding = {
        assistantId: 'fixture-assistant',
        mode: input.mode === 'legacy' ? 'legacy' : 'workflow',
        workflowId: input.mode === 'legacy' ? undefined : input.workflowId,
        versionId: input.mode === 'legacy' ? undefined : input.versionId,
        bindingVersion: (binding?.bindingVersion ?? 0) + 1,
      };
      return json({ binding });
    }
    if (pathname === '/api/workflows') {
      if (req.method === 'GET')
        return json({
          workflows: Array.from(drafts.values()).map(
            ({ definition: _definition, ...summary }) => summary,
          ),
        });
      const error = draftError(input.definition);
      if (error) return json({ error }, 400);
      const workflow = {
        workflowId: randomUUID(),
        name: input.name,
        revision: 1,
        definition: input.definition,
        createdAt: timestamp(),
        updatedAt: timestamp(),
      };
      drafts.set(workflow.workflowId, workflow);
      return json({ workflow }, 201);
    }
    const match = pathname.match(/^\/api\/workflows\/([^/]+)(?:\/(versions|validate|publish))?$/);
    const workflow = match && drafts.get(decodeURIComponent(match[1]));
    if (!workflow) return json({ error: 'WORKFLOW_NOT_FOUND' }, 404);
    if (match[2] === 'versions')
      return json({
        versions: versions.filter((version) => version.workflowId === workflow.workflowId),
      });
    if (match[2] === 'validate') return json(validateWorkflowDefinition(workflow.definition));
    if (match[2] === 'publish') {
      if (input.expectedRevision !== workflow.revision)
        return json({ error: 'WORKFLOW_CONFLICT_OR_NOT_FOUND' }, 409);
      const result = validateWorkflowDefinition(workflow.definition);
      if (!result.valid) return json({ error: result.issues[0].message }, 400);
      const version = {
        workflowId: workflow.workflowId,
        versionId: randomUUID(),
        version: versions.filter((entry) => entry.workflowId === workflow.workflowId).length + 1,
        name: workflow.name,
        definition: structuredClone(workflow.definition),
        digest: createHash('sha256').update(JSON.stringify(workflow.definition)).digest('hex'),
        publishedAt: timestamp(),
      };
      versions.unshift(version);
      workflow.publishedVersionId = version.versionId;
      return json({ version });
    }
    if (req.method === 'PATCH') {
      if (input.expectedRevision !== workflow.revision)
        return json({ error: 'WORKFLOW_CONFLICT_OR_NOT_FOUND' }, 409);
      const error = draftError(input.definition);
      if (error) return json({ error }, 400);
      workflow.name = input.name;
      workflow.definition = input.definition;
      workflow.revision++;
      workflow.updatedAt = timestamp();
    }
    return json({ workflow });
  }
  if (/^\/assets\/agent-presets\/(bot|analysis|document|knowledge)\.svg$/.test(pathname)) {
    res.setHeader('content-type', 'image/svg+xml');
    return res.end(fs.readFileSync(path.join(work, pathname.slice(1))));
  }
  if (
    pathname === '/fixture.js' ||
    pathname === '/fixture.css' ||
    /^\/(?:assets\/)?[a-zA-Z0-9_.-]+\.(?:js|mjs|bcmap|pfb|ttf|wasm)$/.test(pathname)
  ) {
    res.setHeader(
      'content-type',
      pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
    );
    return res.end(fs.readFileSync(path.join(work, pathname.slice(1))));
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    '<!doctype html><html lang="zh-Hans" class="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent Orchestration controlled UI fixture</title><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><script>window.__RATEWEAVE_FIXTURE__=' +
      JSON.stringify(fixtureIdentity).replaceAll('<', '\\u003c') +
      '</script><script type="module" src="/fixture.js"></script></html>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const metadata = {
  pid: process.pid,
  port,
  url: `http://127.0.0.1:${port}/${directoryMode ? 'skills' : 'assistants'}`,
  editorUrl: `http://127.0.0.1:${port}/assistants/${fixtureIdentity.assistantId}/edit`,
  canvasUrl: `http://127.0.0.1:${port}/business-skills?tab=workflows&workflowId=${fixtureIdentity.workflowId}&assistantId=${fixtureIdentity.assistantId}`,
  realApi: Boolean(apiBase),
};
fs.writeFileSync(path.join(work, 'runtime.json'), JSON.stringify(metadata, null, 2));
console.log('RATEWEAVE_UI_FIXTURE_READY ' + JSON.stringify(metadata));
async function cleanup() {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  await new Promise((resolve) => probe.close(resolve));
  console.log('RATEWEAVE_UI_FIXTURE_STOPPED_PORT_RELEASED ' + port);
  process.exit(0);
}
process.once('SIGTERM', cleanup);
process.once('SIGINT', cleanup);
