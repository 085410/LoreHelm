jest.mock('@langchain/mistralai', () => ({}));
import sharp from 'sharp';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createMethods,
  createModels,
  createDatasetModel,
  tenantStorage,
  runAsSystem,
} from '@lorehelm/data-schemas';
import {
  conversationPdfSnapshot,
  conversationPdfHtml,
  conversationPdfFilename,
  selectedConversationBranch,
} from '../../src/conversations/pdf';
import type { IMessage } from '@lorehelm/data-schemas';
import { stopFixtureMongo } from '../fixtures/providers';

jest.setTimeout(30000);
let mongo: MongoMemoryServer;
let db: ReturnType<typeof createMethods>;
const user = new mongoose.Types.ObjectId().toString(),
  other = new mongoose.Types.ObjectId().toString();
const tenant = 'conversation-pdf-fixture';
const within = <T>(
  fn: () => Promise<T>,
  selectedUser = user,
  selectedTenant = tenant,
): Promise<T> =>
  tenantStorage.run({ userId: selectedUser, tenantId: selectedTenant }, async () => fn());
const root = '00000000-0000-0000-0000-000000000000';
async function fixture() {
  const conversationId = randomUUID();
  await db.saveConvo(
    { userId: user },
    { conversationId, endpoint: 'openAI', title: '中文会话导出' },
  );
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const fields = [
    { messageId: ids[0], parentMessageId: root, isCreatedByUser: true, text: '最早的问题' },
    {
      messageId: ids[1],
      parentMessageId: ids[0],
      isCreatedByUser: false,
      content: [
        { type: 'thinking', think: 'NEVER_EXPORT_REASONING' },
        { type: 'text', text: '选中分支 **回答甲**，PM~2.5~，m^3^。' },
      ],
    },
    {
      messageId: ids[2],
      parentMessageId: ids[0],
      isCreatedByUser: false,
      text: 'NEVER_EXPORT_OTHER_BRANCH',
    },
    { messageId: ids[3], parentMessageId: ids[1], isCreatedByUser: true, text: '选中分支后续问题' },
    {
      messageId: ids[4],
      parentMessageId: ids[3],
      isCreatedByUser: false,
      text: '最终答案\n\n- 第一项\n- 第二项\n\n```js\nconst safe = "<script>";\n```',
    },
  ];
  for (const field of fields)
    await db.saveMessage(
      { userId: user },
      {
        ...field,
        conversationId,
        user,
        endpoint: 'openAI',
        sender: field.isCreatedByUser ? 'User' : 'LoreHelm',
      },
    );
  return { conversationId, ids };
}
beforeAll(async () => {
  process.env.MEILI_HOST = '';
  process.env.MEILI_MASTER_KEY = '';
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    instance: { dbName: 'conversation_pdf_fixture' },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  db = createMethods(mongoose);
}, 30000);
beforeEach(async () =>
  runAsSystem(async () => {
    await mongoose.models.Conversation.deleteMany({});
    await mongoose.models.Message.deleteMany({});
  }),
);
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test('fetches the whole selected branch independent of client cache and excludes thinking and sibling answers', async () =>
  within(async () => {
    const { conversationId, ids } = await fixture();
    const before = await db.getConvo(user, conversationId);
    const { snapshot } = await conversationPdfSnapshot(db, {
      userId: user,
      tenantId: tenant,
      userName: '测试用户',
      conversationId,
      leafId: ids[4],
      isGenerating: async () => false,
    });
    expect(snapshot.messages.map((m) => m.id)).toEqual([ids[0], ids[1], ids[3], ids[4]]);
    const html = await conversationPdfHtml(snapshot, async () => {
      throw new Error('no images expected');
    });
    expect(html).toContain('最早的问题');
    expect(html).toContain('<sub>2.5</sub>');
    expect(html).toContain('<sup>3</sup>');
    expect(html).toContain('测试用户');
    expect(html).not.toContain('NEVER_EXPORT');
    expect(html).toContain('&lt;script&gt;');
    expect((await db.getConvo(user, conversationId))?.updatedAt).toEqual(before?.updatedAt);
    expect((await db.getConversationHistoryUsage(user)).current).toBe(1);
  }));

