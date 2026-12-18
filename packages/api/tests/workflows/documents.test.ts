jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage, logger } from '@lorehelm/data-schemas';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SandboxStart, SandboxCall } from '../../src/sandbox/contract';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../../src/artifacts/persist';
import { ARTIFACT_MIMES } from '../../src/artifacts/formats';
import {
  executeWorkflowDocument,
  validateWorkflowDocumentSource,
  workflowWordInputSchema,
  documentInputError,
} from '../../src/workflows/documents';
import {
  createBuiltinWorkflowTools,
  prepareBuiltinWorkflowTool,
  executeBuiltinWorkflowTool,
} from '../../src/workflows/plugins';
import { WorkflowError } from '../../src/workflows/validation';
import { createWorkflowFileAccess } from '../../src/workflows/resources';
import type { ServerRequest } from '../../src/types';
import { docxFixture } from '../sandbox/fixtures';
import { stopFixtureMongo } from '../fixtures/providers';
import JSZip from 'jszip';
import { executeWorkflowReport, executeWorkflowVisualReport } from '../../src/workflows/templates';
import type { Agent } from '@lorehelm/data-provider';
import { SkillExecutorClient } from '../../src/sandbox/client';
import { createWorkflowBuiltinAdapter } from '../../src/workflows/toolsBridge';
import { createAgentBuiltinIntegration } from '../../src/agents/builtins';
import { collectArtifactAttachments } from '../../src/artifacts/attachments';

