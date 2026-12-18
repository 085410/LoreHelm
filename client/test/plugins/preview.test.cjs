const React = require('react');
const { render, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { test, expect, beforeEach, afterEach } = require('@jest/globals');
const mockDownload = jest.fn();
const mockPreview = jest.fn();
const mockTrigger = jest.fn();
const mockPdfFile = jest.fn();
jest.mock('recoil', () => ({ useRecoilValue: () => ({ id: 'current-user' }) }));
jest.mock('~/store', () => ({ __esModule: true, default: {} }));
jest.mock('~/Providers', () => ({ useShareContext: () => ({}) }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/utils', () => ({
  cn: (...parts) => parts.filter(Boolean).join(' '),
  logger: { error: jest.fn() },
  sortPagesByRelevance: jest.fn(),
  triggerDownload: (...a) => mockTrigger(...a),
}));
jest.mock('~/utils/artifacts', () => ({ detectArtifactTypeFromFile: () => 'legacy-office-panel' }));
jest.mock('~/data-provider', () => ({
  useFileDownload: () => ({ refetch: mockDownload }),
  useSharedFileDownload: () => ({ refetch: jest.fn() }),
  useFilePreview: () => ({ refetch: mockPreview }),
}));
jest.mock('~/components/Chat/Messages/ui/AnimatedStatusText', () => ({
  __esModule: true,
  default: () => <span>loading</span>,
}));
jest.mock('~/components/Messages/Content/CopyButton', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Knowledge/KnowledgeBases/pdf/Reader', () => ({
  __esModule: true,
  default: ({ file }) => {
    mockPdfFile(file);
    return <canvas aria-label="PDF preview" />;
  },
}));
jest.mock('@lorehelm/client', () => ({
  OGDialog: ({ open, children }) => (open ? <div>{children}</div> : null),
  OGDialogContent: ({ children }) => <div>{children}</div>,
  OGDialogTitle: ({ children }) => <h1>{children}</h1>,
  OGDialogDescription: ({ children }) => <p>{children}</p>,
}));
const Preview = require('../../src/components/Chat/Messages/Content/FilePreviewDialog').default;
const AttachmentCard =
  require('../../src/components/Chat/Messages/Content/FileAttachmentCard').default;
const {
  artifactTypeForAttachment,
  isTextAttachment,
} = require('../../src/components/Chat/Messages/Content/Parts/attachmentTypes');
const sheet = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const props = {
  open: true,
  onOpenChange: jest.fn(),
  fileId: 'owned-file',
  fileName: '中文.xlsx',
  fileType: sheet,
};
beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn();
  mockDownload.mockResolvedValue({ data: 'blob:original' });
  mockPreview.mockResolvedValue({ data: { status: 'ready', text: '格式样本\n样本甲,6,63.00' } });
  URL.revokeObjectURL = jest.fn();
  URL.createObjectURL = jest.fn(() => 'blob:pdf');
});
afterEach(cleanup);

test('context XLSX previews authorized extracted text; download still requests original binary bytes', async () => {
  const view = render(<Preview {...props} fileSource="text" />);
  await waitFor(() =>
    expect(view.container.querySelector('pre')?.textContent).toContain('样本甲,6,63.00'),
  );
  expect(mockPreview).toHaveBeenCalledTimes(1);
  expect(view.getByText('Spreadsheet')).toBeTruthy();
  expect(mockDownload).not.toHaveBeenCalled();
  expect(global.fetch).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: 'com_ui_download 中文.xlsx' }));
  await waitFor(() => expect(mockTrigger).toHaveBeenCalledWith('blob:original', '中文.xlsx'));
});