test('another owner, tenant or conversation leaf cannot be exported', async () => {
  const { conversationId } = await within(fixture);
  await within(
    async () =>
      expect(
        conversationPdfSnapshot(db, {
          userId: other,
          tenantId: tenant,
          conversationId,
          isGenerating: async () => false,
        }),
      ).rejects.toMatchObject({ code: 'EXPORT_NOT_FOUND' }),
    other,
  );
  await within(
    async () =>
      expect(
        conversationPdfSnapshot(db, {
          userId: user,
          tenantId: 'other-tenant',
          conversationId,
          isGenerating: async () => false,
        }),
      ).rejects.toMatchObject({ code: 'EXPORT_NOT_FOUND' }),
    user,
    'other-tenant',
  );
  await within(async () =>
    expect(
      conversationPdfSnapshot(db, {
        userId: user,
        tenantId: tenant,
        conversationId,
        leafId: randomUUID(),
        isGenerating: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'EXPORT_BRANCH_INVALID' }),
  );
});

test('rejects active generation but marks stopped partial answers clearly instead of deleting them', async () =>
  within(async () => {
    const { conversationId, ids } = await fixture();
    await expect(
      conversationPdfSnapshot(db, {
        userId: user,
        tenantId: tenant,
        conversationId,
        isGenerating: async () => true,
      }),
    ).rejects.toMatchObject({ code: 'EXPORT_GENERATING' });
    await db.updateMessage(user, { messageId: ids[4], unfinished: true });
    const { snapshot } = await conversationPdfSnapshot(db, {
      userId: user,
      tenantId: tenant,
      conversationId,
      leafId: ids[4],
      isGenerating: async () => false,
    });
    expect(snapshot.messages.at(-1)?.markdown).toContain('已停止或未完成');
    expect(await db.getConvo(user, conversationId)).not.toBeNull();
  }));

test('requires complete parent chains and rejects cycles', () => {
  const a = { messageId: 'a', parentMessageId: 'b' } as IMessage;
  const b = { messageId: 'b', parentMessageId: 'a' } as IMessage;
  expect(() => selectedConversationBranch([a, b], 'a')).toThrow('异常关联');
  expect(() => selectedConversationBranch([a], 'a')).toThrow('缺少历史消息');
});

test('Markdown scripts and remote image fetches are not passed to the print browser', async () => {
  const snapshot = {
    title: '排版安全测试',
    exportedAt: new Date().toISOString(),
    messages: [
      {
        id: 'safe',
        name: 'LoreHelm',
        time: '',
        markdown: '<script>STEAL</script>\n\n![图片](https://outside.invalid/secret.png)',
        attachments: [{ name: '报告.pdf' }],
      },
    ],
  };
  const image = jest.fn(async () => Buffer.from('owned-image'));
  const html = await conversationPdfHtml(snapshot, image);
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('src="https://outside');
  expect(html).toContain('data:image/png;base64');
  expect(html).toContain('附件本体未嵌入');
  expect(image).toHaveBeenCalledWith('https://outside.invalid/secret.png', undefined);
  expect(conversationPdfFilename('../坏标题\r\n/测试', new Date('2026-11-10'))).not.toMatch(
    /[\r\n/\\]/,
  );
});

test('a malformed business chart fails explicitly instead of silently omitting it', async () => {
  await expect(
    conversationPdfHtml(
      {
        title: '坏图表',
        exportedAt: '',
        messages: [
          {
            id: 'a',
            name: 'LoreHelm',
            time: '',
            markdown: '```ratechart\n{broken}\n```',
            attachments: [],
          },
        ],
      },
      async () => Buffer.alloc(0),
    ),
  ).rejects.toMatchObject({ code: 'EXPORT_CHART_INVALID' });
});

test('prints pollutant labels as regular glyphs with semantic subscripts', async () => {
  const html = await conversationPdfHtml(
    {
      title: 'PM₂.₅ 浓度',
      exportedAt: '',
      messages: [
        {
          id: 'pollutants',
          name: 'LoreHelm',
          time: '',
          markdown: [
            '| PM₂.₅ | PM₁₀ | O₃-8h | NO₂ | SO₂ |',
            '| --- | --- | --- | --- | --- |',
            '| 28 | 38 | 68 | 13 | 6 |',
            '',
            'H~2~O，单位 μg/m³，`NO₂`，字段 sensor_NO2。',
          ].join('\n'),
          attachments: [],
        },
      ],
    },
    async () => Buffer.alloc(0),
  );
  expect(html).toContain('<h1>PM<sub>2.5</sub> 浓度</h1>');
  for (const header of [
    'PM<sub>2.5</sub>',
    'PM<sub>10</sub>',
    'O<sub>3</sub>-8h',
    'NO<sub>2</sub>',
    'SO<sub>2</sub>',
  ]) {
    expect(html).toContain(`<th>${header}</th>`);
  }
  expect(html).toContain('H<sub>2</sub>O');
  expect(html).toContain('μg/m³');
  expect(html).toContain('<code>NO₂</code>');
  expect(html).toContain('sensor_NO2');
});

test('image_file parts and visible quotes are retained without exposing hidden content', async () =>
  within(async () => {
    const { conversationId, ids } = await fixture();
    await db.updateMessage(user, {
      messageId: ids[4],
      quotes: ['已选引用 <安全>'],
      content: [
        { type: 'image_file', image_file: { file_id: 'owned-image-file' } },
        { type: 'text', text: '带图片的回答' },
      ],
    });
    const { snapshot } = await conversationPdfSnapshot(db, {
      userId: user,
      tenantId: tenant,
      conversationId,
      leafId: ids[4],
      isGenerating: async () => false,
    });
    expect(snapshot.messages.at(-1)?.markdown).toContain('已选引用');
    expect(snapshot.messages.at(-1)?.attachments[0]).toMatchObject({
      id: 'owned-image-file',
      image: 'owned-image-file',
    });
    const image = jest.fn(async () => Buffer.from('owned-image'));
    expect(await conversationPdfHtml(snapshot, image)).toContain('data:image/png;base64');
    expect(image).toHaveBeenCalledWith('owned-image-file', 'owned-image-file');
  }));

test('concurrent edits during snapshot loading reject rather than producing mixed content', async () =>
  within(async () => {
    const { conversationId, ids } = await fixture();
    let reads = 0;
    const dbDuringEdit = {
      ...db,
      getMessages: async (...args: Parameters<typeof db.getMessages>) => {
        if (++reads === 2)
          await db.updateMessage(user, { messageId: ids[4], text: 'changed while exporting' });
        return db.getMessages(...args);
      },
    };
    await expect(
      conversationPdfSnapshot(dbDuringEdit, {
        userId: user,
        tenantId: tenant,
        conversationId,
        isGenerating: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'EXPORT_SNAPSHOT_CHANGED' });
    expect(await db.getConvo(user, conversationId)).not.toBeNull();
  }));

test('embedded message image bytes are normalized without any network reader', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#3b82f6' } })
    .png()
    .toBuffer();
  const read = jest.fn(async () => {
    throw new Error('network must not be used');
  });
  const html = await conversationPdfHtml(
    {
      title: '内嵌图片',
      exportedAt: '',
      messages: [
        {
          id: 'image',
          name: 'User',
          time: '',
          markdown: `![内嵌图片](data:image/png;base64,${png.toString('base64')})`,
          attachments: [],
        },
      ],
    },
    read,
  );
  expect(html).toContain('src="data:image/png;base64');
  expect(read).not.toHaveBeenCalled();
});

test('loads every persisted result-table page; expired datasets fail explicitly', async () =>
  within(async () => {
    const { conversationId, ids } = await fixture();
    const id = randomUUID();
    const rows = Array.from({ length: 208 }, (_, i) => [
      i + 1,
      i === 207 ? '<img src="https://invalid.test/x"> last-table-row' : 'fixture',
    ]);
    const dataset = await createDatasetModel(mongoose).create({
      tenantId: tenant,
      user,
      conversationId,
      messageId: ids[4],
      id,
      title: '保存的查询明细',
      columns: ['序号', '原文 | 字段'],
      rowCount: rows.length,
      rows,
    });
    await db.updateMessage(user, {
      messageId: ids[4],
      metadata: { resultTables: [{ id, title: '保存的查询明细', rowCount: rows.length }] },
    });
    const options = {
      userId: user,
      tenantId: tenant,
      conversationId,
      leafId: ids[4],
      isGenerating: async () => false,
    };
    const { snapshot } = await conversationPdfSnapshot(db, options);
    expect(snapshot.messages.at(-1)?.markdown).toContain('|208|');
    const read = jest.fn(async () => {
      throw new Error('no external data image');
    });
    const html = await conversationPdfHtml(snapshot, read);
    expect(html).toContain('last-table-row');
    expect(read).not.toHaveBeenCalled();
    await createDatasetModel(mongoose).updateOne(
      { _id: dataset._id },
      { $set: { expiredAt: new Date('2020-01-01') } },
    );
    await expect(conversationPdfSnapshot(db, options)).rejects.toMatchObject({
      code: 'EXPORT_TABLE_UNAVAILABLE',
    });
  }));