// Actual Mongo/File schema, ZIP validation, preview and private filesystem persistence.
// Sandbox responses here are explicit fixtures; the separate real test invokes actual Sandbox.
let mongo: MongoMemoryServer;
let directory: string;
let docx: Buffer;
let start: SandboxStart;
let call: SandboxCall;
let failSecondStore = false;
let counter = 0;
const imageId = `sha256:${'b'.repeat(64)}`;
const identity = {
  tenantId: 'workflow-documents-fixture',
  userId: new mongoose.Types.ObjectId().toString(),
  assistantId: 'fixture-assistant',
  conversationId: 'fixture-conversation',
  messageId: 'fixture-message',
};
const authorize = jest.fn(async () => undefined);
const health = () => ({
  protocol: 'lorehelm-skill-executor/v1' as const,
  ready: true,
  reason: 'READY',
  profile: 'python-doc-v1' as const,
  imageId,
  isolation: 'gvisor' as const,
  boundary: 'userns-remap' as const,
  dependencies: { 'python-docx': '1.2.0', libreoffice: '7.4.7', 'lorehelm-report': '3' },
  checkedAt: new Date().toISOString(),
});
const client = {
  configured: () => true,
  health: jest.fn(async () => health()),
  create: jest.fn(async (value: SandboxStart) => {
    start = value;
  }),
  execute: jest.fn(async (_id: string, value: SandboxCall) => {
    call = value;
    const operation = JSON.parse(
      Buffer.from(
        start.inputs.find((file) => file.path === 'document.json')!.bytes,
        'base64',
      ).toString(),
    ).operation;
    return {
      jobId: start.jobId,
      toolCallId: value.toolCallId,
      profile: 'python-doc-v1' as const,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      stdout: JSON.stringify({ generated: true, operation }),
      stderr: '',
      truncated: false,
      exitCode: 0,
      failures: [],
      files: value.outputs.map((path) => {
        const bytes = path.endsWith('.docx')
          ? docx
          : Buffer.from('%PDF-1.4\nFixture protocol bytes\n%%EOF');
        return {
          path,
          bytes: bytes.toString('base64'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
        };
      }),
    };
  }),
  cancel: jest.fn(async () => undefined),
};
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
  create: async (file) => {
    if (failSecondStore && ++counter === 2) throw new Error('ISOLATED_STORE_FAILURE');
    return (await mongoose.models.File.create(file)).toObject() as PrivateArtifactFile;
  },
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
const input = () => ({
  identity,
  workflowId: 'fixture-workflow',
  versionId: 'fixture-version',
  runId: `fixture-run-${++counter}`,
  nodeId: 'document',
  operation: 'word.generate' as const,
  imageId,
  signal: new AbortController().signal,
  authorize,
  storage,
  client,
  inputs: {
    title: '结构化中文报告',
    sections: [
      {
        heading: '数据说明',
        paragraphs: ['fixture 只验证协议，真实布局另测。'],
        table: {
          columns: [
            { key: 'city', label: '地区' },
            { key: 'value', label: '数值' },
          ],
          rows: [{ city: '武汉', value: 42 }],
        },
      },
    ],
  },
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  directory = await mkdtemp(join(tmpdir(), 'rateweave-documents-'));
  docx = await docxFixture();
}, 30000);
beforeEach(() => {
  failSecondStore = false;
  authorize.mockClear();
  client.create.mockClear();
  client.execute.mockClear();
  client.cancel.mockClear();
  client.health.mockResolvedValue(health());
});

test('PDF-oriented report names normalize to one matching Word/PDF pair', async () =>
  tenantStorage.run(identity, async () => {
    const request = input();
    const report = await executeWorkflowDocument({
      ...request,
      inputs: { ...request.inputs, filename: '正式报告.pdf', format: 'docx+pdf' },
    });
    expect(report.artifacts.map((file) => file.filename)).toEqual([
      '正式报告.docx',
      '正式报告.pdf',
    ]);
    const packet = start.inputs.find((file) => file.path === 'document.json')!;
    expect(JSON.parse(Buffer.from(packet.bytes, 'base64').toString()).data.filename).toBe(
      '正式报告.docx',
    );
  }));

test('repeated not-ready receipts after creation exhaust the check budget and close the unexecuted job', async () =>
  tenantStorage.run(identity, async () => {
    const failed = { ...health(), ready: false, reason: 'SANDBOX_PROFILE_PROBE_FAILED' };
    client.health.mockResolvedValueOnce(health()).mockResolvedValue(failed);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const budget = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => timeout(ms === 24000 ? 30 : ms));
    const logs = jest.spyOn(logger, 'warn');
    try {
      await expect(executeWorkflowDocument(input())).rejects.toMatchObject({
        code: 'WORKFLOW_SANDBOX_NOT_READY',
      });
      expect(client.create).toHaveBeenCalledTimes(1);
      expect(client.execute).not.toHaveBeenCalled();
      expect(client.cancel).toHaveBeenCalledTimes(1);
      expect(logs).toHaveBeenCalledWith(
        '[WorkflowSandboxHealth]',
        expect.objectContaining({
          outcome: 'exhausted',
          stage: 'before-execute',
          jobId: start.jobId,
          probeReason: failed.reason,
          probeCheckedAt: failed.checkedAt,
        }),
      );
      expect(
        await mongoose.models.File.countDocuments({ 'metadata.sandbox.jobId': start.jobId }),
      ).toBe(0);
    } finally {
      budget.mockRestore();
      logs.mockRestore();
    }
  }));