test.each([
  ['中文.xlsx', sheet],
  ['报告.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
])(
  'saved Office artifact uses authorized text preview, never decodes OOXML as plain XML: %s',
  async (fileName, fileType) => {
    const view = render(
      <Preview {...props} fileName={fileName} fileType={fileType} fileSource="local" />,
    );
    await waitFor(() =>
      expect(view.container.querySelector('pre')?.textContent).toContain('样本甲'),
    );
    expect(view.getByText('com_ui_document_text_preview')).toBeTruthy();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(mockPreview).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  },
);

test('denied or missing extracted preview cannot fall back to decoding private original bytes', async () => {
  mockPreview.mockResolvedValue({ error: new Error('denied') });
  const view = render(<Preview {...props} fileSource="text" />);
  await waitFor(() => expect(view.getByText('com_ui_preview_unavailable')).toBeTruthy());
  expect(mockDownload).not.toHaveBeenCalled();
  expect(global.fetch).not.toHaveBeenCalled();
});

test('a real XML document still previews as escaped text', async () => {
  global.fetch.mockResolvedValue({
    blob: async () => ({ text: async () => '<fixture>安全文本</fixture>' }),
  });
  const view = render(
    <Preview {...props} fileName="fixture.xml" fileType="application/xml" fileSource="local" />,
  );
  await waitFor(() =>
    expect(view.container.querySelector('pre')?.textContent).toBe('<fixture>安全文本</fixture>'),
  );
  expect(view.container.querySelector('fixture')).toBeNull();
  expect(mockPreview).not.toHaveBeenCalled();
});

test('PDF keeps its native preview and original download flow', async () => {
  global.fetch.mockResolvedValue({ blob: async () => new Blob(['%PDF-1.4']) });
  const view = render(
    <Preview {...props} fileName="参考.pdf" fileType="application/pdf" fileSource="text" />,
  );
  await waitFor(() => expect(view.getByLabelText('PDF preview')).toBeTruthy());
  expect(mockPdfFile.mock.calls[0][0].type).toBe('application/pdf');
  expect(mockPreview).not.toHaveBeenCalled();
});

test('delivered private attachment opens the PDF preview and offers a separate download control', async () => {
  global.fetch.mockResolvedValue({ blob: async () => new Blob(['%PDF-1.4']) });
  const download = jest.fn();
  const view = render(
    <AttachmentCard
      file={{
        file_id: 'private-pdf',
        filename: '报告.pdf',
        type: 'application/pdf',
        source: 'local',
      }}
      displayName="报告.pdf"
      onDownload={download}
    />,
  );
  expect(view.container.querySelector('iframe')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'com_ui_preview 报告.pdf', exact: true }));
  await waitFor(() => expect(view.getByLabelText('PDF preview')).toBeTruthy());
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(view.getAllByRole('button', { name: 'com_ui_download 报告.pdf' })[0]);
  expect(download).toHaveBeenCalledTimes(1);
});

test.each([
  ['很长的中文报告文件名_保留完整名称供预览与下载.pdf', 128000, 'PDF · 125.0 KB'],
  ['中文工作簿.xlsx', 0, 'XLSX · 0 B'],
  ['报告.docx', undefined, 'DOCX'],
])(
  'file delivery card keeps the full accessible filename and file metadata: %s',
  (name, bytes, metadata) => {
    const download = jest.fn();
    const view = render(
      <AttachmentCard
        file={{ filename: name, bytes, source: 'local' }}
        displayName={name}
        onDownload={download}
      />,
    );
    expect(view.getByRole('button', { name: `com_ui_preview ${name}` }).title).toBe(name);
    expect(view.getByText(metadata)).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: `com_ui_download ${name}` }));
    expect(download).toHaveBeenCalledTimes(1);
    expect(mockDownload).not.toHaveBeenCalled();
  },
);

test('personal Office preview text routes to the private file card; legacy artifact routing is retained', () => {
  const file = {
    source: 'local',
    filename: '报告.docx',
    text: '纯文本预览',
    metadata: { sandbox: { jobId: 'fixture' } },
  };
  expect(artifactTypeForAttachment(file)).toBeNull();
  expect(isTextAttachment(file)).toBe(false);
  const legacy = { ...file, metadata: {} };
  expect(artifactTypeForAttachment(legacy)).toBe('legacy-office-panel');
  expect(isTextAttachment(legacy)).toBe(true);
});
