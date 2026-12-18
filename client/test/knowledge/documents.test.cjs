/* global jest */
const React = require('react');
const { render, cleanup, screen, fireEvent, waitFor, act } = require('@testing-library/react');
const { afterEach, describe, test, expect } = require('@jest/globals');
let mockCount = 8;
let mockNonPdf = false;
const mockUpload = jest.fn(async () => ({}));
const mockMutation = { mutateAsync: mockUpload, isLoading: false };
let mockCatalogs = [];
const mockSync = jest.fn(async () => ({ status: 'SYNCING' }));
const mockBase = {
  id: 'fixture-base',
  name: 'Fixture',
  scope: 'PERSONAL',
  status: 'READY',
  canManage: true,
  canUse: true,
  documentCount: 1,
  chunkSize: 1000,
  chunkOverlap: 100,
  embeddingProfileId: 'embedding',
  processingSettings: {
    enhancedParsing: true,
    enhancedRetrieval: true,
    knowledgeTokenLimit: 12000,
    autoSummary: true,
    summaryModel: 'retired',
  },
};

jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) =>
    options?.defaultValue?.replace(/\{\{(\w+)\}\}/g, (_match, name) => options[name] ?? '') ?? key,
}));
jest.mock('react-router-dom', () => ({
  useParams: () => ({ knowledgeBaseId: 'fixture-base' }),
  useNavigate: () => jest.fn(),
}));
jest.mock(
  '~/data-provider',
  () =>
    new Proxy(
      {},
      {
        get: (_target, name) => {
          if (name === '__esModule') return false;
          if (/Summary/.test(name)) throw new Error('Retired summary hook was accessed');
          if (name === 'useKnowledgeCatalogsQuery')
            return () => ({ data: mockCatalogs, refetch: jest.fn() });
          if (name === 'useSyncPlatformKnowledgeMaterializationMutation')
            return () => ({ mutateAsync: mockSync });
          if (name === 'useKnowledgeProcessing')
            return () => ({ settings: mockMutation, general: mockMutation });
          if (/DocumentsQuery/.test(name))
            return () => ({
              data: Array.from({ length: mockCount }, (_, index) => ({
                id: `document-${index}`,
                filename: mockNonPdf && index === 0 ? 'notes.txt' : `${index}.pdf`,
                type: mockNonPdf && index === 0 ? 'text/plain' : 'application/pdf',
                status: 'READY',
                chunkCount: 2,
                indexedAt: null,
                summary: { text: 'Historical summary must not render' },
              })),
            });
          if (/KnowledgeBaseQuery/.test(name)) return () => ({ data: mockBase });
          if (/Query$/.test(name)) return () => ({ data: [], refetch: jest.fn() });
          return () => mockMutation;
        },
      },
    ),
);
jest.mock('@lorehelm/client', () => {
  const React = require('react');
  const { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } =
    jest.requireActual('@lorehelm/client');
  return {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
    Button: ({ children, variant: _variant, size: _size, ...props }) =>
      React.createElement('button', props, children),
    Input: (props) => React.createElement('input', props),
    FileIcon: () => null,
    Spinner: () => null,
    useMediaQuery: () => false,
    useToastContext: () => ({ showToast: jest.fn() }),
    OGDialog: ({ open, children }) => (open ? children : null),
    OGDialogTemplate: () => null,
  };
});
jest.mock('~/utils/files', () => ({ getFileType: () => 'pdf' }));
jest.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => children,
}));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('~/components/ui/ManagedResourceDeleteDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/ui/EnableSwitch', () => ({
  __esModule: true,
  default: ({ checked, onCheckedChange, ...props }) =>
    React.createElement('input', {
      type: 'checkbox',
      checked,
      onChange: (event) => onCheckedChange(event.target.checked),
      ...props,
    }),
}));
jest.mock('../../src/components/Knowledge/KnowledgeBases/Status', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../../src/components/Knowledge/KnowledgeBases/Indexing', () => ({
  __esModule: true,
  default: () => null,
  KnowledgeParserMode: () => null,
}));
jest.mock('../../src/components/Knowledge/KnowledgeBases/Preview', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ document, scope, onClose }) =>
      React.createElement(
        'div',
        { role: 'dialog', 'data-scope': scope },
        document.filename,
        React.createElement('button', { onClick: onClose }, '关闭预览'),
      ),
  };
});
const Detail = require('../../src/components/Knowledge/KnowledgeBases/Detail').default;
const {
  DOCUMENT_COUNT_WARNING_THRESHOLD,
} = require('../../src/components/Knowledge/KnowledgeBases/Warning');

test.each([
  [{}, 'PERSONAL'],
  [{ shared: true }, 'TENANT_SHARED'],
  [{ platform: true }, 'PLATFORM_MANAGED'],
])(
  'PDF browsing opens the matching scoped document and non-PDF files show a dash (%s)',
  (props, scope) => {
    mockNonPdf = true;
    const { container } = render(React.createElement(Detail, props));
    expect(screen.getByText('预览')).not.toBeNull();
    const rows = container.querySelectorAll('tbody tr');
    expect(rows[0].querySelectorAll('td')[2].textContent).toBe('—');
    expect(screen.queryByRole('button', { name: '预览 notes.txt' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '预览 1.pdf' }));
    expect(screen.getByRole('dialog').getAttribute('data-scope')).toBe(scope);
    expect(screen.getByRole('dialog').textContent).toContain('1.pdf');
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  },
);

