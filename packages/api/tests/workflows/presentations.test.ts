import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage } from '@lorehelm/data-schemas';
import type { SandboxCall, SandboxStart } from '../../src/sandbox/contract';
import type { PrivateArtifactFile, PrivateArtifactStorage } from '../../src/artifacts/persist';
import { validateArtifactBytes } from '../../src/artifacts/validate';
import { privateArtifactPreview } from '../../src/artifacts/preview';
import { ARTIFACT_MIMES } from '../../src/artifacts/formats';
import {
  createBuiltinWorkflowTools,
  prepareBuiltinWorkflowTool,
  executeBuiltinWorkflowTool,
} from '../../src/workflows/plugins';
import { workflowPresentationInputSchema } from '../../src/workflows/presentations';
import { sandboxCall } from '../../src/sandbox/contract';
import { presentationFixture } from './presentationFixture';
import { stopFixtureMongo } from '../fixtures/providers';

jest.setTimeout(30000);
let mongo: MongoMemoryServer;
let bytes: Buffer;
const imageId = 'sha256:' + 'a'.repeat(64);
const identity = {
  tenantId: 'pptx-fixture',
  userId: new mongoose.Types.ObjectId().toString(),
  assistantId: 'fixture',
  conversationId: 'conversation',
  messageId: 'message',
};
const health = () => ({
  protocol: 'lorehelm-skill-executor/v1' as const,
  ready: true,
  reason: 'READY',
  profile: 'python-doc-v1' as const,
  isolation: 'gvisor' as const,
  boundary: 'userns-remap' as const,
  imageId,
  checkedAt: new Date().toISOString(),
  dependencies: {
    'lorehelm-controller-pptx': '1',
    'lorehelm-output-formats': 'docx,pdf,xlsx,pptx',
  },
});
const authorize = jest.fn(async () => undefined);
let start: SandboxStart;
const client = {
  configured: () => true,
  health: jest.fn(async () => health()),
  create: jest.fn(async (request: SandboxStart) => {
    start = request;
  }),
  execute: jest.fn(async (_job: string, call: SandboxCall) => ({
    jobId: start.jobId,
    toolCallId: call.toolCallId,
    profile: 'python-doc-v1' as const,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    stdout: JSON.stringify({ generated: true, slides: 2, format: 'pptx', preview: 'text-only' }),
    stderr: '',
    exitCode: 0,
    truncated: false,
    failures: [],
    files: [
      {
        path: 'presentation.pptx',
        bytes: bytes.toString('base64'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
    ],
  })),
  cancel: jest.fn(async () => undefined),
};
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  bytes = await presentationFixture().generateAsync({ type: 'nodebuffer' });
});
beforeEach(() => {
  jest.clearAllMocks();
  client.health.mockResolvedValue(health());
});
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test('old controllers and images remain UNAVAILABLE instead of claiming PPTX export or PDF conversion support', () => {
  for (const dependencies of [
    {},
    { 'lorehelm-controller-pptx': '1' },
    { 'lorehelm-output-formats': 'docx,pdf,xlsx,pptx' },
  ]) {
    const descriptor = createBuiltinWorkflowTools({
      canExecute: true,
      health: { ...health(), dependencies },
    }).find((tool) => tool.ref.resourceId === 'presentations');
    expect(descriptor?.dependency).toEqual({
      status: 'UNAVAILABLE',
      reason: 'WORKFLOW_PRESENTATION_EXPORT_UNAVAILABLE',
    });
  }
});

test('controller protocol admits declared PPTX only with the existing path/output bounds', () => {
  const base = {
    binding: {
      ...identity,
      requestId: 'run',
      installationId: 'workflow',
      packageId: 'fixture',
      version: '1',
      digest: 'a'.repeat(64),
      profile: 'python-doc-v1',
      imageId,
    },
    toolCallId: 'tool',
    code: 'fixed package',
    inputs: [],
    outputs: ['presentation.pptx'],
  };
  expect(sandboxCall.safeParse(base).success).toBe(true);
  expect(sandboxCall.safeParse({ ...base, outputs: ['presentation.pptm'] }).success).toBe(false);
  expect(
    sandboxCall.safeParse({ ...base, outputs: Array(9).fill('presentation.pptx') }).success,
  ).toBe(false);
});

test('validates actual OOXML bytes and previews pages in presentation order rather than ZIP filename order', async () => {
  await expect(
    validateArtifactBytes(bytes, {
      mimeType: ARTIFACT_MIMES.pptx,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }),
  ).resolves.toBeUndefined();
  const preview = await privateArtifactPreview(bytes, 'pptx');
  expect(preview).toContain('Slide 1\n武汉结构化汇报');
  expect(preview).toContain('Slide 2\n范围与证据');
});

