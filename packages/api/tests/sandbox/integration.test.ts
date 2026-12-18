jest.mock('@langchain/mistralai', () => ({}));
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Server, AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import JSZip from 'jszip';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage } from '@lorehelm/data-schemas';
import { Run, Providers, FakeChatModel } from '@librechat/agents';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import type { LCTool, ToolExecuteResult } from '@librechat/agents';
import type { Agent } from '@lorehelm/data-provider';
import { readExecutionTrace } from '@lorehelm/data-provider';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PersonalPluginService } from '../../src/plugins/service';
import { SkillHubMarket } from '../../src/plugins/market';
import { PluginStorage } from '../../src/plugins/storage';
import { injectPersonalPluginCatalog, handlePersonalPluginCall } from '../../src/plugins/runtime';
import { createToolExecuteHandlers } from '../../src/agents/handlers';
import { recordOrchestrationKnowledgeState } from '../../src/agents/orchestration';
import { startExecutionTrace, executionTrace, finishExecutionTrace } from '../../src/agents/audit';
import { invokeGuardedTool, TOOL_RESULT_POLICY } from '../../src/agents/results';
import { skillEvidence, linkSkillEvidence } from '../../src/sandbox/evidence';
import { SkillDockerDriver } from '../../src/sandbox/driver';
import { createSkillExecutorApp } from '../../src/sandbox/server';
import { SkillExecutorClient } from '../../src/sandbox/client';
import { loadSkillInputFiles } from '../../src/sandbox/inputs';
import { preserveContextOriginal } from '../../src/sandbox/original';
import { closeSkillExecutionScope } from '../../src/sandbox/execution';
import { saveWithSkillDelivery, registerSkillDelivery } from '../../src/sandbox/delivery';
import type { PrivateArtifactStorage, PrivateArtifactFile } from '../../src/artifacts/persist';
import { collectArtifactAttachments } from '../../src/artifacts/attachments';
import { ARTIFACT_MIMES } from '../../src/artifacts/formats';
import { fixturePackage } from '../plugins/fixture';
import { binding, file, docxFixture, xlsxFixture, health, rootlessDockerInfo } from './fixtures';

// Real HTTP + Mongo + SDK loop; Docker results are explicit contract fixtures.
// No external plugin code or model is executed by this suite.
let mongo: MongoMemoryServer;
let root: string;
let server: Server;
let driver: SkillDockerDriver;
let service: PersonalPluginService;
let methods: ReturnType<typeof createMethods>;
let storage: PrivateArtifactStorage;
let raw: Buffer;
let partialOutputs = false;
let executionCalls: Array<{ code: string; outputs: string[] }>;
const owner = {
  tenantId: 'execution-fixture-tenant',
  userId: String(new mongoose.Types.ObjectId()),
};
const scoped = <T>(fn: () => T) => tenantStorage.run({ ...owner, userId: owner.userId }, fn);
const scopes: object[] = [];
let client: SkillExecutorClient;
beforeAll(async () => {
  process.env.MEILI_HOST = '';
  process.env.MEILI_MASTER_KEY = '';
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  methods = createMethods(mongoose);
  root = await mkdtemp(path.join(os.tmpdir(), 'skill-runtime-contract-'));
  raw = await docxFixture();
  executionCalls = [];
  driver = new SkillDockerDriver(root, health.imageId!, async (args, stdin) => {
    if (args[0] === 'info') return JSON.stringify(rootlessDockerInfo);
    if (args[0] === 'image')
      return JSON.stringify({
        Id: health.imageId,
        Config: { Labels: { 'lorehelm.profile': 'python-doc-v1' } },
      });
    if (args[0] === 'run' && args.includes('/opt/lorehelm/probe.py'))
      return JSON.stringify({ ready: true, dependencies: health.dependencies });
    if (args[0] === 'run' && args.includes('--detach')) {
      const mount = args.find((v) => v.includes('target=/inputs'))!;
      const inputRoot = mount.split('source=')[1].split(',target=')[0];
      const manifest = JSON.parse(await readFile(path.join(inputRoot, 'manifest.json'), 'utf8'));
      if (manifest.files.length) {
        expect(await readFile(path.join(inputRoot, 'files/reference.docx'))).toEqual(raw);
        expect(manifest.files[0].filename).toBe('参考格式.docx');
      }
    }
    if (args[0] === 'exec') {
      const call = JSON.parse(stdin!);
      executionCalls.push(call);
      if (
        call.code === 'missing-formula-results-fixture' ||
        call.code === 'recalculated-formula-fixture'
      ) {
        const zip = await JSZip.loadAsync(await xlsxFixture());
        zip.file(
          'xl/worksheets/sheet1.xml',
          '<worksheet><sheetData><row><c r="A1"><f>SUM(B1:C1)</f><v>' +
            (call.code === 'recalculated-formula-fixture' ? '7' : '') +
            '</v></c></row></sheetData></worksheet>',
        );
        return JSON.stringify({
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          exitCode: 0,
          stdout: 'fixture only',
          stderr: '',
          truncated: false,
          files: [file('report.xlsx', await zip.generateAsync({ type: 'nodebuffer' }))],
          failures: [],
        });
      }
      if (call.code === 'controlled-response-loss-fixture')
        throw new Error('SANDBOX_EXECUTION_FAILED');
      if (call.code === 'controlled-timeout-fixture')
        return JSON.stringify({
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          exitCode: 124,
          stdout: '',
          stderr: 'EXECUTION_TIMEOUT',
          truncated: false,
          files: [file('timeout.docx', raw)],
          failures: [],
        });
      if (call.code === 'controlled-failed-export-fixture')
        return JSON.stringify({
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          exitCode: 1,
          stdout: '',
          stderr: 'AssertionError: fixture calculation check failed',
          truncated: false,
          files: [file('report.docx', raw)],
          failures: [],
        });
      if (!call.outputs.length)
        return JSON.stringify({
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          exitCode: 1,
          stdout: '',
          stderr: 'NameError: undefined_chart; api_key=hidden-secret; /host/private/file.py',
          truncated: false,
          files: [],
          failures: [],
        });
      return JSON.stringify({
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        exitCode: 0,
        stdout: 'Fixture document output',
        stderr: '',
        truncated: false,
        files: [
          file('report.docx', raw),
          ...(partialOutputs
            ? []
            : [file('report.pdf', Buffer.from('%PDF-1.4\nfixture\n%%EOF\n'))]),
        ],
        failures: partialOutputs ? ['report.pdf:OUTPUT_UNAVAILABLE'] : [],
      });
    }
    return '';
  });
  await driver.probe();
  const token = 'fixture-executor-' + randomBytes(24).toString('hex');
  server = createSkillExecutorApp(driver, token).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  client = new SkillExecutorClient(
    'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    token,
  );
  service = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('1.0.0', true)).transport),
    new PluginStorage(path.join(root, 'packages')),
  );
  storage = {
    find: async (id) =>
      (
        await scoped(() =>
          methods.getFilesForTenant(owner.tenantId, { file_id: id, user: owner.userId }),
        )
      )?.[0] as PrivateArtifactFile | undefined,
    save: async (bytes, name) => {
      const p = path.join(root, name);
      await writeFile(p, bytes);
      return p;
    },
    create: async (record) =>
      (await scoped(() =>
        methods.createTenantFile(record, true, { insertOnly: true }),
      )) as PrivateArtifactFile,
    removeStored: async (record) => {
      await rm(record.filepath, { force: true });
    },
    removeRecord: async (record) => {
      await scoped(() =>
        methods.deleteFileByFilter({
          tenantId: owner.tenantId,
          user: owner.userId,
          file_id: record.file_id,
        }),
      );
    },
  };
}, 30000);
afterAll(async () => {
  for (const scope of scopes) await closeSkillExecutionScope(scope);
  await driver?.close();
  const port = (server?.address() as AddressInfo)?.port;
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await mongoose.disconnect();
  const mongoPort = mongo?.instanceInfo?.port;
  await mongo?.stop();
  await rm(root, { recursive: true, force: true });
  for (const releasedPort of [port, mongoPort]) {
    if (!releasedPort) continue;
    const probe = net.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(releasedPort, '127.0.0.1', resolve);
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  }
});
async function setup(
  options: {
    plugins?: PersonalPluginService;
    executor?: SkillExecutorClient;
    externalId?: string;
    version?: string;
    contextWindowTokens?: number;
  } = {},
) {
  const plugins = options.plugins ?? service;
  const draft = await plugins.install(
    owner,
    options.externalId ?? 'fixture-plugin',
    options.version ?? '1.0.0',
  );
  const installed = await plugins.enable(owner, draft.id, draft.revision, true);
  const req = {
    tenantId: owner.tenantId,
    user: { tenantId: owner.tenantId, id: owner.userId },
    body: { files: [{ file_id: 'reference' }] },
  };
  const conversationId = randomUUID(),
    messageId = randomUUID();
  scopes.push(req.body);
  startExecutionTrace(req.body, { conversationId, messageId, parentMessageId: randomUUID() });
  const inputPath = path.join(root, 'reference-' + randomUUID());
  await writeFile(inputPath, raw);
  const original = await preserveContextOriginal({
    file: { path: inputPath, originalname: '参考格式.docx', mimetype: ARTIFACT_MIMES.docx },
    save: storage.save,
    remove: async () => {},
    process: async (original) => original!,
  });
  await scoped(() =>
    methods.createTenantFile(
      {
        file_id: 'reference',
        user: owner.userId,
        tenantId: owner.tenantId,
        filename: '参考格式.docx',
        source: 'text',
        filepath: 'text',
        type: ARTIFACT_MIMES.docx,
        bytes: 12,
        text: 'parsed fixture text',
        metadata: { original },
      },
      true,
    ),
  );
  plugins.executionDependencies = () => ({
    client: options.executor ?? client,
    attachmentScope: req,
    allowed: async () => true,
    storage,
    inputs: () =>
      loadSkillInputFiles({
        owner,
        fileIds: req.body.files.map((f) => f.file_id),
        find: async (ids) =>
          (await scoped(() =>
            methods.getFilesForTenant(owner.tenantId, {
              file_id: { $in: ids },
              user: owner.userId,
            }),
          ))!,
        read: async (row) => Readable.from(await readFile(row.filepath)),
      }),
  });
  const registry = new Map<string, LCTool>();
  const agent = { id: 'fixture-main', author: 'foreign-author' } as Agent;
  const definitions = await injectPersonalPluginCatalog({
    service: plugins,
    req,
    scope: req.body,
    agent,
    toolDefinitions: [],
    toolRegistry: registry,
    contextWindowTokens: options.contextWindowTokens ?? 32000,
  });
  return { req, installed, registry, definitions, agent, conversationId, messageId };
}

