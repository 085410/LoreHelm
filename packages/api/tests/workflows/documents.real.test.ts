import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage } from '@lorehelm/data-schemas';
import { randomUUID, createHash } from 'node:crypto';
import { read } from 'xlsx';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import JSZip from 'jszip';
import { SkillExecutorClient } from '../../src/sandbox/client';
import { renderRateChart } from '../../src/sandbox/charts';
import {
  executeBuiltinWorkflowTool,
  prepareBuiltinWorkflowTool,
} from '../../src/workflows/plugins';
import {
  registerPrivateArtifactAttachments,
  collectArtifactAttachments,
} from '../../src/artifacts/attachments';
import type { PrivateArtifactStorage, PrivateArtifactFile } from '../../src/artifacts/persist';
import { stopFixtureMongo } from '../fixtures/providers';

const run = process.env.RATEWEAVE_REAL_DOCUMENTS === 'true' ? test : test.skip;
run(
  'real Sandbox generates Chinese DOCX/PDF, converts the authorized original, persists File and attachment receipts',
  async () => {
    const client = new SkillExecutorClient();
    const health = await client.health();
    expect(health?.ready).toBe(true);
    expect(health?.imageId).toMatch(/^sha256:/);
    const mongo = await MongoMemoryServer.create({
      binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
      instance: { dbName: 'rateweave_documents_real_fixture' },
    });
    const stamp = randomUUID();
    const directory = resolve(__dirname, '../../../../output/RateWeave_documents_20261029', stamp);
    const identity = {
      tenantId: 'rateweave-real-documents-fixture',
      userId: new mongoose.Types.ObjectId().toString(),
      assistantId: `document-fixture-${stamp}`,
      conversationId: `fixture-conversation-${stamp}`,
      messageId: `fixture-message-${stamp}`,
    };
    const receipt: Record<string, unknown> = {
      fixture: true,
      description:
        'Real existing gVisor Sandbox + real Mongo File schema + filesystem storage; no business model or data',
      directory,
      imageId: health?.imageId,
      isolation: health?.isolation,
      boundary: health?.boundary,
      startedAt: new Date().toISOString(),
    };
    const jobs = new Set<string>();
    const tracked = {
      configured: () => client.configured(),
      health: () => client.health(),
      create: async (...args: Parameters<SkillExecutorClient['create']>) => {
        jobs.add(args[0].jobId);
        await client.create(...args);
      },
      execute: (...args: Parameters<SkillExecutorClient['execute']>) => client.execute(...args),
      cancel: async (...args: Parameters<SkillExecutorClient['cancel']>) => {
        await client.cancel(...args);
        jobs.delete(args[0]);
      },
    };
    try {
      await mongoose.connect(mongo.getUri());
      createModels(mongoose);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await tenantStorage.run(identity, async () => {
        const storage: PrivateArtifactStorage = {
          find: async (file_id) =>
            (await mongoose.models.File.findOne({
              file_id,
              tenantId: identity.tenantId,
              user: identity.userId,
            }).lean()) as PrivateArtifactFile | undefined,
          save: async (bytes, name) => {
            const path = join(directory, name);
            await writeFile(path, bytes, { mode: 0o600 });
            return path;
          },
          create: async (file) =>
            (await mongoose.models.File.create(file)).toObject() as PrivateArtifactFile,
          removeStored: async (file) => {
            await rm(file.filepath, { force: true });
          },
          removeRecord: async (file) => {
            await mongoose.models.File.deleteOne({
              file_id: file.file_id,
              tenantId: identity.tenantId,
              user: identity.userId,
            });
          },
        };
        const authorize = async () => undefined; // Isolated fixture identity, never a live authorization bypass.
        const word = await prepareBuiltinWorkflowTool(
          { source: 'builtin', resourceId: 'documents', operation: 'word.generate' },
          authorize,
          tracked,
        );
        const generated = await executeBuiltinWorkflowTool(word, {
          identity,
          workflowId: `fixture-workflow-${stamp}`,
          versionId: 'fixture-version-1',
          runId: `fixture-run-${stamp}`,
          nodeId: 'word',
          signal: new AbortController().signal,
          authorize,
          storage,
          client: tracked,
          inputs: {
            title: '武汉区域空气质量分析报告',
            subtitle: '2026 年 10 月受控流程验证',
            filename: '武汉区域分析报告.docx',
            format: 'docx+pdf',
            sections: [
              {
                heading: '结论与范围',
                paragraphs: [
                  '武汉地区本期样本共 3 条，合计数值为 10。本报告用于验证结构化内容、中文字体和真实文件交付。',
                  '数据来源：受控 MCP fixture，证据编号 synthetic-evidence-v1。数值和范围与输入保持一致。',
                ],
              },
              {
                heading: '数据明细',
                table: {
                  columns: [
                    { key: 'area', label: '地区' },
                    { key: 'date', label: '日期' },
                    { key: 'value', label: '数值' },
                  ],
                  rows: [
                    { area: '武汉', date: '2026-10-01', value: 2 },
                    { area: '武汉', date: '2026-10-02', value: 3 },
                    { area: '武汉', date: '2026-10-03', value: 5 },
                  ],
                },
              },
              {
                heading: '方法与后续工作',
                paragraphs: [
                  '确定性汇总由上游计算节点完成，文档插件只负责排版和生成。缺失值不自动补零，未授权数据不进入此任务。',
                ],
              },
            ],
          },
        });
        expect(generated.files).toHaveLength(2);
        expect(generated.files.find((file) => file.filename.endsWith('.docx'))?.text).toContain(
          '武汉',
        );
        const original = generated.files.find((file) => file.filename.endsWith('.docx'))!;
        const pdf = await prepareBuiltinWorkflowTool(
          { source: 'builtin', resourceId: 'documents', operation: 'pdf.convert' },
          authorize,
          tracked,
        );
        const converted = await executeBuiltinWorkflowTool(pdf, {
          identity,
          workflowId: `fixture-workflow-${stamp}`,
          versionId: 'fixture-version-1',
          runId: `fixture-run-${stamp}`,
          nodeId: 'pdf',
          signal: new AbortController().signal,
          authorize,
          storage,
          client: tracked,
          inputs: { fileId: original.file_id, filename: '武汉区域分析报告导出.pdf' },
          authorizeFile: async (id) => {
            const found = await storage.find(id);
            if (
              !found ||
              found.tenantId !== identity.tenantId ||
              String(found.user) !== identity.userId
            )
              throw new Error('FIXTURE_FILE_FORBIDDEN');
          },
          loadFile: async (id) => {
            const file = await storage.find(id);
            if (!file) throw new Error('FIXTURE_FILE_NOT_FOUND');
            return { file, bytes: await readFile(file.filepath) };
          },
        });
        expect(converted.files).toHaveLength(1);
        const excel = await prepareBuiltinWorkflowTool(
          { source: 'builtin', resourceId: 'spreadsheets', operation: 'xlsx.generate' },
          authorize,
          tracked,
        );
        const workbook = await executeBuiltinWorkflowTool(excel, {
          identity,
          workflowId: `fixture-workflow-${stamp}`,
          versionId: 'fixture-version-1',
          runId: `fixture-run-${stamp}`,
          nodeId: 'excel',
          signal: new AbortController().signal,
          authorize,
          storage,
          client: tracked,
          inputs: {
            filename: '武汉区域数据.xlsx',
            sheets: [
              {
                name: '区域数据',
                columns: [
                  { key: 'area', label: '地区' },
                  { key: 'value', label: '数值' },
                  { key: 'note', label: '备注' },
                ],
                rows: [
                  { area: '武汉', value: 2, note: '=SUM(1,2)' },
                  { area: '武汉', value: 3, note: null },
                ],
              },
            ],
          },
        });
        expect(workbook.files).toHaveLength(1);
        const parsedWorkbook = read(await readFile(workbook.files[0].filepath), { type: 'buffer' });
        expect(parsedWorkbook.Sheets['区域数据'].A2.v).toBe('武汉');
        expect(parsedWorkbook.Sheets['区域数据'].B2.v).toBe(2);
        expect(parsedWorkbook.Sheets['区域数据'].C2.v).toBe('=SUM(1,2)');
        expect(parsedWorkbook.Sheets['区域数据'].C2.f).toBeUndefined();
        const computation = await prepareBuiltinWorkflowTool(
          { source: 'builtin', resourceId: 'python', operation: 'data.aggregate' },
          authorize,
          tracked,
        );
        const computed = await executeBuiltinWorkflowTool(computation, {
          identity,
          workflowId: `fixture-workflow-${stamp}`,
          versionId: 'fixture-version-1',
          runId: `fixture-run-${stamp}`,
          nodeId: 'compute',
          signal: new AbortController().signal,
          authorize,
          storage,
          client: tracked,
          inputs: {
            rows: [
              { area: '武汉', value: 2 },
              { area: '武汉', value: 3 },
              { area: '武汉', value: null },
              { area: '上海', value: 'not numeric' },
            ],
            groupBy: ['area'],
            metrics: [
              { operation: 'count', name: 'count' },
              { operation: 'sum', field: 'value', name: 'sum' },
              { operation: 'mean', field: 'value', name: 'mean' },
            ],
          },
        });
        expect(computed.result).toEqual({
          rows: [
            { area: '武汉', count: 3, sum: 5, mean: 2.5 },
            { area: '上海', count: 1, sum: null, mean: null },
          ],
          sourceRows: 4,
          warnings: ['MISSING_VALUES:value', 'NON_NUMERIC_VALUES:value'],
        });
        expect(computed.files).toEqual([]);
        const templateZip = await JSZip.loadAsync(await readFile(original.filepath));
        const sourceXml = await templateZip.file('word/document.xml')!.async('string');
        templateZip.file(
          'word/document.xml',
          sourceXml.replace(
            '<w:body>',
            '<w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>{{ti</w:t></w:r><w:r><w:t>tle}}</w:t></w:r></w:p><w:p><w:r><w:t>{{report}}</w:t></w:r></w:p>',
          ),
        );
        const templateBytes = await templateZip.generateAsync({ type: 'nodebuffer' });
        const templateFile = {
          ...original,
          file_id: 'fixture-template',
          filepath: join(directory, 'template.docx'),
          bytes: templateBytes.length,
        };
        await writeFile(templateFile.filepath, templateBytes);
        const templated = await prepareBuiltinWorkflowTool(
          { source: 'builtin', resourceId: 'documents', operation: 'word.report' },
          authorize,
          tracked,
        );
        const rendered = await executeBuiltinWorkflowTool(templated, {
          identity,
          workflowId: `fixture-workflow-${stamp}`,
          versionId: 'fixture-version-1',
          runId: `fixture-run-${stamp}`,
          nodeId: 'template',
          signal: new AbortController().signal,
          authorize,
          storage,
          client: tracked,
          authorizeFile: async (id) => {
            if (id !== templateFile.file_id) throw new Error('FIXTURE_FILE_FORBIDDEN');
          },
          loadFile: async () => ({ file: templateFile, bytes: templateBytes }),
          inputs: {
            title: '模板回归标题',
            templateFileId: templateFile.file_id,
            filename: '模板研判报告.docx',
            format: 'docx+pdf',
            sections: [
              {
                heading: '新增研判',
                paragraphs: ['真实沙箱模板回归内容，证据编号 TEMPLATE-20261103。'],
              },
            ],
          },
        });
        expect(rendered.files).toHaveLength(2);
        const renderedDoc = rendered.files.find((f) => f.filename.endsWith('.docx'))!;
        const renderedZip = await JSZip.loadAsync(await readFile(renderedDoc.filepath));
        const renderedXml = await renderedZip.file('word/document.xml')!.async('string');
        expect(renderedXml).toContain('模板回归标题');
        expect(renderedXml).toContain('TEMPLATE-20261103');
        expect(renderedXml).toContain('synthetic-evidence-v1');
        expect(renderedXml).not.toContain('{{report}}');
        expect(renderedXml).not.toContain('{{ti');
        expect(renderedXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g)).toEqual(
          sourceXml.match(/<w:sectPr[\s\S]*?<\/w:sectPr>/g),
        );
        const visualTool = await prepareBuiltinWorkflowTool(
          { source: 'builtin', resourceId: 'documents', operation: 'word.visual' },
          authorize,
          tracked,
        );
        const chart = {
          type: 'line',
          title: '受控 PM2.5 趋势',
          xAxis: { name: '时次', data: ['00时', '01时', '02时'] },
          yAxis: { name: 'PM2.5', unit: '源口径' },
          series: [{ name: 'PM2.5', data: [2, null, 0] }],
        };
        const markdown =
          '## 事实概述\n\n图前正文 BEFORE-CHART。\n\n```ratechart\n' +
          JSON.stringify(chart) +
          '\n```\n\n图后正文 AFTER-CHART。\n\n|项目|值|\n|---|---|\n|缺测|—|\n';
        const visualInput = {
          identity,
          workflowId: `fixture-workflow-${stamp}`,
          versionId: 'fixture-version-1',
          runId: `fixture-run-${stamp}`,
          nodeId: 'visual',
          signal: new AbortController().signal,
          authorize,
          storage,
          client: tracked,
          authorizeFile: async (id: string) => {
            if (id !== templateFile.file_id) throw new Error('FIXTURE_FILE_FORBIDDEN');
          },
          loadFile: async () => ({ file: templateFile, bytes: templateBytes }),
          inputs: {
            title: '图文一致性报告',
            markdown,
            templateFileId: templateFile.file_id,
            filename: '图文一致性报告.docx',
            format: 'docx+pdf',
          },
        };
        const visual = await executeBuiltinWorkflowTool(visualTool, visualInput);
        expect(visual.result).toMatchObject({
          chartCount: 1,
          templateApplied: true,
          presentationDigest: createHash('sha256').update(markdown).digest('hex'),
        });
        const visualZip = await JSZip.loadAsync(
          await readFile(visual.files.find((f) => f.filename.endsWith('.docx'))!.filepath),
        );
        const visualXml = await visualZip.file('word/document.xml')!.async('string');
        expect(visualXml.indexOf('BEFORE-CHART')).toBeLessThan(visualXml.indexOf('<w:drawing>'));
        expect(visualXml.indexOf('AFTER-CHART')).toBeGreaterThan(visualXml.indexOf('<w:drawing>'));
        expect(visualXml).toContain('<w:tbl>');
        const media = (zip: JSZip) =>
          Object.keys(zip.files).filter(
            (path) => path.startsWith('word/media/') && !path.endsWith('/'),
          );
        expect(media(visualZip)).toHaveLength(media(templateZip).length + 1);
        for (const path of media(templateZip)) {
          expect(await visualZip.file(path)!.async('nodebuffer')).toEqual(
            await templateZip.file(path)!.async('nodebuffer'),
          );
        }
        for (const path of ['word/styles.xml', 'word/header1.xml']) {
          expect(await visualZip.file(path)!.async('string')).toBe(
            await templateZip.file(path)!.async('string'),
          );
        }
        const expectedStandardChart = await renderRateChart(JSON.stringify(chart), 'standard');
        const templateMedia = await Promise.all(
          media(visualZip).map((path) => visualZip.file(path)!.async('nodebuffer')),
        );
        expect(templateMedia).toContainEqual(expectedStandardChart);
        const blank = await executeBuiltinWorkflowTool(visualTool, {
          ...visualInput,
          nodeId: 'visual-blank',
          inputs: { ...visualInput.inputs, templateFileId: null, format: 'docx' },
        });
        expect(blank.result).toMatchObject({ chartCount: 1, templateApplied: false });
        expect(blank.files).toHaveLength(1);
        const blankZip = await JSZip.loadAsync(await readFile(blank.files[0].filepath));
        const blankMedia = await Promise.all(
          media(blankZip).map((path) => blankZip.file(path)!.async('nodebuffer')),
        );
        const expectedReportChart = await renderRateChart(JSON.stringify(chart));
        expect(blankMedia).toContainEqual(expectedReportChart);
        expect(expectedReportChart).not.toEqual(expectedStandardChart);
        const allFiles = [
          ...generated.files,
          ...converted.files,
          ...workbook.files,
          ...rendered.files,
          ...visual.files,
          ...blank.files,
        ];
        const scope = {};
        const artifactPromises: Promise<unknown>[] = [];
        const emitted: PrivateArtifactFile[] = [];
        registerPrivateArtifactAttachments(
          scope,
          { ...identity, toolCallId: 'fixture-documents' },
          allFiles,
        );
        await collectArtifactAttachments(
          scope,
          'fixture-documents',
          { thread_id: identity.conversationId, run_id: identity.messageId },
          artifactPromises,
          async (file) => {
            emitted.push(file);
          },
        );
        expect(emitted).toHaveLength(9);
        const attachments = await Promise.all(artifactPromises);
        const message = await mongoose.models.Message.create({
          user: identity.userId,
          tenantId: identity.tenantId,
          conversationId: identity.conversationId,
          messageId: identity.messageId,
          sender: 'fixture',
          text: '受控 Word/PDF 文件已生成。',
          isCreatedByUser: false,
          attachments,
        });
        expect(
          (await mongoose.models.Message.findById(message._id).lean())?.attachments,
        ).toHaveLength(9);
        receipt.files = await Promise.all(
          allFiles.map(async (file) => ({
            file_id: file.file_id,
            filename: file.filename,
            path: file.filepath,
            bytes: file.bytes,
            sha256: createHash('sha256')
              .update(await readFile(file.filepath))
              .digest('hex'),
            type: file.type,
            messageId: file.messageId,
          })),
        );
        receipt.checks = {
          realSandbox: true,
          nativeEChartsEmbeddedAtOriginalPosition: true,
          visualReportTemplateAndDefaultLayout: true,
          wordAndPdfGenerated: true,
          authorizedDocxConverted: true,
          privateFileRecords: await mongoose.models.File.countDocuments({ user: identity.userId }),
          messageAttachmentsPersisted: 9,
          excelGeneratedAndInspected: true,
          excelFormulaLikeTextPreservedAsLiteral: true,
          pythonFixedAggregationRealSandbox: true,
          pythonMissingAndNonNumericWarningsPreserved: true,
          directApplicationDownload: 'NOT_TESTED_BY_THIS_FIXTURE',
          jobsClosed: jobs.size === 0,
        };
      });
    } finally {
      receipt.finishedAt = new Date().toISOString();
      receipt.jobsRemaining = jobs.size;
      await mongoose.disconnect();
      await stopFixtureMongo(mongo);
      receipt.mongoPortReleased = true;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, 'evidence.json'), JSON.stringify(receipt, null, 2));
      console.log(`RATEWEAVE_DOCUMENT_EVIDENCE=${join(directory, 'evidence.json')}`);
    }
  },
  240000,
);
