import { Readable } from 'node:stream';
import { tenantStorage } from '@lorehelm/data-schemas';
import { FileSources } from '@lorehelm/data-provider';
import type { WorkflowNode } from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import type { WorkflowAttachmentFile } from '../../src/workflows/attachments';
import { createWorkflowAttachments } from '../../src/workflows/attachments';
import { startWorkflowInput } from '../../src/workflows/control';
import {
  assertWorkflowPublishable,
  parseWorkflowDefinition,
  workflowDigest,
} from '../../src/workflows/validation';

const actor = { tenantId: 'controlled-attachment-tenant', userId: 'controlled-user' };
const policy = {
  enabled: true,
  kinds: ['document', 'image'] as Array<'document' | 'image'>,
  maxFiles: 2,
  maxBytes: 1024,
  maxTextChars: 100,
  allowFileOnly: true,
};
const inputNode = (): Extract<WorkflowNode, { type: 'start' }> => ({
  id: 'input',
  type: 'start',
  name: '输入',
  inputs: {},
  config: { fields: [{ name: 'text', type: 'string', required: true }], attachments: policy },
});
const document = (): WorkflowAttachmentFile => ({
  file_id: 'controlled-doc',
  tenantId: actor.tenantId,
  user: actor.userId,
  filename: 'fixture.txt',
  bytes: 300,
  type: 'text/plain',
  source: FileSources.text,
  context: 'message_attachment',
  text: 'CONTROLLED '.repeat(30),
  filepath: 'private-storage-path',
});
const req = {
  user: { id: actor.userId, tenantId: actor.tenantId },
  body: {},
  config: {},
} as ServerRequest;
const scoped = <T>(work: () => Promise<T>) => tenantStorage.run(actor, work);

function adapter(files: WorkflowAttachmentFile[]) {
  return createWorkflowAttachments({
    load: async (_req, ids) => files.filter((file) => ids.includes(file.file_id)),
    open: async () => Readable.from([Buffer.from('controlled-image')]),
  });
}
test('document text comes only from persisted files; configured truncation is explicit and storage paths never enter outputs', async () => {
  const attachments = adapter([document()]);
  const output = await scoped(() =>
    attachments.input(req, inputNode(), {
      text: '',
      files: [{ file_id: 'controlled-doc', text: 'FORGED', filepath: '/etc/passwd' }],
      documents_text: 'FORGED',
    }),
  );
  expect(output.documents_text).toContain('CONTROLLED');
  expect(output.documents_text).toContain('后续内容未提供');
  expect(JSON.stringify(output)).not.toMatch(/FORGED|private-storage-path|\/etc\/passwd/);
  expect(startWorkflowInput(inputNode(), output).text).toBe('');
  expect(() => startWorkflowInput(inputNode(), { text: '', files: [] })).toThrow(
    'WORKFLOW_INPUT_REQUIRED',
  );
});
test.each([
  ['user', { user: 'other-user' }, 'WORKFLOW_ATTACHMENT_FORBIDDEN'],
  ['tenant', { tenantId: 'other-tenant' }, 'WORKFLOW_ATTACHMENT_FORBIDDEN'],
  ['expired', { expiredAt: new Date() }, 'WORKFLOW_ATTACHMENT_FORBIDDEN'],
  ['pending', { status: 'pending' }, 'WORKFLOW_ATTACHMENT_NOT_READY'],
  ['unparsed', { source: FileSources.local }, 'WORKFLOW_ATTACHMENT_TEXT_REQUIRED'],
  ['html preview', { textFormat: 'html' }, 'WORKFLOW_ATTACHMENT_TEXT_REQUIRED'],
  ['oversized', { bytes: 1025 }, 'WORKFLOW_ATTACHMENT_SIZE_LIMIT'],
] as const)('rejects %s before passing content to a model', async (_name, patch, code) => {
  await expect(
    scoped(() =>
      adapter([{ ...document(), ...patch }]).input(req, inputNode(), {
        files: [{ file_id: 'controlled-doc' }],
      }),
    ),
  ).rejects.toThrow(code);
});
test('images stay as references until request time; unauthorized file IDs and disallowed types cannot load bytes', async () => {
  const image = {
    ...document(),
    file_id: 'controlled-image',
    type: 'image/png',
    source: FileSources.local,
    bytes: 16,
    text: undefined,
  };
  const attachments = adapter([image]);
  const output = await scoped(() =>
    attachments.input(req, inputNode(), { files: [{ file_id: image.file_id }] }),
  );
  expect(output.images).toEqual(output.files);
  expect(JSON.stringify(output)).not.toContain('base64');
  const content = await scoped(() => attachments.content(req, output.files, policy));
  expect(content.images[0].image_url.url).toBe(
    'data:image/png;base64,' + Buffer.from('controlled-image').toString('base64'),
  );
  await expect(
    scoped(() => attachments.content(req, [{ file_id: 'not-owned' }], policy)),
  ).rejects.toThrow('WORKFLOW_ATTACHMENT_FORBIDDEN');
  await expect(
    scoped(() => attachments.content(req, output.files, { ...policy, kinds: ['document'] })),
  ).rejects.toThrow('WORKFLOW_ATTACHMENT_TYPE_UNSUPPORTED');
  await expect(scoped(() => attachments.content(req, output.files))).rejects.toThrow(
    'WORKFLOW_ATTACHMENTS_DISABLED',
  );
});
test('duplicate/forged references and too many files are rejected', async () => {
  const attachments = adapter([document()]);
  for (const refs of [
    [{ filepath: '/etc/passwd' }],
    [{ file_id: 'controlled-doc' }, { file_id: 'controlled-doc' }],
    Array.from({ length: 11 }, (_, i) => ({ file_id: String(i) })),
  ])
    await expect(
      scoped(() => attachments.input(req, inputNode(), { files: refs })),
    ).rejects.toThrow('WORKFLOW_ATTACHMENT_');
});
test('old text-only definitions retain identical digest and new attachment options require a real input policy and binding', () => {
  const old = parseWorkflowDefinition({
    schemaVersion: 1,
    nodes: [
      { id: 'input', name: '输入', type: 'start', inputs: {}, config: { fields: [] } },
      {
        id: 'output',
        name: '输出',
        type: 'output',
        inputs: { text: { kind: 'literal', value: 'old' } },
        config: {},
      },
    ],
    edges: [{ source: 'input', target: 'output' }],
  });
  const digest = workflowDigest(old);
  expect(workflowDigest(parseWorkflowDefinition(JSON.parse(JSON.stringify(old))))).toBe(digest);
  expect(old.nodes[0].config).not.toHaveProperty('attachments');
  const graph = parseWorkflowDefinition({
    ...old,
    nodes: [
      old.nodes[0],
      {
        id: 'llm',
        name: 'LLM',
        type: 'llm',
        config: { prompt: 'Read', receiveAttachments: true },
        inputs: {},
      },
      { ...old.nodes[1], inputs: { text: { kind: 'node', nodeId: 'llm', path: 'text' } } },
    ],
    edges: [
      { source: 'input', target: 'llm' },
      { source: 'llm', target: 'output' },
    ],
  });
  expect(() => assertWorkflowPublishable(graph)).toThrow('WORKFLOW_MODEL_FILES_BINDING_REQUIRED');
  graph.nodes[1].inputs.files = { kind: 'node', nodeId: 'input', path: 'files' };
  expect(() => assertWorkflowPublishable(graph)).toThrow('WORKFLOW_ATTACHMENTS_DISABLED');
});