const liveTest = process.env.LOREHELM_SANDBOX_LIVE === '1' ? test : test.skip;
liveTest(
  'live licensed market package + SDK controlled model + real MCP transport + gVisor + private durable attachments',
  async () => {
    const realClient = new SkillExecutorClient();
    const backend = await realClient.health();
    expect(backend).toMatchObject({ ready: true, isolation: 'gvisor', boundary: 'userns-remap' });
    const plugins = new PersonalPluginService(
      mongoose,
      new SkillHubMarket(),
      new PluginStorage(path.join(root, 'market-packages')),
    );
    const state = await setup({
      plugins,
      executor: realClient,
      externalId: 'word-studio',
      version: '1.0.3',
      contextWindowTokens: 256000,
    });
    const { req, installed, registry, definitions, agent, conversationId, messageId } = state;
    expect(installed.requirements.license).toBe('MIT-0');
    expect(installed.runtimeStatus).toBe('EXECUTION_READY');
    expect(installed.digest).toBe(
      'f049e5f4832c32b7edb310f77dca87f59c338769d991adf25d965e34b65b3c3d',
    );
    const server = new McpServer({ name: 'controlled-document-uat-fixture', version: '1' });
    const mcp = new Client({ name: 'controlled-document-uat-fixture', version: '1' });
    let queries = 0;
    server.registerTool('document_data', { inputSchema: {} }, async () => {
      queries++;
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              code: 200,
              data: [
                { object: '文档验收测试城市', time: '2026-10-17 09:00', value: 42, unit: 'µg/m³' },
                { object: '文档验收测试城市', time: '2026-10-17 10:00', value: 36, unit: 'µg/m³' },
              ],
            }),
          },
        ],
      };
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await mcp.connect(b);
    try {
      const business = new DynamicStructuredTool({
        name: 'controlled_mcp_document_data',
        description: 'Controlled UAT fixture over a real MCP SDK transport. Not business data.',
        schema: z.object({}),
        func: async () =>
          JSON.stringify(
            await invokeGuardedTool({
              scope: req.body,
              key: 'document_data',
              source: 'controlled-document-uat-fixture',
              toolCallId: 'live-data',
              args: {},
              invoke: () => mcp.callTool({ name: 'document_data', arguments: {} }),
            }),
          ),
      });
      definitions.push({
        name: business.name,
        description: business.description,
        parameters: { type: 'object', properties: {} },
      });
      const run = await Run.create({
        runId: 'live-sandbox-controlled-model',
        graphConfig: {
          type: 'standard',
          agents: [
            {
              agentId: agent.id,
              provider: Providers.OPENAI,
              toolDefinitions: definitions,
              toolRegistry: registry,
              instructions:
                'Controlled UAT. Data and model decisions are fixtures; the package and execution backend are real.',
              additional_instructions: agent.additional_instructions,
              clientOptions: { model: 'fixture' },
            },
          ],
        },
        customHandlers: createToolExecuteHandlers({
          personalPlugins: plugins,
          personalPluginScope: req.body,
          loadTools: async (names) => ({
            loadedTools: names.includes(business.name) ? [business] : [],
            configurable: { req, requestBody: req.body },
          }),
        }),
        returnContent: true,
        skipCleanup: true,
      });
      const code = `import json, hashlib, subprocess
from pathlib import Path
from docx import Document
from docx.shared import Inches, Pt
from docx.oxml.ns import qn
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
assert 'Word Studio' in Path('/skill/SKILL.md').read_text()
assert Path('/skill/references/formatting-standards.md').is_file()
reference = Path('/inputs/files/reference.docx')
assert hashlib.sha256(reference.read_bytes()).hexdigest() == '${createHash('sha256').update(raw).digest('hex')}'
envelope = json.loads(next(Path('/inputs/data').glob('*.json')).read_text())
assert envelope['upstreamCoverage'] == 'UNVERIFIED' and envelope['completeness'] == 'NOT_VERIFIED'
payload = json.loads(envelope['result']['content'][0]['text'])
rows = json.loads(payload['evidence'])['data']
assert [row['value'] for row in rows] == [42, 36]
doc = Document(reference)
style = doc.styles['Normal']; style.font.name = 'Noto Sans CJK JP'; style.font.size = Pt(11)
style.element.rPr.rFonts.set(qn('w:eastAsia'), 'Noto Sans CJK JP')
title = doc.add_paragraph('受控 MCP 数据文档验收'); title.runs[0].bold = True; title.runs[0].font.size = Pt(18)
doc.add_paragraph('测试数据与模型决策为受控 fixture；文档 Skill、MCP 传输及 gVisor 执行环境均为真实组件。')
doc.add_paragraph(f"数据源完整性尚未核验，仅依据本次实际取得的 {len(rows)} 条记录形成验收样例。")
table = doc.add_table(rows=1, cols=4)
for cell, text in zip(table.rows[0].cells, ['对象', '时间', '数值', '单位']): cell.text = text
for row in rows:
    for cell, value in zip(table.add_row().cells, [row['object'], row['time'], row['value'], row['unit']]): cell.text = str(value)
plt.rcParams['font.family'] = 'Noto Sans CJK JP'
plt.figure(figsize=(6, 2.8)); plt.bar([r['time'][-5:] for r in rows], [r['value'] for r in rows], color='#33a58e'); plt.ylabel(rows[0]['unit']); plt.title('本次 MCP 测试数据'); plt.tight_layout(); plt.savefig('/workspace/chart.png'); plt.close()
doc.add_picture('/workspace/chart.png', width=Inches(5.5))
doc.save('/workspace/output/uat-report.docx')
subprocess.run(['libreoffice', '-env:UserInstallation=file:///tmp/uat-lo', '--headless', '--convert-to', 'pdf', '--outdir', '/workspace/output', '/workspace/output/uat-report.docx'], check=True, timeout=45)
text = subprocess.check_output(['pdftotext', '/workspace/output/uat-report.pdf', '-'], text=True)
assert '文档验收测试城市' in text and '42' in text and '36' in text
print('Preserved raw reference, admitted MCP fixture data, Chinese text, table, chart, DOCX and PDF verified')`;
      const calls = [
        { id: 'live-data', name: business.name, args: {} },
        { id: 'live-load', name: 'skill', args: { skillName: 'plugin:' + installed.id } },
        {
          id: 'live-reference',
          name: 'read_file',
          args: { path: 'plugin:' + installed.id + '/references/formatting-standards.md' },
        },
        {
          id: 'live-execute',
          name: 'execute_skill',
          args: {
            skillName: 'plugin:' + installed.id,
            code,
            output_files: ['uat-report.docx', 'uat-report.pdf'],
          },
        },
      ];
      const model = new FakeChatModel({
        responses: ['data', 'load', 'reference', 'execute', 'controlled UAT complete'],
      });
      const original = model._streamResponseChunks.bind(model);
      let round = 0;
      const requests = jest
        .spyOn(model, '_streamResponseChunks')
        .mockImplementation(async function* (messages, options, ...rest) {
          const call = calls[round++];
          if (call?.id === 'live-execute' && process.env.SKILL_UAT_OUTPUT_DIR) {
            await mkdir(process.env.SKILL_UAT_OUTPUT_DIR, { recursive: true, mode: 0o700 });
            await writeFile(
              path.join(process.env.SKILL_UAT_OUTPUT_DIR, 'guard-input.json'),
              Buffer.from(skillEvidence(req.body)[0].bytes, 'base64'),
              { mode: 0o600 },
            );
          }
          Object.assign(model, { toolCalls: call ? [call] : [], addedToolCalls: false });
          yield* original(messages, options, ...rest);
        });
      run.Graph!.overrideModel = model;
      await scoped(() =>
        run.processStream(
          {
            messages: [
              new HumanMessage(
                'Controlled fixture UAT: use the uploaded reference and the admitted MCP fixture data to deliver DOCX/PDF.',
              ),
            ],
          },
          {
            configurable: { thread_id: conversationId, req, requestBody: req.body },
            version: 'v2',
            recursionLimit: 12,
          },
        ),
      );
      expect(queries).toBe(1);
      expect(requests).toHaveBeenCalledTimes(5);
      const trace = executionTrace(req.body)!;
      const failure = trace.events.find(
        (event) => event.plugin?.stage === 'EXECUTION' && event.status === 'FAILED',
      );
      if (failure)
        throw new Error('Live Sandbox execution failed: ' + failure.plugin?.errorSummary);
      expect(trace.events).toContainEqual(
        expect.objectContaining({
          plugin: expect.objectContaining({ stage: 'ACTIVATION' }),
          status: 'SUCCESS_WITH_DATA',
        }),
      );
      expect(trace.events).toContainEqual(
        expect.objectContaining({
          plugin: expect.objectContaining({ stage: 'EXECUTION', executionPhase: 'FINISHED' }),
          status: 'SUCCESS_WITH_DATA',
        }),
      );
      const artifacts: Promise<unknown>[] = [];
      await collectArtifactAttachments(
        req,
        'live-execute',
        { thread_id: conversationId, run_id: messageId },
        artifacts,
        jest.fn(),
      );
      const attachments = (await Promise.all(artifacts)) as PrivateArtifactFile[];
      expect(attachments).toHaveLength(2);
      const message = {
        messageId,
        conversationId,
        user: owner.userId,
        tenantId: owner.tenantId,
        isCreatedByUser: false,
        parentMessageId: trace.parentMessageId,
        attachments,
        metadata: { executionTrace: finishExecutionTrace(req.body, 'COMPLETED')! },
      };
      await scoped(() =>
        saveWithSkillDelivery({
          ...owner,
          message,
          save: (value) => methods.saveMessage({ ...owner }, { ...value } as never),
        }),
      );
      const saved = await scoped(() => methods.getMessage({ user: owner.userId, messageId }));
      expect(readExecutionTrace(saved!.metadata!.executionTrace)!.events).toContainEqual(
        expect.objectContaining({
          plugin: expect.objectContaining({ stage: 'DELIVERY' }),
          status: 'SUCCESS_WITH_DATA',
        }),
      );
      await closeSkillExecutionScope(req.body);
      const destination = process.env.SKILL_UAT_OUTPUT_DIR;
      if (destination) {
        if (!path.isAbsolute(destination))
          throw new Error('Live output directory must be absolute');
        await mkdir(destination, { recursive: true, mode: 0o700 });
        for (const attachment of attachments)
          await writeFile(
            path.join(destination, attachment.filename),
            await readFile(attachment.filepath),
            { mode: 0o600 },
          );
        await writeFile(
          path.join(destination, 'validation.json'),
          JSON.stringify(
            {
              fixtureData: true,
              fakeModel: true,
              marketPackage: 'word-studio',
              version: '1.0.3',
              digest: installed.digest,
              backend,
              trace: saved!.metadata!.executionTrace,
            },
            null,
            2,
          ),
        );
      }
      for (const other of [
        { ...owner, userId: String(new mongoose.Types.ObjectId()) },
        { ...owner, tenantId: 'foreign-live-tenant' },
      ])
        await expect(plugins.installation(other, installed.id)).rejects.toMatchObject({
          code: 'PLUGIN_NOT_FOUND',
        });
    } finally {
      await closeSkillExecutionScope(req.body);
      await mcp.close();
      await server.close();
    }
  },
  180000,
);
test('RAG failure -> SDK loop -> Guard evidence -> activation -> executor HTTP -> repair -> private File -> collector -> durable trace', async () => {
  const { req, installed, registry, definitions, agent, conversationId, messageId } = await setup();
  recordOrchestrationKnowledgeState({
    scope: req.body,
    knowledgePlan: { mode: 'RETRIEVE', query: 'Fixture documentary evidence' },
    knowledge: { reasonCode: 'RETRIEVAL_FAILED', performed: true, latencyMs: 15 },
    admittedSourceCount: 0,
  });
  const evidenceScope = {};
  linkSkillEvidence(req.body, evidenceScope);
  const business = new DynamicStructuredTool({
    name: 'authorized_fixture_data',
    description: 'Authorized test data',
    schema: z.object({}),
    func: async () =>
      JSON.stringify(
        await invokeGuardedTool({
          scope: evidenceScope,
          key: 'query',
          source: 'fixture-mcp',
          toolCallId: 'data-call',
          args: { startTime: '2026-10-16', endTime: '2026-10-16', unit: 'µg/m³' },
          invoke: async () => ({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  code: 200,
                  data: [{ object: '武汉', time: '2026-10-16', value: 42, unit: 'µg/m³' }],
                }),
              },
            ],
          }),
        }),
      ),
  });
  definitions.push({
    name: business.name,
    description: business.description,
    parameters: { type: 'object', properties: {} },
  });
  const run = await Run.create({
    runId: 'fixture-execution-loop',
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'fixture-main',
          provider: Providers.OPENAI,
          toolDefinitions: definitions,
          toolRegistry: registry,
          instructions: 'Contract fixture.',
          additional_instructions: agent.additional_instructions,
          clientOptions: { model: 'fixture' },
        },
      ],
    },
    customHandlers: createToolExecuteHandlers({
      personalPlugins: service,
      personalPluginScope: req.body,
      loadTools: async (names) => ({
        loadedTools: names.includes(business.name) ? [business] : [],
        configurable: { req, requestBody: req.body },
      }),
    }),
    returnContent: true,
    skipCleanup: true,
  });
  const model = new FakeChatModel({
    responses: ['data', 'activate', 'resource', 'execute', 'repair', 'done'],
  });
  const original = model._streamResponseChunks.bind(model);
  let round = 0;
  const calls = [
    { id: 'data-call', name: business.name, args: {} },
    { id: 'activate', name: 'skill', args: { skillName: 'plugin:' + installed.id } },
    {
      id: 'resource',
      name: 'read_file',
      args: { path: 'plugin:' + installed.id + '/references/method.md' },
    },
    {
      id: 'attempt-1',
      name: 'execute_skill',
      args: { skillName: 'plugin:' + installed.id, code: 'undefined_chart', output_files: [] },
    },
    {
      id: 'attempt-2',
      name: 'execute_skill',
      args: {
        skillName: 'plugin:' + installed.id,
        code: 'print("contract fixture; not real script execution")',
        output_files: ['report.docx', 'report.pdf'],
      },
    },
  ];
  const requests = jest.spyOn(model, '_streamResponseChunks').mockImplementation(async function* (
    messages,
    options,
    ...rest
  ) {
    const call = calls[round++];
    Object.assign(model, { toolCalls: call ? [call] : [], addedToolCalls: false });
    yield* original(messages, options, ...rest);
  });
  run.Graph!.overrideModel = model;
  await scoped(() =>
    run.processStream(
      { messages: [new HumanMessage('Use the reference and authorized fixture data.')] },
      {
        configurable: { thread_id: conversationId, req, requestBody: req.body },
        version: 'v2',
        recursionLimit: 15,
      },
    ),
  );
  expect(requests).toHaveBeenCalledTimes(6);
  expect(executionCalls).toHaveLength(2);
  const context = JSON.stringify(requests.mock.calls.at(-1)![0]);
  expect(context).toContain('Fixture domain instructions');
  expect(context).toContain('NameError');
  expect(context).toContain('PRIVATE_FILES_SAVED_ATTACHMENT_PENDING');
  const evidence = skillEvidence(req.body);
  expect(evidence).toHaveLength(1);
  expect(Buffer.from(evidence[0].bytes, 'base64').toString()).toContain('µg/m³');
  const trace = executionTrace(req.body)!;
  const executions = trace.events.filter(
    (e) => e.plugin?.stage === 'EXECUTION' && e.plugin.executionPhase === 'FINISHED',
  );
  expect(executions.map((e) => e.status)).toEqual(['FAILED', 'SUCCESS_WITH_DATA']);
  expect(executions[0].plugin!.errorSummary).toContain('NameError');
  expect(JSON.stringify(trace)).not.toMatch(/hidden-secret|\/host\/private/);
  expect(trace.events.some((e) => e.plugin?.stage === 'DELIVERY')).toBe(false);
  const artifacts: Promise<unknown>[] = [];
  const emit = jest.fn();
  await collectArtifactAttachments(
    req,
    'attempt-2',
    { thread_id: 'other-chat', run_id: messageId },
    artifacts,
    emit,
  );
  expect(artifacts).toHaveLength(0);
  await collectArtifactAttachments(
    req,
    'attempt-2',
    { thread_id: conversationId, run_id: messageId },
    artifacts,
    emit,
  );
  await collectArtifactAttachments(
    req,
    'attempt-2',
    { thread_id: conversationId, run_id: messageId },
    artifacts,
    emit,
  );
  const attachments = (await Promise.all(artifacts)) as PrivateArtifactFile[];
  expect(attachments).toHaveLength(2);
  expect(emit).toHaveBeenCalledTimes(2);
  for (const saved of attachments) {
    expect(saved.user.toString()).toBe(owner.userId);
    expect(saved.metadata?.sandbox?.version).toBe('1.0.0');
    expect(await readFile(saved.filepath)).toBeInstanceOf(Buffer);
  }
  const message = {
    messageId,
    conversationId,
    user: owner.userId,
    tenantId: owner.tenantId,
    isCreatedByUser: false,
    parentMessageId: executionTrace(req.body)?.parentMessageId,
    attachments,
    metadata: { executionTrace: finishExecutionTrace(req.body, 'COMPLETED')! },
  };
  await scoped(() =>
    saveWithSkillDelivery({
      ...owner,
      message,
      save: (value) => methods.saveMessage({ ...owner }, { ...value } as never),
    }),
  );
  const saved = await scoped(() => methods.getMessage({ user: owner.userId, messageId }));
  const restored = readExecutionTrace(saved!.metadata!.executionTrace)!;
  expect(restored.status).toBe('COMPLETED');
  expect(restored.events.find((event) => event.id === 'orchestration:knowledge')).toMatchObject({
    status: 'FAILED',
    facts: expect.arrayContaining([{ key: 'reason', value: 'RETRIEVAL_FAILED' }]),
  });
  expect(restored.events.filter((e) => e.plugin?.stage === 'DELIVERY')).toEqual([
    expect.objectContaining({
      status: 'SUCCESS_WITH_DATA',
      toolCallId: 'attempt-2',
      plugin: expect.objectContaining({ version: '1.0.0' }),
    }),
  ]);
  expect(saved!.attachments).toHaveLength(2);
  // Files are already private storage, independent of the (closed) task.
  await driver.close();
  for (const attachment of attachments)
    expect((await readFile(attachment.filepath)).length).toBeGreaterThan(0);
  await expect(
    service.installation({ ...owner, userId: String(new mongoose.Types.ObjectId()) }, installed.id),
  ).rejects.toMatchObject({ code: 'PLUGIN_NOT_FOUND' });
}, 30000);
test('an unactivated execution gives an actionable loader instruction without running code or granting access', async () => {
  const { req, installed } = await setup();
  const target = 'plugin:' + installed.id;
  const before = executionCalls.length;
  const invoke = (id: string, name: string, args: object) =>
    handlePersonalPluginCall({ service, req, scope: req.body, tc: { id, name, args } });
  const denied = await invoke('not-loaded', 'execute_skill', {
    skillName: target,
    code: 'contract fixture',
    output_files: ['report.pdf'],
  });
  expect(denied.status).toBe('error');
  expect(denied.errorMessage).toContain('PLUGIN_NOT_ACTIVATED');
  expect(denied.errorMessage).toContain('First call skill');
  expect(denied.errorMessage).toContain(target);
  expect(executionCalls).toHaveLength(before);
  await invoke('load-after-hint', 'skill', { skillName: target });
  const result = await invoke('run-after-loading', 'execute_skill', {
    skillName: target,
    code: 'contract fixture',
    output_files: ['report.pdf'],
  });
  expect(result.status).toBe('success');
  expect(JSON.parse(result.content!).files).toHaveLength(1);
});