test.each(['permission revoked', 'cancelled', 'image changed', 'isolation failed'] as const)(
  'pre-render check stops on %s without dispatch or delivery',
  async (condition) =>
    tenantStorage.run(identity, async () => {
      const controller = new AbortController();
      let allowed = true;
      const good = health();
      client.health
        .mockResolvedValueOnce(good)
        .mockImplementationOnce(async () => {
          if (condition === 'cancelled') controller.abort();
          if (condition === 'image changed')
            return { ...good, imageId: `sha256:${'d'.repeat(64)}` };
          if (condition === 'isolation failed')
            return { ...good, ready: false, reason: 'SANDBOX_ISOLATION_NOT_READY' };
          return { ...good, ready: false, reason: 'SANDBOX_UNAVAILABLE' };
        })
        .mockImplementationOnce(async () => {
          allowed = false;
          return good;
        });
      try {
        await expect(
          executeWorkflowDocument({
            ...input(),
            signal: controller.signal,
            authorize: async () => {
              if (!allowed) throw new WorkflowError('WORKFLOW_CODE_FORBIDDEN', 403);
            },
          }),
        ).rejects.toMatchObject({
          code: {
            'permission revoked': 'WORKFLOW_CODE_FORBIDDEN',
            cancelled: 'WORKFLOW_CANCELLED',
            'image changed': 'WORKFLOW_PYTHON_IMAGE_CHANGED',
            'isolation failed': 'WORKFLOW_SANDBOX_NOT_READY',
          }[condition],
        });
        expect(client.create).toHaveBeenCalledTimes(1);
        expect(client.execute).not.toHaveBeenCalled();
        expect(client.cancel).toHaveBeenCalledTimes(1);
        expect(
          await mongoose.models.File.countDocuments({ 'metadata.sandbox.jobId': start.jobId }),
        ).toBe(0);
      } finally {
        client.health.mockReset();
      }
    }),
);

(process.env.RATEWEAVE_REAL_DOCUMENTS === 'true' ? test : test.skip)(
  'real word.visual resumes the same created job after a health timeout and delivers one Word/PDF pair',
  async () =>
    tenantStorage.run(identity, async () => {
      const request = {
        user: { id: identity.userId, tenantId: identity.tenantId },
        body: {},
      } as ServerRequest;
      const adapter = createWorkflowBuiltinAdapter({
        allowed: async () => true,
        storage: () => storage,
        open: async () => {
          throw new Error('Unexpected input file');
        },
      });
      const ref = await adapter.prepare(request, {
        source: 'builtin',
        resourceId: 'documents',
        operation: 'word.visual',
      });
      const agent = {
        id: identity.assistantId,
        builtinTools: [ref],
        workflowRequired: false,
      } as Agent;
      const integration = createAgentBuiltinIntegration({
        adapter,
        authorizeAgent: async () => agent,
      });
      const name = 'rate_builtin_documents_word_visual';
      expect(
        (await integration.definitions(request, agent)).some((tool) => tool.name === name),
      ).toBe(true);
      const [tool] = integration.execution(request, agent.id, [name]);
      const transport = SkillExecutorClient.prototype;
      const read = transport.health;
      const created = jest.spyOn(transport, 'create');
      const rendered = jest.spyOn(transport, 'execute');
      const closed = jest.spyOn(transport, 'cancel');
      let interrupted = false;
      const probe = jest.spyOn(transport, 'health').mockImplementation(function (
        this: SkillExecutorClient,
        ...args
      ) {
        if (created.mock.calls.length && !interrupted) {
          interrupted = true;
          return Promise.reject(new Error('SANDBOX_REQUEST_TIMEOUT'));
        }
        return read.apply(this, args);
      });
      try {
        const metadata = { thread_id: randomUUID(), run_id: randomUUID() };
        const id = randomUUID();
        await tool.invoke(
          {
            type: 'tool_call',
            id,
            name,
            args: {
              title: '环境质量状况周快报',
              markdown: '## 一、城市空气质量\n\n开发环境合成数据。',
              format: 'docx+pdf',
              filename: '开发验证.docx',
              delivery: 'final',
            },
          },
          { metadata },
        );
        expect(interrupted).toBe(true);
        expect(probe).toHaveBeenCalledWith(expect.anything(), true);
        expect(created).toHaveBeenCalledTimes(1);
        expect(rendered).toHaveBeenCalledTimes(1);
        expect(closed).toHaveBeenCalledTimes(1);
        const { jobId } = created.mock.calls[0][0];
        expect(rendered.mock.calls[0][0]).toBe(jobId);
        expect(closed.mock.calls[0][0]).toBe(jobId);
        expect(await mongoose.models.File.countDocuments({ 'metadata.sandbox.jobId': jobId })).toBe(
          2,
        );
        const files: PrivateArtifactFile[] = [];
        await collectArtifactAttachments(request, id, metadata, [], (file) => {
          files.push(file);
        });
        expect(files.map((file) => file.filename)).toEqual(['开发验证.docx', '开发验证.pdf']);
        expect((await readFile(files[1].filepath)).subarray(0, 5).toString()).toBe('%PDF-');
        expect(Math.max(...probe.mock.invocationCallOrder)).toBeLessThan(
          rendered.mock.invocationCallOrder[0],
        );
      } finally {
        probe.mockRestore();
        closed.mockRestore();
        rendered.mockRestore();
        created.mockRestore();
      }
    }),
  120000,
);