test.each(['external', 'missing', 'macro', 'duplicate-id', 'entity', 'svg'])(
  'refuses unsafe PPTX %s content before storage',
  async (variant) => {
    const zip = presentationFixture();
    if (variant === 'external')
      zip.file(
        'ppt/slides/_rels/slide1.xml.rels',
        '<Relationships><Relationship Id="external" Type="image" TargetMode="External" Target="https://fixture.invalid/private"/></Relationships>',
      );
    if (variant === 'missing') zip.remove('ppt/theme/theme1.xml');
    if (variant === 'macro') zip.file('ppt/macros/anything.bin', Buffer.from('never executable'));
    if (variant === 'duplicate-id')
      zip.file(
        'ppt/_rels/presentation.xml.rels',
        '<Relationships><Relationship Id="same" Type="slide" Target="slides/slide1.xml"/><Relationship Id="same" Type="slide" Target="slides/slide2.xml"/></Relationships>',
      );
    if (variant === 'entity')
      zip.file(
        'ppt/slides/slide1.xml',
        '<!DOCTYPE x [<!ENTITY leak SYSTEM "file:///fixture">]><slide/>',
      );
    if (variant === 'svg') zip.file('ppt/media/untrusted.svg', '<svg><script/></svg>');
    const unsafe = await zip.generateAsync({ type: 'nodebuffer' });
    await expect(
      validateArtifactBytes(unsafe, {
        mimeType: ARTIFACT_MIMES.pptx,
        size: unsafe.length,
        sha256: createHash('sha256').update(unsafe).digest('hex'),
      }),
    ).rejects.toThrow();
  },
);

test('strict fixed-layout input rejects arbitrary code and text that exceeds bounded slide capacity', () => {
  const data = { title: 'Fixture', slides: [{ title: '标题', bullets: ['内容'] }] };
  expect(workflowPresentationInputSchema.safeParse({ ...data, code: 'untrusted' }).success).toBe(
    false,
  );
  expect(
    workflowPresentationInputSchema.safeParse({
      ...data,
      slides: [{ title: '标题', bullets: ['汉'.repeat(60)] }],
    }).success,
  ).toBe(false);
});

test('controlled Sandbox protocol reaches real private File and Message schemas with truthful text preview', async () =>
  tenantStorage.run(identity, async () => {
    const stored = new Map<string, Buffer>();
    const storage: PrivateArtifactStorage = {
      find: async (file_id) =>
        (await mongoose.models.File.findOne({
          file_id,
          tenantId: identity.tenantId,
          user: identity.userId,
        }).lean()) as PrivateArtifactFile | undefined,
      save: async (buffer, filename) => {
        const key = '/fixture-private/' + filename;
        stored.set(key, buffer);
        return key;
      },
      create: async (file) =>
        (await mongoose.models.File.create(file)).toObject() as PrivateArtifactFile,
      removeStored: async (file) => {
        stored.delete(file.filepath);
      },
      removeRecord: async (file) => {
        await mongoose.models.File.deleteOne({
          file_id: file.file_id,
          tenantId: identity.tenantId,
          user: identity.userId,
        });
      },
    };
    const ref = await prepareBuiltinWorkflowTool(
      { source: 'builtin', resourceId: 'presentations', operation: 'pptx.generate' },
      authorize,
      client,
    );
    const result = await executeBuiltinWorkflowTool(ref, {
      identity,
      workflowId: 'workflow',
      versionId: 'version',
      runId: 'run',
      nodeId: 'presentation',
      imageId,
      signal: new AbortController().signal,
      authorize,
      storage,
      client,
      inputs: {
        title: '汇报',
        slides: [
          { title: '武汉结构化汇报', bullets: ['内容'] },
          { title: '范围与证据', bullets: ['内容'] },
        ],
      },
    } as Parameters<typeof executeBuiltinWorkflowTool>[1]);
    expect(result.files).toHaveLength(1);
    expect(result.files[0].type).toBe(ARTIFACT_MIMES.pptx);
    expect(result.files[0].textFormat).toBe('text');
    expect(result.files[0].text).toContain('武汉结构化汇报');
    expect(stored.get(result.files[0].filepath)).toEqual(bytes);
    const message = await mongoose.models.Message.create({
      user: identity.userId,
      tenantId: identity.tenantId,
      conversationId: identity.conversationId,
      messageId: identity.messageId,
      sender: 'fixture',
      text: 'controlled fixture',
      isCreatedByUser: false,
      attachments: result.files,
    });
    expect((await mongoose.models.Message.findById(message._id).lean())?.attachments[0].type).toBe(
      ARTIFACT_MIMES.pptx,
    );
    expect(client.cancel).toHaveBeenCalledTimes(1);
  }));