test('missing XLSX results prevent delivery, expose a repair reason and retain the same bounded task', async () => {
  const { req, installed } = await setup();
  const target = 'plugin:' + installed.id;
  const invoke = (id: string, name: string, args: object) =>
    handlePersonalPluginCall({ service, req, scope: req.body, tc: { id, name, args } });
  await invoke('xlsx-load', 'skill', { skillName: target });
  const failed = await invoke('xlsx-missing-cache', 'execute_skill', {
    skillName: target,
    code: 'missing-formula-results-fixture',
    output_files: ['report.xlsx'],
  });
  const rejected = JSON.parse(String(failed.content));
  expect(rejected).toMatchObject({
    files: [],
    taskState: 'OPEN_FOR_REPAIR',
    delivery: 'NO_FILES_DELIVERED',
    failures: ['report.xlsx:XLSX_FORMULA_RESULTS_MISSING'],
  });
  expect(
    executionTrace(req.body)!.events.find((e) => e.id === 'plugin:xlsx-missing-cache:ARTIFACT')
      ?.status,
  ).toBe('FAILED');
  expect(
    await scoped(() =>
      methods.getFilesForTenant(owner.tenantId, { user: owner.userId, filename: 'report.xlsx' }),
    ),
  ).toHaveLength(0);
  const repaired = await invoke('xlsx-corrected', 'execute_skill', {
    skillName: target,
    code: 'recalculated-formula-fixture',
    output_files: ['report.xlsx'],
  });
  const result = JSON.parse(String(repaired.content));
  expect(result.jobId).toBe(rejected.jobId);
  expect(result).toMatchObject({ taskState: 'CLOSED', failures: [] });
  expect(result.files).toHaveLength(1);
});