test('document input failures identify the field and correction instead of prompting trial files', () => {
  const invalid = workflowWordInputSchema.safeParse({
    title: '报告',
    sections: [{ paragraphs: [] }],
    filename: '报告.pdf',
    format: 'docx',
  });
  expect(invalid.success).toBe(false);
  if (invalid.success) throw Error('expected invalid fixture');
  expect(documentInputError(invalid.error).message).toContain('filename');
  expect(documentInputError(invalid.error).message).toContain('docx+pdf');
  expect(
    workflowWordInputSchema.safeParse({
      title: '报告',
      sections: [{ paragraphs: [] }],
      filename: '../报告.pdf',
    }).success,
  ).toBe(false);
});
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
  await rm(directory, { recursive: true, force: true });
});

test('validates generated bytes and creates actual private File records with schema-compatible plain text preview', async () =>
  tenantStorage.run(identity, async () => {
    const request = input();
    const result = await executeWorkflowDocument(request);
    expect(result.artifacts).toHaveLength(2);
    expect(result.result).toMatchObject({
      generated: true,
      validated: true,
      stored: true,
      delivered: false,
    });
    expect(result.files[0].textFormat).toBe('text');
    expect(result.files[0].text).toContain('Fixture 中文报告');
    const persisted = await mongoose.models.File.findOne({
      file_id: result.artifacts[0].file_id,
    }).lean();
    expect(persisted?.tenantId).toBe(identity.tenantId);
    expect(String(persisted?.user)).toBe(identity.userId);
    expect(persisted?.messageId).toBe(identity.messageId);
    expect(await readFile(result.files[0].filepath)).toEqual(docx);
    expect(result.files[0].metadata?.sandbox?.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(client.cancel).toHaveBeenCalledWith(start.jobId, call.binding);
  }));

test('passes structured data as a hashed file and never interpolates hostile content into executable code', async () =>
  tenantStorage.run(identity, async () => {
    const request = input();
    request.inputs.sections[0].paragraphs = ["'); import os; #"];
    await executeWorkflowDocument(request);
    expect(call.code).not.toContain('import os');
    const packet = start.inputs.find((file) => file.path === 'document.json')!;
    const bytes = Buffer.from(packet.bytes, 'base64');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(packet.sha256);
    expect(JSON.parse(bytes.toString()).data.sections[0].paragraphs).toEqual(["'); import os; #"]);
  }));

test('isolates repeated Agent tool calls within one node using their persisted child idempotency keys', async () =>
  tenantStorage.run(identity, async () => {
    const request = input();
    const first = await executeWorkflowDocument({ ...request, idempotencyKey: 'child-tool-1' });
    const firstCall = call.toolCallId;
    const second = await executeWorkflowDocument({ ...request, idempotencyKey: 'child-tool-2' });
    expect(second.files.map((file) => file.file_id)).not.toEqual(
      first.files.map((file) => file.file_id),
    );
    expect(new Set([...first.files, ...second.files].map((file) => file.file_id)).size).toBe(4);
    expect(call.toolCallId).not.toBe(firstCall);
    for (const file of [...first.files, ...second.files]) {
      expect(await readFile(file.filepath)).toHaveLength(file.bytes);
      expect(await storage.find(file.file_id)).toBeTruthy();
    }
  }));

test('refuses inconsistent table data before dispatch', async () => {
  const request = input();
  request.inputs.sections[0].table.rows = [{ city: '武汉' } as never];
  await expect(executeWorkflowDocument(request)).rejects.toMatchObject({
    code: 'WORKFLOW_DOCUMENT_TABLE_INVALID',
  });
  expect(client.create).not.toHaveBeenCalled();
});

test('optional null template uses the existing generator and refuses foreign template files before dispatch', async () =>
  tenantStorage.run(identity, async () => {
    const request = input();
    const generated = await executeWorkflowReport({
      ...request,
      inputs: { ...request.inputs, templateFileId: null },
    });
    expect(generated.files).toHaveLength(2);
    client.create.mockClear();
    await expect(
      executeWorkflowReport({
        ...request,
        inputs: { ...request.inputs, templateFileId: 'foreign-template' },
        authorizeFile: async () => undefined,
        loadFile: async () => ({
          file: {
            file_id: 'foreign-template',
            tenantId: 'other-tenant',
            user: identity.userId,
            type: ARTIFACT_MIMES.docx,
            bytes: docx.length,
            filename: 'template.docx',
            filepath: 'fixture',
          },
          bytes: docx,
        }),
      }),
    ).rejects.toMatchObject({ code: 'WORKFLOW_DOCUMENT_FILE_FORBIDDEN' });
    expect(client.create).not.toHaveBeenCalled();
  }));

test('converts only explicitly authorized owned DOCX bytes and repeats file authorization before artifact commit', async () =>
  tenantStorage.run(identity, async () => {
    const source: PrivateArtifactFile = {
      file_id: 'fixture-source',
      tenantId: identity.tenantId,
      user: identity.userId,
      filename: '原始报告.docx',
      filepath: 'never-used-as-input-path',
      bytes: docx.length,
      type: ARTIFACT_MIMES.docx,
      source: 'local',
      conversationId: identity.conversationId,
      messageId: 'prior-message',
    };
    const authorizeFile = jest.fn(async () => undefined);
    const result = await executeWorkflowDocument({
      ...input(),
      operation: 'pdf.convert',
      inputs: { fileId: source.file_id },
      loadFile: async () => ({ file: source, bytes: docx }),
      authorizeFile,
    });
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0].type).toBe(ARTIFACT_MIMES.pdf);
    expect(authorizeFile.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(start.inputs.some((file) => file.path === 'files/source.docx')).toBe(true);
    await expect(
      executeWorkflowDocument({
        ...input(),
        operation: 'pdf.convert',
        inputs: { fileId: source.file_id },
        loadFile: async () => ({ file: { ...source, user: 'foreign-user' }, bytes: docx }),
        authorizeFile,
      }),
    ).rejects.toMatchObject({ code: 'WORKFLOW_DOCUMENT_FILE_FORBIDDEN' });
  }));

