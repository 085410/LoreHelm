import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { FileContext } from '@lorehelm/data-provider';

type File = {
  file_id: string;
  filename: string;
  filepath: string;
  type: string;
  width: number;
  height: number;
  messageId?: string;
  conversationId?: string;
  toolCallId?: string;
};
type Image = { type: 'image_url'; image_url: { url: string } };
type Metadata = { run_id: string; thread_id: string; provider: string };
type Request = {
  user: { id: string; tenantId: string };
  body: { conversationId: string };
  config: object;
};
type Response = { headersSent: boolean; writableEnded: boolean; write: jest.Mock };
type ToolEndData = {
  output: {
    name: string;
    tool_call_id: string;
    content: string;
    artifact: { cloudImages?: Image[]; content?: Image[]; file_ids?: string[] };
  };
};
type CallbackOptions = {
  req: Request;
  res: Response;
  artifactPromises: Array<Promise<File | null>>;
  streamId?: string;
  tracker?: { nextSequence: jest.Mock };
};
type Callback = (data: ToolEndData, metadata: Metadata) => Promise<void>;
type CallbackModule = {
  createToolEndCallback: (options: CallbackOptions) => Callback;
  createResponsesToolEndCallback: (options: CallbackOptions) => Callback;
};

const callbackSource = readFileSync(
  resolve(__dirname, '../../../../api/server/controllers/agents/callbacks.js'),
  'utf8',
);
const image: Image = { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture' } };
const file: File = {
  file_id: 'saved-image-id',
  filename: 'mcp-image-1',
  filepath: '/images/tenant-a/alice/saved-image.png',
  type: 'image/png',
  width: 300,
  height: 200,
};
const metadata: Metadata = {
  run_id: 'assistant-message',
  thread_id: 'owner-conversation',
  provider: 'fixture-provider',
};
const payload = (images: Image[] = [image]): ToolEndData => ({
  output: {
    name: 'cloud_fixture',
    tool_call_id: 'cloud-image-call',
    content: 'Image generated; native attachment processing.',
    artifact: { cloudImages: images, file_ids: ['saved-image-id'] },
  },
});

function bridge(mode: 'chat' | 'responses') {
  const saveBase64Image = jest.fn<Promise<File>, [string, object]>(async () => ({ ...file }));
  const recordCloudMediaPersistence = jest.fn();
  const emitChunk = jest.fn();
  const writeAttachmentEvent = jest.fn();
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const module = { exports: {} };
  const boundaries: Record<string, object> = {
    nanoid: { nanoid: () => 'fixture-id' },
    '@lorehelm/data-schemas': { logger },
    '@lorehelm/data-provider': jest.requireActual('@lorehelm/data-provider'),
    '@librechat/agents': {},
    '@lorehelm/api': {
      collectArtifactAttachments: async () => undefined,
      recordCloudMediaPersistence,
      GenerationJobManager: { emitChunk },
      writeAttachmentEvent,
    },
    '~/server/services/Files/Citations': {},
    '~/server/services/Files/Code/process': {},
    '~/server/services/Files/process': { saveBase64Image },
  };
  runInNewContext(callbackSource, {
    module,
    require: (name: string) => {
      if (!boundaries[name]) throw new Error(`Unexpected callback boundary: ${name}`);
      return boundaries[name];
    },
  });
  const callbacks = module.exports as CallbackModule;
  const req: Request = {
    user: { id: 'alice', tenantId: 'tenant-a' },
    body: { conversationId: metadata.thread_id },
    config: {},
  };
  const res: Response = { headersSent: true, writableEnded: false, write: jest.fn() };
  const artifactPromises: Array<Promise<File | null>> = [];
  const tracker = { nextSequence: jest.fn(() => 7) };
  const callback =
    mode === 'chat'
      ? callbacks.createToolEndCallback({ req, res, artifactPromises })
      : callbacks.createResponsesToolEndCallback({ req, res, tracker, artifactPromises });
  return {
    req,
    res,
    tracker,
    callback,
    artifactPromises,
    saveBase64Image,
    recordCloudMediaPersistence,
    emitChunk,
    writeAttachmentEvent,
    logger,
  };
}

describe.each(['chat', 'responses'] as const)('%s native image persistence bridge', (mode) => {
  test('stores cloudImages with the executing request and emits its own attachment protocol', async () => {
    const fixture = bridge(mode);
    const data = payload();
    await fixture.callback(data, metadata);
    expect(fixture.saveBase64Image).toHaveBeenCalledTimes(1);
    expect(fixture.saveBase64Image).toHaveBeenCalledWith(image.image_url.url, {
      req: fixture.req,
      file_id: 'saved-image-id',
      filename: 'mcp-image-1',
      endpoint: metadata.provider,
      context: FileContext.image_generation,
    });
    expect(fixture.artifactPromises).toHaveLength(1);
    const [saved] = await Promise.all(fixture.artifactPromises);
    expect(saved).toMatchObject({ ...file, toolCallId: 'cloud-image-call' });
    expect(fixture.recordCloudMediaPersistence).toHaveBeenCalledWith(
      fixture.req.body,
      'cloud_fixture',
      'cloud-image-call',
      1,
      0,
    );
    if (mode === 'chat') {
      expect(saved).toMatchObject({
        messageId: metadata.run_id,
        conversationId: metadata.thread_id,
      });
      expect(fixture.res.write).toHaveBeenCalledWith(
        `event: attachment\ndata: ${JSON.stringify(saved)}\n\n`,
      );
      expect(fixture.writeAttachmentEvent).not.toHaveBeenCalled();
    } else {
      expect(fixture.tracker.nextSequence).toHaveBeenCalledTimes(1);
      expect(fixture.writeAttachmentEvent).toHaveBeenCalledWith(
        fixture.res,
        7,
        {
          file_id: file.file_id,
          filename: file.filename,
          type: file.type,
          url: file.filepath,
          width: file.width,
          height: file.height,
          tool_call_id: 'cloud-image-call',
        },
        { messageId: metadata.run_id, conversationId: metadata.thread_id },
      );
      expect(fixture.res.write).not.toHaveBeenCalled();
    }
    expect(JSON.stringify(saved)).not.toContain('data:image');
  });

  test('awaits attachment persistence before reporting that the image was saved', async () => {
    const fixture = bridge(mode);
    let release!: (saved: File) => void;
    fixture.saveBase64Image.mockImplementationOnce(
      () =>
        new Promise<File>((resolve) => {
          release = resolve;
        }),
    );
    let completed = false;
    const pending = fixture.callback(payload(), metadata).then(() => {
      completed = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fixture.saveBase64Image).toHaveBeenCalledTimes(1);
    expect(fixture.artifactPromises).toHaveLength(1);
    expect(completed).toBe(false);
    expect(fixture.recordCloudMediaPersistence).not.toHaveBeenCalled();
    release({ ...file });
    await pending;
    expect(completed).toBe(true);
    expect(fixture.recordCloudMediaPersistence).toHaveBeenCalledWith(
      fixture.req.body,
      'cloud_fixture',
      'cloud-image-call',
      1,
      0,
    );
  });

  test('a storage failure stays an attachment failure and produces no fabricated file event', async () => {
    const fixture = bridge(mode);
    fixture.saveBase64Image.mockRejectedValueOnce(new Error('Fixture storage unavailable'));
    await expect(fixture.callback(payload(), metadata)).resolves.toBeUndefined();
    expect(await Promise.all(fixture.artifactPromises)).toEqual([null]);
    expect(fixture.recordCloudMediaPersistence).toHaveBeenCalledWith(
      fixture.req.body,
      'cloud_fixture',
      'cloud-image-call',
      0,
      1,
    );
    expect(fixture.res.write).not.toHaveBeenCalled();
    expect(fixture.writeAttachmentEvent).not.toHaveBeenCalled();
    expect(fixture.emitChunk).not.toHaveBeenCalled();
    expect(fixture.saveBase64Image).toHaveBeenCalledTimes(1);
  });

  test('mixed results count only this tool invocation and retain each successful attachment', async () => {
    const fixture = bridge(mode);
    const priorFile = { ...file, file_id: 'previous-tool-file' };
    fixture.artifactPromises.push(Promise.resolve(priorFile));
    fixture.saveBase64Image
      .mockResolvedValueOnce({ ...file })
      .mockRejectedValueOnce(new Error('Second image storage failed'));
    await fixture.callback(payload([image, image]), metadata);
    const saved = await Promise.all(fixture.artifactPromises);
    expect(saved).toEqual([
      priorFile,
      expect.objectContaining({ ...file, toolCallId: 'cloud-image-call' }),
      null,
    ]);
    expect(fixture.recordCloudMediaPersistence).toHaveBeenCalledWith(
      fixture.req.body,
      'cloud_fixture',
      'cloud-image-call',
      1,
      1,
    );
    expect(
      mode === 'chat' ? fixture.res.write : fixture.writeAttachmentEvent,
    ).toHaveBeenCalledTimes(1);
  });

  test('a closed stream preserves the saved attachment without attempting a late SSE write', async () => {
    const fixture = bridge(mode);
    fixture.res.writableEnded = true;
    fixture.res.write.mockImplementation(() => {
      throw new Error('ERR_STREAM_WRITE_AFTER_END');
    });
    await fixture.callback(payload(), metadata);
    expect(await Promise.all(fixture.artifactPromises)).toEqual([
      expect.objectContaining({ ...file, toolCallId: 'cloud-image-call' }),
    ]);
    expect(fixture.res.write).not.toHaveBeenCalled();
    expect(fixture.writeAttachmentEvent).not.toHaveBeenCalled();
    expect(fixture.recordCloudMediaPersistence).toHaveBeenCalledWith(
      fixture.req.body,
      'cloud_fixture',
      'cloud-image-call',
      1,
      0,
    );
  });

  test('existing artifact.content image handling remains available without cloud persistence accounting', async () => {
    const fixture = bridge(mode);
    const data = payload();
    data.output.artifact = { content: [image] };
    await fixture.callback(data, metadata);
    await Promise.all(fixture.artifactPromises);
    expect(fixture.saveBase64Image).toHaveBeenCalledWith(
      image.image_url.url,
      expect.objectContaining({
        req: fixture.req,
        filename: 'cloud_fixture_img_fixture-id',
      }),
    );
    expect(fixture.recordCloudMediaPersistence).not.toHaveBeenCalled();
  });
});