test('a model cannot publish a redrawn chat report through code; it can inspect then use the native report path', async () => {
  const { req, installed } = await setup();
  req.body.files = [];
  const saved = service.executionDependencies!;
  service.executionDependencies = (request, scope) => {
    const dependencies = saved(request, scope);
    return {
      ...dependencies,
      inputs: async () => [
        ...(await dependencies.inputs()),
        file(
          'presentation.json',
          Buffer.from(
            JSON.stringify({
              schema: 'LOREHELM_PRESENTATION_V1',
              markdown: '## Owned report\n\n| Metric | Value |\n|---|---|\n| Example | 42 |',
            }),
          ),
        ),
      ],
    };
  };
  const readiness = jest.spyOn(service, 'backendHealth').mockResolvedValue({
    ...health,
    dependencies: { ...health.dependencies, 'lorehelm-report': '3' },
  });
  const create = jest.spyOn(client, 'create');
  const calls = jest.spyOn(client, 'execute');
  const skillName = 'plugin:' + installed.id;
  const invoke = (id: string, args: object) =>
    handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: { id, name: 'execute_skill', args: { skillName, ...args } },
    });
  try {
    await handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: { id: 'native-policy-load', name: 'skill', args: { skillName } },
    });
    const blocked = await invoke('native-policy-bypass', {
      code: 'controlled-redraw-fixture',
      output_files: ['redrawn.pdf'],
    });
    expect(blocked.status).toBe('error');
    expect(blocked.errorMessage).toContain('REPORT_MODE_REQUIRED');
    expect(create).not.toHaveBeenCalled();
    expect(calls).not.toHaveBeenCalled();
    const inspected = await invoke('native-policy-inspect', {
      code: 'controlled-inspection-fixture',
    });
    expect(inspected.errorMessage).toContain('NameError: undefined_chart');
    expect(calls).toHaveBeenCalledTimes(1);
    const rendered = await invoke('native-policy-render', {
      report: { title: 'Owned report' },
      output_files: ['report.docx', 'report.pdf'],
    });
    expect(rendered.status).toBe('success');
    expect(JSON.parse(rendered.content!).files).toHaveLength(2);
    expect(calls.mock.calls.at(-1)![1].code).toContain('render_request');
    expect(create).toHaveBeenCalledTimes(1);
    expect(executionTrace(req.body)!.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          plugin: expect.objectContaining({ reason: 'REPORT_MODE_REQUIRED' }),
          status: 'BLOCKED',
          executed: false,
        }),
        expect.objectContaining({
          plugin: expect.objectContaining({
            stage: 'ARTIFACT',
            reason: 'SKILL_ARTIFACT_PERSISTED',
          }),
        }),
      ]),
    );
  } finally {
    service.executionDependencies = saved;
    readiness.mockRestore();
    create.mockRestore();
    calls.mockRestore();
  }
});