test('reloads preserved original metadata from the actual Mongo File schema for PDF conversion', async () =>
  tenantStorage.run(identity, async () => {
    const originalPath = await storage.save(docx, 'uploaded-original.docx');
    const sourceId = 'uploaded-original-source';
    const original = {
      source: 'local',
      filepath: originalPath,
      bytes: docx.length,
      type: ARTIFACT_MIMES.docx,
      sha256: createHash('sha256').update(docx).digest('hex'),
    };
    await mongoose.models.File.create({
      ...identity,
      user: identity.userId,
      file_id: sourceId,
      filename: '历史上传报告.docx',
      filepath: 'extracted-surrogate-is-not-a-docx',
      source: 'text',
      bytes: 9,
      type: 'text/plain',
      metadata: { original },
    });
    const access = createWorkflowFileAccess({
      req: { user: { id: identity.userId, tenantId: identity.tenantId } } as ServerRequest,
      storage,
      open: async function* (file) {
        yield await readFile(file.filepath);
      },
    });
    const admitted = await access.loadFile(sourceId);
    expect(admitted.file.metadata).toMatchObject({ original });
    expect(admitted.bytes).toEqual(docx);
    const result = await executeWorkflowDocument({
      ...input(),
      operation: 'pdf.convert',
      inputs: { fileId: sourceId },
      ...access,
    });
    expect(result.files).toHaveLength(1);
    expect(start.inputs.find((file) => file.path === 'files/source.docx')?.sha256).toBe(
      original.sha256,
    );
  }));

