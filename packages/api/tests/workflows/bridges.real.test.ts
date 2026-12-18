jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import JSZip from 'jszip';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage } from '@lorehelm/data-schemas';
import type { Agent, WorkflowToolReference, WorkflowObject } from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../../src/artifacts/persist';
import type { WorkflowNodeContext } from '../../src/workflows/runtime';
import { createWorkflowBuiltinAdapter } from '../../src/workflows/toolsBridge';
import { createAgentBuiltinIntegration } from '../../src/agents/builtins';
import { stopFixtureMongo } from '../fixtures/providers';

const run = process.env.RATEWEAVE_REAL_DOCUMENTS === 'true' ? test : test.skip;
run(
  'every selectable builtin executes through workflow, Agent Orchestration and ordinary chat adapters',
  async () => {
    const mongo = await MongoMemoryServer.create({
      binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    });
    const stamp = randomUUID();
    const directory = resolve(__dirname, '../../../../output/LoreHelm_plugins_20261103', stamp);
    const identity = {
      tenantId: 'polish-plugins-isolated-fixture',
      userId: new mongoose.Types.ObjectId().toString(),
      assistantId: 'agent_plugin_fixture',
      conversationId: randomUUID(),
      messageId: randomUUID(),
    };
    const request = {
      user: { id: identity.userId, tenantId: identity.tenantId },
      body: {},
    } as ServerRequest;
    const saved: PrivateArtifactFile[] = [];
    const checks: Array<{ mode: string; operation: string; files: string[]; bytes: number[] }> = [];
    try {
      await mongoose.connect(mongo.getUri());
      createModels(mongoose);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await tenantStorage.run(identity, async () => {
        const storage: PrivateArtifactStorage = {
          find: async (file_id) =>
            (await mongoose.models.File.findOne({
              file_id,
              user: identity.userId,
              tenantId: identity.tenantId,
            }).lean()) as PrivateArtifactFile | undefined,
          save: async (bytes, name) => {
            const path = join(directory, `${randomUUID()}-${name}`);
            await writeFile(path, bytes, { mode: 0o600 });
            return path;
          },
          create: async (file) => {
            const result = (
              await mongoose.models.File.create(file)
            ).toObject() as PrivateArtifactFile;
            saved.push(result);
            return result;
          },
          removeStored: async (file) => {
            await rm(file.filepath, { force: true });
          },
          removeRecord: async (file) => {
            await mongoose.models.File.deleteOne({
              file_id: file.file_id,
              tenantId: identity.tenantId,
            });
          },
        };
        const adapter = createWorkflowBuiltinAdapter({
          allowed: async (req) =>
            req.user?.id === identity.userId && req.user?.tenantId === identity.tenantId,
          storage: () => storage,
          open: async (_req, file) =>
            (async function* () {
              yield await readFile(file.filepath);
            })(),
        });
        const catalog = await adapter.list(request);
        expect(catalog.map((t) => t.ref.operation).sort()).toEqual(
          [
            'word.generate',
            'pdf.convert',
            'word.report',
            'word.visual',
            'xlsx.generate',
            'data.aggregate',
            'data.radar',
          ].sort(),
        );
        expect(catalog.every((t) => t.dependency.status === 'READY')).toBe(true);
        const refs = await Promise.all(catalog.map((t) => adapter.prepare(request, t.ref)));
        const agent = {
          id: identity.assistantId,
          workflowRequired: false,
          builtinTools: [],
        } as Agent;
        const native = createAgentBuiltinIntegration({
          adapter,
          authorizeAgent: async (req, id) => {
            if (req !== request || id !== agent.id) throw new Error('FIXTURE_FORBIDDEN');
            return agent;
          },
        });
        expect((await native.definitions(request, agent)).map((tool) => tool.name)).toEqual([
          'rate_builtin_python_data_aggregate',
          'rate_builtin_python_data_radar',
        ]);
        agent.builtinTools = await native.prepare(request, [
          refs.find((ref) => ref.operation === 'word.generate')!,
        ]);
        expect(agent.builtinTools).toHaveLength(5);
        expect(agent.builtinTools.some((ref) => ref.operation === 'data.aggregate')).toBe(false);
        const definitions = await native.definitions(request, agent);
        expect(definitions).toHaveLength(7);
        const chat = { id: 'ephemeral', tools: [] } as Agent;
        const chatNative = createAgentBuiltinIntegration({
          adapter,
          authorizeAgent: async () => {
            throw new Error('Ordinary chat has no stored assistant');
          },
        });
        const chatDefinitions = await chatNative.definitions(request, chat);
        expect(chatDefinitions).toHaveLength(7);
        const execute = async (
          mode: 'workflow' | 'rateweave' | 'chat',
          ref: WorkflowToolReference,
          inputs: WorkflowObject,
        ) => {
          const start = saved.length;
          let output: string;
          if (mode === 'workflow') {
            const ctx: WorkflowNodeContext = {
              identity,
              workflowId: 'fixture',
              versionId: 'fixture-v1',
              runId: randomUUID(),
              nodeId: ref.operation,
              inputs,
              signal: new AbortController().signal,
              idempotencyKey: randomUUID(),
              activity: async () => {},
              markDispatched: () => {},
              markReceipt: () => {},
            };
            const result = await adapter.execute(request, ref, ctx, async () => {});
            output = JSON.stringify(result.output);
          } else {
            const definition = (mode === 'chat' ? chatDefinitions : definitions).find(
              (d) =>
                d.name ===
                `rate_builtin_${ref.resourceId}_${ref.operation}`.replace(/[^A-Za-z0-9_]/g, '_'),
            )!;
            const [tool] = (mode === 'chat' ? chatNative : native).execution(
              request,
              mode === 'chat' ? chat.id : agent.id,
              [definition.name],
            );
            const result = await tool.invoke(
              {
                type: 'tool_call',
                id: randomUUID(),
                name: tool.name,
                args: {
                  ...inputs,
                  ...(tool.name.includes('documents') || tool.name.includes('spreadsheets')
                    ? { delivery: 'final' }
                    : {}),
                },
              },
              { metadata: { thread_id: identity.conversationId, run_id: identity.messageId } },
            );
            output = typeof result === 'string' ? result : JSON.stringify(result);
          }
          expect(output).not.toContain('isError');
          const files = saved.slice(start);
          for (const file of files) {
            const bytes = await readFile(file.filepath);
            expect(bytes.length).toBeGreaterThan(100);
            expect(bytes.length).toBe(file.bytes);
            expect(bytes.subarray(0, 2).toString()).toBe(
              file.filename.endsWith('.pdf') ? '%P' : 'PK',
            );
          }
          checks.push({
            mode,
            operation: ref.operation,
            files: files.map((f) => f.filename),
            bytes: files.map((f) => f.bytes),
          });
          return files;
        };
        for (const mode of ['workflow', 'rateweave', 'chat'] as const) {
          const ref = (op: string) => refs.find((r) => r.operation === op)!;
          const [doc] = await execute(mode, ref('word.generate'), {
            title: '离线插件验收',
            filename: '插件验收.docx',
            format: 'docx',
            sections: [{ heading: '合成数据', paragraphs: ['这是一份内置插件隔离验证报告。'] }],
          });
          await execute(mode, ref('pdf.convert'), {
            fileId: doc.file_id,
            filename: '转换验收.pdf',
          });
          const templateZip = await JSZip.loadAsync(await readFile(doc.filepath));
          const xml = await templateZip.file('word/document.xml')!.async('string');
          templateZip.file(
            'word/document.xml',
            xml.replace('<w:body>', '<w:body><w:p><w:r><w:t>{{report}}</w:t></w:r></w:p>'),
          );
          const bytes = await templateZip.generateAsync({ type: 'nodebuffer' });
          const path = await storage.save(bytes, 'template.docx');
          const template = await storage.create({
            user: doc.user,
            tenantId: doc.tenantId,
            source: doc.source,
            type: doc.type,
            conversationId: doc.conversationId,
            messageId: doc.messageId,
            file_id: randomUUID(),
            filepath: path,
            filename: 'template.docx',
            bytes: bytes.length,
            metadata: {},
          });
          await execute(mode, ref('word.report'), {
            title: '模板报告',
            filename: '模板验收.docx',
            format: 'docx+pdf',
            templateFileId: template.file_id,
            sections: [{ heading: '模板验证', paragraphs: ['正文按授权 DOCX 模板交付。'] }],
          });
          await execute(mode, ref('word.visual'), {
            title: '图文报告',
            filename: '图文验收.docx',
            format: 'docx+pdf',
            templateFileId: template.file_id,
            markdown:
              '## 样本趋势\n\n图前正文\n\n```ratechart\n' +
              JSON.stringify({
                type: 'bar',
                title: '样本',
                xAxis: { name: '样本', data: ['A', 'B'] },
                yAxis: { name: '数量', unit: '个' },
                series: [{ name: '数量', data: [2, 3] }],
              }) +
              '\n```\n\n图后说明',
          });
          await execute(mode, ref('xlsx.generate'), {
            filename: '表格验收.xlsx',
            sheets: [
              {
                name: '样本',
                columns: [
                  { key: 'name', label: '名称' },
                  { key: 'value', label: '数值' },
                ],
                rows: [
                  { name: 'A', value: 2 },
                  { name: 'B', value: 3 },
                ],
              },
            ],
          });
          expect(
            await execute(mode, ref('data.aggregate'), {
              rows: [
                { area: 'A', value: 2 },
                { area: 'A', value: 3 },
              ],
              groupBy: ['area'],
              metrics: [{ operation: 'sum', field: 'value', name: 'sum' }],
            }),
          ).toEqual([]);
        }
        agent.builtinTools = [];
        const baseDefinition = definitions.find(
          (tool) => tool.name === 'rate_builtin_python_data_aggregate',
        )!;
        const [base] = native.execution(request, agent.id, [baseDefinition.name]);
        const result = await base.invoke(
          {
            type: 'tool_call',
            id: randomUUID(),
            name: base.name,
            args: {
              rows: [{ value: 2 }, { value: 4 }],
              metrics: [{ operation: 'mean', field: 'value', name: 'average' }],
            },
          },
          { metadata: { thread_id: identity.conversationId, run_id: identity.messageId } },
        );
        const content = typeof result === 'string' ? result : result.content;
        expect(JSON.parse(String(content)).result).toMatchObject({ rows: [{ average: 3 }] });
        const reportDefinition = definitions.find(
          (tool) => tool.name === 'rate_builtin_documents_word_generate',
        )!;
        const [report] = native.execution(request, agent.id, [reportDefinition.name]);
        await expect(
          report.invoke(
            {
              type: 'tool_call',
              id: randomUUID(),
              name: report.name,
              args: {
                delivery: 'final',
                title: '已取消',
                sections: [{ paragraphs: ['不应执行'] }],
              },
            },
            { metadata: { thread_id: identity.conversationId, run_id: identity.messageId } },
          ),
        ).rejects.toThrow('AGENT_BUILTIN_REVOKED');
        expect(checks).toHaveLength(18);
      });
    } finally {
      await mongoose.disconnect();
      await stopFixtureMongo(mongo);
      await writeFile(
        join(directory, 'bridges.json'),
        JSON.stringify(
          { fixture: true, checks, mongoPortReleased: true, generatedAt: new Date().toISOString() },
          null,
          2,
        ),
      );
      console.log('LOREHELM_PLUGIN_BRIDGES=' + join(directory, 'bridges.json'));
    }
  },
  240000,
);