test('structured reports use the same authorized executor and private attachment collector with immutable request inputs', async () => {
  const { req, installed, conversationId, messageId } = await setup();
  const probe = jest.spyOn(service, 'backendHealth').mockResolvedValue({
    ...health,
    dependencies: { ...health.dependencies, 'lorehelm-report': '3' },
  });
  const calls = jest.spyOn(client, 'execute');
  try {
    const skillName = 'plugin:' + installed.id;
    await handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: { id: 'report-load', name: 'skill', args: { skillName } },
    });
    const result = await handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: {
        id: 'report-render',
        name: 'execute_skill',
        args: {
          skillName,
          report: { title: 'Fixture report', markdown: 'Controlled fixture' },
          output_files: ['report.docx', 'report.pdf'],
        },
      },
    });
    expect(result.status).toBe('success');
    expect(JSON.parse(result.content!).files).toHaveLength(2);
    const sent = calls.mock.calls[0][1];
    expect(sent.binding.userId).toBe(owner.userId);
    expect(sent.code).toContain('render_request');
    expect(sent.code).not.toContain('Controlled fixture');
    const plan = sent.inputs.find((input) => /^report-[a-f0-9]{32}\.json$/.test(input.path));
    expect(plan).toBeDefined();
    expect(JSON.parse(Buffer.from(plan!.bytes, 'base64').toString()).markdown).toBe(
      'Controlled fixture',
    );
    const pending: Promise<unknown>[] = [];
    const emitted: PrivateArtifactFile[] = [];
    await collectArtifactAttachments(
      req,
      'report-render',
      { thread_id: conversationId, run_id: messageId },
      pending,
      (file) => {
        emitted.push(file);
      },
    );
    expect(emitted).toHaveLength(2);
    expect(await Promise.all(pending)).toHaveLength(2);
  } finally {
    probe.mockRestore();
    calls.mockRestore();
  }
});