test('rejects external document relationships and active embedded content before offline conversion', async () => {
  const zip = await JSZip.loadAsync(docx);
  zip.file(
    'word/_rels/document.xml.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="remote" Type="image" TargetMode="External" Target="https://fixture.invalid/private"/></Relationships>',
  );
  await expect(
    validateWorkflowDocumentSource(await zip.generateAsync({ type: 'nodebuffer' })),
  ).rejects.toMatchObject({ code: 'WORKFLOW_DOCUMENT_ACTIVE_CONTENT_REJECTED' });
});

test('refuses image drift and permission revocation without writing File records', async () => {
  client.health.mockResolvedValue({ ...health(), imageId: `sha256:${'c'.repeat(64)}` });
  await expect(executeWorkflowDocument(input())).rejects.toMatchObject({
    code: 'WORKFLOW_PYTHON_IMAGE_CHANGED',
  });
  expect(client.create).not.toHaveBeenCalled();
  client.health.mockResolvedValue(health());
  authorize.mockRejectedValueOnce(new WorkflowError('WORKFLOW_PERMISSION_REVOKED', 403));
  await expect(executeWorkflowDocument(input())).rejects.toMatchObject({
    code: 'WORKFLOW_PERMISSION_REVOKED',
  });
  expect(client.create).not.toHaveBeenCalled();
});

test('rolls back only this attempt private files if the second File persistence fails', async () =>
  tenantStorage.run(identity, async () => {
    const before = await readdir(directory);
    const request = input();
    counter = 0;
    failSecondStore = true;
    await expect(executeWorkflowDocument(request)).rejects.toThrow('ISOLATED_STORE_FAILURE');
    expect((await readdir(directory)).sort()).toEqual(before.sort());
    expect(
      await mongoose.models.File.countDocuments({ 'metadata.sandbox.jobId': start.jobId }),
    ).toBe(0);
  }));

test('lists fixed builtin tools without installation and freezes server versions/image at publication', async () => {
  const tools = createBuiltinWorkflowTools({ canExecute: true, health: health() });
  expect(
    tools.filter((tool) => tool.ref.resourceId === 'documents').map((tool) => tool.ref.operation),
  ).toEqual(['word.generate', 'pdf.convert', 'word.report', 'word.visual']);
  expect(
    tools
      .filter((tool) => tool.ref.resourceId === 'documents')
      .every((tool) => tool.dependency.status === 'READY' && tool.ref.source === 'builtin'),
  ).toBe(true);
  const ref = await prepareBuiltinWorkflowTool(
    { source: 'builtin', resourceId: 'documents', operation: 'word.generate' },
    authorize,
    client,
  );
  expect(ref).toMatchObject({ imageId, version: '1.0.0' });
  await expect(
    executeBuiltinWorkflowTool({ ...ref, digest: 'different' }, input()),
  ).rejects.toMatchObject({ code: 'WORKFLOW_BUILTIN_VERSION_CHANGED' });
  await expect(
    prepareBuiltinWorkflowTool(
      { source: 'skill', resourceId: 'historical', operation: 'unselected' },
      authorize,
      client,
    ),
  ).rejects.toMatchObject({ code: 'WORKFLOW_LEGACY_PLUGIN_REQUIRES_REPAIR' });
});

test('rejects executable or malformed chart specs before sandbox dispatch', async () => {
  await expect(
    executeWorkflowVisualReport({
      ...input(),
      inputs: {
        title: 'fixture',
        markdown: '```ratechart\n{"type":"line","formatter":"callback"}\n```',
      },
    }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_REPORT_CHART_INVALID' });
  expect(client.create).not.toHaveBeenCalled();
});
