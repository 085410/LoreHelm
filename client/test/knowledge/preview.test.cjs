/* global jest */
const React = require('react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { render, screen, fireEvent, waitFor, cleanup, act } = require('@testing-library/react');
const { test, expect, beforeEach, afterEach } = require('@jest/globals');

jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => options?.defaultValue ?? key,
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'admin-b', tenantId: 'alpha' } }),
}));
jest.mock('~/utils', () => ({ cn: (...classes) => classes.filter(Boolean).join(' ') }));
jest.mock('~/data-provider', () => ({
  useKnowledgeDocumentPreviewQuery: (...args) =>
    require('../../src/data-provider/KnowledgeBases/queries').useKnowledgeDocumentPreviewQuery(
      ...args,
    ),
}));
jest.mock('@lorehelm/data-provider', () => ({
  QueryKeys: { knowledgeBaseDocumentPreview: 'knowledgeBaseDocumentPreview' },
  MutationKeys: {},
  dataService: { previewKnowledgeBaseDocument: jest.fn() },
}));
jest.mock('@lorehelm/client', () => {
  const React = require('react');
  const Dialog = require('@radix-ui/react-dialog');
  return {
    Button: React.forwardRef(({ variant: _variant, size: _size, children, ...props }, ref) =>
      React.createElement('button', { ...props, ref }, children),
    ),
    Spinner: () => React.createElement('span', { 'data-testid': 'spinner' }),
    OGDialog: ({ triggerRef: _triggerRef, children, ...props }) =>
      React.createElement(Dialog.Root, props, children),
    OGDialogClose: Dialog.Close,
    OGDialogTitle: Dialog.Title,
    OGDialogDescription: Dialog.Description,
    OGDialogContent: ({
      showCloseButton: _showClose,
      overlayClassName: _overlay,
      children,
      ...props
    }) =>
      React.createElement(
        Dialog.Portal,
        null,
        React.createElement(Dialog.Overlay),
        React.createElement(Dialog.Content, props, children),
      ),
  };
});

jest.mock('../../src/components/Knowledge/KnowledgeBases/pdf/Reader', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ file }) =>
      React.createElement('div', { 'data-testid': 'pdf-reader', 'data-bytes': file.size }),
  };
});

const { dataService } = require('@lorehelm/data-provider');
const Preview = require('../../src/components/Knowledge/KnowledgeBases/Preview').default;
let client;
function renderPreview() {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
  function Harness() {
    const [open, setOpen] = React.useState(true);
    return open
      ? React.createElement(Preview, {
          scope: 'TENANT_SHARED',
          knowledgeBaseId: 'air',
          document: { id: 'pdf-1', filename: '大气知识库.pdf' },
          triggerRef: React.createRef(),
          onClose: () => setOpen(false),
        })
      : null;
  }
  return render(React.createElement(QueryClientProvider, { client }, React.createElement(Harness)));
}
beforeEach(() => {
  URL.createObjectURL = jest.fn(() => 'blob:pdf-preview');
  URL.revokeObjectURL = jest.fn();
  dataService.previewKnowledgeBaseDocument.mockReset();
});
afterEach(() => {
  cleanup();
  client?.clear();
});

test('the drawer loads original PDF bytes, expands and closes without retaining the blob', async () => {
  let finish;
  dataService.previewKnowledgeBaseDocument.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderPreview();
  expect(screen.getByRole('status').textContent).toContain('正在打开原始 PDF');
  expect(dataService.previewKnowledgeBaseDocument).toHaveBeenCalledWith(
    'TENANT_SHARED',
    'air',
    'pdf-1',
    expect.any(AbortSignal),
  );
  expect(screen.getByRole('dialog').className).toContain('sm:w-[44vw]');
  expect(screen.queryByRole('button', { name: /下载/ })).toBeNull();
  await act(async () => finish(new Blob(['%PDF-1.4 fixture'], { type: 'application/pdf' })));
  await waitFor(() => expect(screen.getByTestId('pdf-reader')).not.toBeNull());
  expect(screen.getByTestId('pdf-reader').getAttribute('data-bytes')).toBe(
    String(new Blob(['%PDF-1.4 fixture']).size),
  );
  fireEvent.click(screen.getByRole('button', { name: '扩大阅读区' }));
  expect(screen.getByRole('dialog').className).toContain('sm:w-[85vw]');
  fireEvent.click(screen.getByRole('button', { name: '恢复侧栏宽度' }));
  fireEvent.click(screen.getByRole('button', { name: '关闭预览' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(client.getQueryCache().getAll()).toHaveLength(0));
});

test('failed authorization displays a helpful error and retry can recover', async () => {
  dataService.previewKnowledgeBaseDocument
    .mockRejectedValueOnce(new Error('403'))
    .mockResolvedValueOnce(new Blob(['%PDF-1.4 fixture'], { type: 'application/pdf' }));
  renderPreview();
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('当前账号没有预览权限'),
  );
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  await waitFor(() => expect(screen.getByTestId('pdf-reader')).not.toBeNull());
  expect(dataService.previewKnowledgeBaseDocument).toHaveBeenCalledTimes(2);
});

test('closing while the PDF is loading aborts the request', async () => {
  dataService.previewKnowledgeBaseDocument.mockImplementation(() => new Promise(() => {}));
  renderPreview();
  const signal = dataService.previewKnowledgeBaseDocument.mock.calls[0][3];
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(signal.aborted).toBe(true);
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});