test('report rendering cannot read private inputs or export charts before execution permission passes', async () => {
  const { req, installed } = await setup();
  const probe = jest.spyOn(service, 'backendHealth').mockResolvedValue({
    ...health,
    dependencies: { ...health.dependencies, 'lorehelm-report': '3' },
  });
  const original = service.executionDependencies!;
  const dependencies = original(req, req.body);
  const inputs = jest.spyOn(dependencies, 'inputs');
  dependencies.allowed = async () => false;
  service.executionDependencies = () => dependencies;
  try {
    const skillName = 'plugin:' + installed.id;
    await handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: { id: 'denied-report-load', name: 'skill', args: { skillName } },
    });
    const result = await handlePersonalPluginCall({
      service,
      req,
      scope: req.body,
      tc: {
        id: 'denied-report-render',
        name: 'execute_skill',
        args: {
          skillName,
          report: { title: 'Fixture report' },
          output_files: ['report.pdf'],
        },
      },
    });
    expect(result.status).toBe('error');
    expect(result.errorMessage).toContain('SKILL_EXECUTION_DENIED');
    expect(inputs).not.toHaveBeenCalled();
  } finally {
    probe.mockRestore();
    service.executionDependencies = original;
  }
});

test('timed-out execution never imports even a valid late output and closes its task', async () => {
  const { req, installed } = await setup();
  const activate = await handlePersonalPluginCall({
    service,
    req,
    scope: req.body,
    tc: { id: 'timeout-load', name: 'skill', args: { skillName: 'plugin:' + installed.id } },
  });
  expect(activate?.status).toBe('success');
  const result = await handlePersonalPluginCall({
    service,
    req,
    scope: req.body,
    tc: {
      id: 'timeout-call',
      name: 'execute_skill',
      args: {
        skillName: 'plugin:' + installed.id,
        code: 'controlled-timeout-fixture',
        output_files: ['timeout.docx'],
      },
    },
  });
  expect(result?.status).toBe('error');
  expect(JSON.parse(result!.content as string)).toMatchObject({
    exitCode: 124,
    taskState: 'CLOSED',
    files: [],
    delivery: 'NO_FILES_DELIVERED',
  });
  const saved = await scoped(() =>
    methods.getFilesForTenant(owner.tenantId, { user: owner.userId, filename: 'timeout.docx' }),
  );
  expect(saved).toHaveLength(0);
  expect(
    executionTrace(req.body)!.events.find((event) => event.id === 'plugin:timeout-call:EXECUTION'),
  ).toMatchObject({
    status: 'FAILED',
    plugin: expect.objectContaining({ reason: 'SKILL_EXECUTION_TIMEOUT' }),
  });
  expect(executionTrace(req.body)!.events.some((event) => event.plugin?.stage === 'DELIVERY')).toBe(
    false,
  );
});
test('failed execution does not publish leftover files; correction reuses the same task', async () => {
  const { req, installed } = await setup();
  const target = 'plugin:' + installed.id;
  const invoke = (id: string, name: string, args: object) =>
    handlePersonalPluginCall({ service, req, scope: req.body, tc: { id, name, args } });
  await invoke('failed-export-load', 'skill', { skillName: target });
  const failed = await invoke('failed-export', 'execute_skill', {
    skillName: target,
    code: 'controlled-failed-export-fixture',
    output_files: ['report.docx'],
  });
  const result = JSON.parse(String(failed.content));
  expect(result).toMatchObject({
    exitCode: 1,
    files: [],
    taskState: 'OPEN_FOR_REPAIR',
    delivery: 'NO_FILES_DELIVERED',
  });
  expect(result.failures).toContain('EXECUTION_FAILED');
  expect(
    executionTrace(req.body)!.events.find((e) => e.id === 'plugin:failed-export:ARTIFACT')?.status,
  ).toBe('FAILED');
  expect(executionTrace(req.body)!.events.some((e) => e.plugin?.stage === 'DELIVERY')).toBe(false);
  expect(
    await scoped(() =>
      methods.getFilesForTenant(owner.tenantId, {
        user: owner.userId,
        filename: 'report.docx',
        messageId: executionTrace(req.body)!.messageId,
      }),
    ),
  ).toHaveLength(0);
  const repaired = await invoke('repaired-export', 'execute_skill', {
    skillName: target,
    code: 'contract fixture',
    output_files: ['report.docx', 'report.pdf'],
  });
  const fixed = JSON.parse(String(repaired.content));
  expect(fixed.jobId).toBe(result.jobId);
  expect(fixed.files).toHaveLength(2);
  expect(fixed.taskState).toBe('CLOSED');
  const sealed = await invoke('after-seal', 'execute_skill', {
    skillName: target,
    code: 'contract fixture',
    output_files: [],
  });
  expect(sealed.status).toBe('error');
  expect(String(sealed.errorMessage ?? sealed.content)).toContain('SANDBOX_TASK_CLOSED');
});
test('six inspection/correction calls exhaust the installation for this request without launching a replacement job', async () => {
  const { req, installed } = await setup();
  const target = 'plugin:' + installed.id;
  const invoke = (id: string, name: string, args: object) =>
    handlePersonalPluginCall({ service, req, scope: req.body, tc: { id, name, args } });
  await invoke('limit-load', 'skill', { skillName: target });
  const before = executionCalls.length;
  const jobs = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const call = await invoke('limit-' + i, 'execute_skill', {
      skillName: target,
      code: 'controlled-inspection-fixture',
      output_files: [],
    });
    const payload = JSON.parse(String(call.content));
    jobs.add(payload.jobId);
    expect(payload.callsRemaining).toBe(5 - i);
  }
  expect(jobs.size).toBe(1);
  for (const id of ['seventh', 'eighth']) {
    const denied = await invoke(id, 'execute_skill', {
      skillName: target,
      code: 'controlled-inspection-fixture',
      output_files: [],
    });
    expect(denied.status).toBe('error');
    expect(String(denied.errorMessage ?? denied.content)).toContain('SANDBOX_JOB_LIMIT');
  }
  expect(executionCalls.length - before).toBe(6);
});
test('lost execution receipt records unknown progress without fabricating start or delivery', async () => {
  const { req, installed } = await setup();
  await handlePersonalPluginCall({
    service,
    req,
    scope: req.body,
    tc: { id: 'lost-load', name: 'skill', args: { skillName: 'plugin:' + installed.id } },
  });
  const result = await handlePersonalPluginCall({
    service,
    req,
    scope: req.body,
    tc: {
      id: 'lost-call',
      name: 'execute_skill',
      args: {
        skillName: 'plugin:' + installed.id,
        code: 'controlled-response-loss-fixture',
        output_files: [],
      },
    },
  });
  expect(result?.status).toBe('error');
  expect(executionCalls.some((call) => call.code === 'controlled-response-loss-fixture')).toBe(
    true,
  );
  const events = executionTrace(req.body)!.events.filter(
    (event) => event.toolCallId === 'lost-call',
  );
  expect(events.find((event) => event.id === 'plugin:lost-call:EXECUTION')).toMatchObject({
    status: 'FAILED',
    facts: expect.arrayContaining([{ key: 'executionState', value: 'UNKNOWN' }]),
  });
  expect(
    events.find((event) => event.id === 'plugin:lost-call:EXECUTION')?.executed,
  ).toBeUndefined();
  expect(events.some((event) => event.plugin?.executionPhase === 'STARTED')).toBe(false);
  expect(events.some((event) => event.plugin?.stage === 'DELIVERY')).toBe(false);
});
test('failed/unknown/Guard-rejected results never become sandbox evidence; accepted secrets redact', async () => {
  for (const value of [
    { isError: true, content: [{ type: 'text' as const, text: 'failed' }] },
    { content: [{ type: 'text' as const, text: 'ambiguous text' }] },
    {
      content: [
        { type: 'text' as const, text: 'x'.repeat(TOOL_RESULT_POLICY.hardResponseBytes + 1) },
      ],
    },
  ]) {
    const scope = {};
    await invokeGuardedTool({
      scope,
      key: 'query',
      toolCallId: randomUUID(),
      args: {},
      invoke: async () => value,
    });
    expect(skillEvidence(scope)).toHaveLength(0);
  }
  const scope = {};
  await invokeGuardedTool({
    scope,
    key: 'query',
    source: 'fixture-mcp',
    toolCallId: 'data',
    args: { api_key: 'private-key' },
    invoke: async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ code: 200, data: [{ value: 42, authorization: 'private-auth' }] }),
        },
      ],
    }),
  });
  const encoded = Buffer.from(skillEvidence(scope)[0].bytes, 'base64').toString();
  expect(encoded).toContain('42');
  expect(encoded).not.toMatch(/private-key|private-auth/);
});
test('cancelled, wrong-owner, missing-attachment and failed save cannot fabricate delivery', async () => {
  const files = [
    { file_id: randomUUID(), filename: 'pending-fixture.docx' },
  ] as PrivateArtifactFile[];
  const b = {
    ...binding,
    ...owner,
    messageId: randomUUID(),
    conversationId: randomUUID(),
    requestId: randomUUID(),
  };
  const scope = {};
  startExecutionTrace(scope, b);
  const abort = new AbortController();
  registerSkillDelivery(scope, b, randomUUID(), 'pending', 'Fixture', files, abort.signal);
  const message = {
    messageId: b.messageId,
    conversationId: b.conversationId,
    user: owner.userId,
    tenantId: owner.tenantId,
    isCreatedByUser: false,
    metadata: { executionTrace: finishExecutionTrace(scope, 'COMPLETED')! },
    attachments: files,
  };
  await expect(
    saveWithSkillDelivery({ ...owner, message, save: async () => undefined }),
  ).rejects.toThrow('SKILL_MESSAGE_PERSISTENCE_FAILED');
  expect(message.metadata.executionTrace.events.some((e) => e.plugin?.stage === 'DELIVERY')).toBe(
    false,
  );
  abort.abort();
  let captured: typeof message | undefined;
  await saveWithSkillDelivery({
    ...owner,
    message,
    save: async (value) => {
      captured = value as typeof message;
      return value;
    },
  });
  expect(captured!.metadata.executionTrace.events.some((e) => e.plugin?.stage === 'DELIVERY')).toBe(
    false,
  );
});