afterEach(() => {
  cleanup();
  mockUpload.mockClear();
  mockSync.mockReset();
  mockCatalogs = [];
  mockNonPdf = false;
  mockBase.canManage = true;
});

function platformCatalog(status, overrides = {}) {
  return [
    {
      id: 'catalog-air',
      platformKnowledgeBaseId: mockBase.id,
      version: 2,
      materializations: [
        {
          tenantId: 'customer',
          tenantName: '湖北客户',
          currentVersion: 1,
          targetVersion: 2,
          status,
          ...overrides,
        },
      ],
    },
  ];
}

describe('platform knowledge synchronization', () => {
  test('shows synchronizing instead of unsynced, disables repeat requests, and restores the button on completion', () => {
    mockCatalogs = platformCatalog('SYNCING');
    const view = render(React.createElement(Detail, { platform: true }));
    expect(screen.getByText('同步中')).toBeTruthy();
    expect(screen.queryByText('com_ui_kb_platform_unsynced')).toBeNull();
    expect(screen.getByRole('button', { name: /湖北客户.*manual_sync/ }).disabled).toBe(true);
    mockCatalogs = platformCatalog('SYNCED', { currentVersion: 2 });
    view.rerender(React.createElement(Detail, { platform: true }));
    expect(screen.getByRole('button', { name: /湖北客户.*manual_sync/ }).disabled).toBe(false);
    expect(screen.getByText('com_ui_kb_platform_synced')).toBeTruthy();
  });

  test('shows immediate pending feedback while the sync request is being accepted', async () => {
    mockCatalogs = platformCatalog('IDLE');
    let finish;
    mockSync.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(React.createElement(Detail, { platform: true }));
    fireEvent.click(screen.getByRole('button', { name: /湖北客户.*manual_sync/ }));
    expect(screen.getByText('同步中')).toBeTruthy();
    expect(mockSync).toHaveBeenCalledWith({ catalogId: 'catalog-air', tenantId: 'customer' });
    mockCatalogs = platformCatalog('SYNCING');
    await act(async () => finish({ status: 'SYNCING' }));
    expect(screen.getByText('同步中')).toBeTruthy();
  });

  test('shows the actual failure stage, error code, versions, and useful retry guidance', () => {
    mockCatalogs = platformCatalog('FAILED', {
      errorCode: 'EMBEDDING_QUOTA_EXHAUSTED',
      failedStage: 'EMBEDDING',
    });
    const { container } = render(React.createElement(Detail, { platform: true }));
    expect(screen.getByRole('alert').textContent).toContain('失败阶段：生成向量');
    expect(screen.getByRole('alert').textContent).toContain('EMBEDDING_QUOTA_EXHAUSTED');
    expect(screen.getByRole('alert').textContent).toContain('恢复额度后重试');
    expect(screen.getByText('租户当前版本 v1，目标版本 v2')).toBeTruthy();
    expect(container.querySelector('details[open]')).toBeTruthy();
    expect(screen.getByRole('button', { name: /湖北客户.*manual_sync/ }).disabled).toBe(false);
  });
});
describe('Knowledge management without summaries', () => {
  test('eight documents have no warning and no retired columns, drawer, toggle or model selector', () => {
    mockCount = 8;
    const { container } = render(React.createElement(Detail));
    expect(DOCUMENT_COUNT_WARNING_THRESHOLD).toBe(8);
    expect(screen.queryByText('com_ui_kb_document_count_warning')).toBeNull();
    for (const key of [
      'com_ui_kb_summary_column',
      'com_ui_kb_view_summary',
      'com_ui_kb_auto_summary',
      'com_ui_kb_summary_model',
    ])
      expect(screen.queryByText(key)).toBeNull();
    expect(container.querySelectorAll('thead th')).toHaveLength(6);
    expect(container.textContent).not.toContain('Historical summary');
    expect(container.querySelector('#kb-auto-summary-label')).toBeNull();
    expect(container.querySelector('[data-testid="knowledge-summary-drawer"]')).toBeNull();
    expect(screen.getByText('com_ui_kb_enhanced_parsing')).not.toBeNull();
    expect(screen.getByText('com_ui_kb_enhanced_retrieval')).not.toBeNull();
  });
  test('the ninth document shows a soft warning and upload still invokes the upload mutation', async () => {
    mockCount = 9;
    const { container } = render(React.createElement(Detail));
    expect(screen.getByText('com_ui_kb_document_count_warning').getAttribute('role')).toBe(
      'status',
    );
    expect(screen.getByText('com_ui_kb_upload').closest('button').disabled).toBe(false);
    const file = new File(['fixture'], 'new.txt', { type: 'text/plain' });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
  });
});

test('enterprise runtime access does not offer original PDF preview to a non-manager', () => {
  mockBase.canManage = false;
  render(React.createElement(Detail, { shared: true }));
  expect(screen.queryByRole('button', { name: /^预览 / })).toBeNull();
  expect(screen.getAllByLabelText('需要知识库管理权限').length).toBeGreaterThan(0);
});