test('valid DOCX is delivered independently when PDF fails; audit preserves the actual partial result', async () => {
  const { req, installed, conversationId, messageId } = await setup();
  const invoke = (id: string, name: string, args: object) =>
    handlePersonalPluginCall({ service, req, scope: req.body, tc: { id, name, args } });
  const target = 'plugin:' + installed.id;
  await invoke('partial-activate', 'skill', { skillName: target });
  expect(
    (await invoke('read-script', 'read_file', { path: target + '/scripts/run.py' })).content,
  ).toContain('fixture script must never run');
  partialOutputs = true;
  try {
    const result = await invoke('partial-output', 'execute_skill', {
      skillName: target,
      code: 'contract fixture',
      output_files: ['report.docx', 'report.pdf'],
    });
    const payload = JSON.parse(String(result.content));
    expect(payload.files).toHaveLength(1);
    expect(payload.taskState).toBe('OPEN_FOR_REPAIR');
    expect(payload.failures).toContain('report.pdf:OUTPUT_UNAVAILABLE');
    const artifact = executionTrace(req.body)!.events.find((e) => e.plugin?.stage === 'ARTIFACT')!;
    expect(artifact.status).toBe('PARTIAL');
    expect(artifact.plugin?.errorSummary).toContain('report.pdf:OUTPUT_UNAVAILABLE');
    const promises: Promise<unknown>[] = [];
    await collectArtifactAttachments(
      req,
      'partial-output',
      { thread_id: conversationId, run_id: messageId },
      promises,
      () => {},
    );
    const attachments = (await Promise.all(promises)) as PrivateArtifactFile[];
    expect(attachments.map((f) => f.filename)).toEqual(['report.docx']);
    const message = {
      messageId,
      conversationId,
      isCreatedByUser: false,
      parentMessageId: executionTrace(req.body)?.parentMessageId,
      attachments,
      metadata: { executionTrace: finishExecutionTrace(req.body, 'PARTIAL')! },
    };
    await scoped(() =>
      saveWithSkillDelivery({
        ...owner,
        message,
        save: (value) => methods.saveMessage({ ...owner }, value as never),
      }),
    );
    const saved = await scoped(() => methods.getMessage({ user: owner.userId, messageId }));
    expect(
      readExecutionTrace(saved!.metadata!.executionTrace)!
        .events.find((e) => e.plugin?.stage === 'DELIVERY')!
        .plugin?.outputs?.map((f) => f.filename),
    ).toEqual(['report.docx']);
  } finally {
    partialOutputs = false;
    await closeSkillExecutionScope(req.body);
  }
});

test('update pins the active package; disable cancels the job and denies further operations', async () => {
  const { req, installed } = await setup();
  const invoke = (id: string, name: string, args: object) =>
    handlePersonalPluginCall({ service, req, scope: req.body, tc: { id, name, args } });
  const target = 'plugin:' + installed.id;
  expect((await invoke('pin-activate', 'skill', { skillName: target })).status).toBe('success');
  const before = executionCalls.length;
  expect(
    (
      await invoke('pin-execute', 'execute_skill', {
        skillName: target,
        code: 'fixture error; workspace retained',
        output_files: [],
      })
    ).status,
  ).toBe('error');
  expect(executionCalls.length).toBe(before + 1);
  const updater = new PersonalPluginService(
    mongoose,
    new SkillHubMarket((await fixturePackage('2.0.0', true)).transport),
    new PluginStorage(path.join(root, 'packages')),
  );
  const updated = await updater.update(owner, installed.id, installed.revision, '2.0.0');
  const reference = await invoke('pinned-reference', 'read_file', {
    path: target + '/references/method.md',
  });
  expect(reference.content).toContain('1.0.0');
  expect(reference.content).not.toContain('2.0.0');
  await service.enable(owner, updated.id, updated.revision, false);
  expect(
    (
      await invoke('disabled-execute', 'execute_skill', {
        skillName: target,
        code: 'never run',
        output_files: [],
      })
    ).errorMessage,
  ).toBe('PLUGIN_DISABLED');
  expect(executionCalls.length).toBe(before + 1);
  const trace = executionTrace(req.body)!;
  expect(
    trace.events
      .filter((e) => e.plugin?.stage === 'EXECUTION' && e.executed)
      .every((e) => e.plugin?.version === '1.0.0'),
  ).toBe(true);
  expect(trace.events.find((e) => e.id === 'plugin:disabled-execute:EXECUTION')).toMatchObject({
    status: 'BLOCKED',
    executed: false,
  });
});

test.each([false, true])(
  'native/deployment Skill retains its own ACL-scoped loader (deployment=%s)',
  async (deployment) => {
    const { createToolExecuteHandler } = await import('../../src/agents/handlers');
    const req = { user: { id: owner.userId, tenantId: owner.tenantId }, body: {} };
    startExecutionTrace(req.body);
    const nativeId = new mongoose.Types.ObjectId();
    const accessible = [nativeId];
    const load = jest.fn(async () => ({
      body: 'NATIVE_OR_DEPLOYMENT_ONLY $ARGUMENTS',
      name: 'Fixture Plugin',
      _id: nativeId,
      version: 7,
      fileCount: 0,
      deployment,
    }));
    const handler = createToolExecuteHandler({
      personalPlugins: service,
      getSkillByName: load,
      loadTools: async () => ({
        loadedTools: [],
        configurable: {
          req,
          requestBody: req.body,
          accessibleSkillIds: accessible,
          codeEnvAvailable: false,
        },
      }),
    });
    const results = await new Promise<ToolExecuteResult[]>((resolve, reject) => {
      void handler.handle('on_tool_execute', {
        toolCalls: [
          {
            id: 'native-load',
            name: 'skill',
            args: { skillName: 'Fixture Plugin', args: 'native-argument' },
          },
        ],
        configurable: { req, requestBody: req.body },
        resolve,
        reject,
      });
    });
    expect(results[0].injectedMessages?.[0].content).toContain(
      'NATIVE_OR_DEPLOYMENT_ONLY native-argument',
    );
    expect(load).toHaveBeenCalledWith('Fixture Plugin', accessible, { preferModelInvocable: true });
    expect(executionTrace(req.body)!.events.some((e) => e.type === 'PLUGIN')).toBe(false);
    expect(executionTrace(req.body)!.events.find((e) => e.type === 'SKILL')?.facts).toContainEqual({
      key: 'skillSource',
      value: deployment ? 'DEPLOYMENT_SKILL' : 'NATIVE_FILE_SKILL',
    });
  },
);

test('delivery survives partial-to-final snapshot replacement; stale database acknowledgements never invent success', async () => {
  const scope = {};
  const b = {
    ...binding,
    ...owner,
    requestId: randomUUID(),
    conversationId: randomUUID(),
    messageId: randomUUID(),
    parentMessageId: randomUUID(),
  };
  startExecutionTrace(scope, b);
  const files = [
    { file_id: randomUUID(), filename: 'receipt-ledger-fixture.docx' },
  ] as PrivateArtifactFile[];
  const jobId = randomUUID();
  registerSkillDelivery(scope, b, jobId, 'ledger', 'Ledger fixture', files);
  const beforeCommit = executionTrace(scope)!;
  const partial = {
    messageId: b.messageId,
    conversationId: b.conversationId,
    parentMessageId: b.parentMessageId,
    user: owner.userId,
    tenantId: owner.tenantId,
    isCreatedByUser: false,
    unfinished: true,
    attachments: files,
    metadata: { executionTrace: beforeCommit },
  };
  const save = (value: object) => scoped(() => methods.saveMessage({ ...owner }, value as never));
  await saveWithSkillDelivery({ ...owner, message: partial, save });
  const partialSaved = await scoped(() =>
    methods.getMessage({ user: owner.userId, messageId: b.messageId }),
  );
  expect(
    readExecutionTrace(partialSaved!.metadata!.executionTrace)!.events.filter(
      (e) => e.plugin?.stage === 'DELIVERY',
    ),
  ).toHaveLength(1);
  finishExecutionTrace(scope, 'COMPLETED');
  const final = {
    ...partial,
    unfinished: false,
    metadata: { executionTrace: { ...beforeCommit, status: 'COMPLETED' as const } },
  };
  await saveWithSkillDelivery({ ...owner, message: final, save });
  const finalSaved = await scoped(() =>
    methods.getMessage({ user: owner.userId, messageId: b.messageId }),
  );
  expect(
    readExecutionTrace(finalSaved!.metadata!.executionTrace)!.events.filter(
      (e) => e.plugin?.stage === 'DELIVERY',
    ),
  ).toHaveLength(1);
  const staleScope = {};
  const staleBinding = { ...b, requestId: randomUUID(), messageId: randomUUID() };
  startExecutionTrace(staleScope, staleBinding);
  registerSkillDelivery(staleScope, staleBinding, randomUUID(), 'stale', 'Ledger fixture', files);
  const staleMessage = {
    ...partial,
    messageId: staleBinding.messageId,
    metadata: { executionTrace: executionTrace(staleScope)! },
  };
  const staleAck = { ...staleMessage, attachments: [] };
  await saveWithSkillDelivery({ ...owner, message: staleMessage, save: async () => staleAck });
  expect(
    staleMessage.metadata.executionTrace.events.some((e) => e.plugin?.stage === 'DELIVERY'),
  ).toBe(false);
});
