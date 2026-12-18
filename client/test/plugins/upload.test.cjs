const React = require('react');
const { render, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { afterEach, beforeEach, test, expect } = require('@jest/globals');

const mockUpload = jest.fn();
const mockToast = jest.fn();
jest.mock('@lorehelm/client', () => ({ useToastContext: () => ({ showToast: mockToast }) }));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ refetchQueries: jest.fn() }),
}));
jest.mock('recoil', () => ({ useRecoilValue: () => false, useSetRecoilState: () => jest.fn() }));
jest.mock('~/store', () => ({ __esModule: true, default: {}, ephemeralAgentByConvoId: () => '' }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key) => key }));
jest.mock('~/Providers/ChatContext', () => ({ useChatContext: jest.fn() }));
jest.mock('~/hooks/Files/useSetFilesToDelete', () => ({
  __esModule: true,
  default: () => jest.fn(),
}));
jest.mock('~/hooks/Files/useClientResize', () => ({
  __esModule: true,
  default: () => ({ resizeImageIfNeeded: jest.fn() }),
}));
jest.mock('~/hooks/Files/useDelayedUploadToast', () => ({
  useDelayedUploadToast: () => ({ startUploadTimer: jest.fn(), clearUploadTimer: jest.fn() }),
}));
jest.mock('~/utils', () => ({
  validateFiles: require('../../src/utils/files').validateFiles,
  logger: { log: jest.fn() },
  cachePreview: jest.fn(),
  getCachedPreview: jest.fn(),
  removePreviewEntry: jest.fn(),
}));
jest.mock('~/data-provider', () => ({
  useGetFileConfig: () => ({
    data: require('@lorehelm/data-provider').mergeFileConfig({
      text: {
        supportedMimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      },
    }),
  }),
  useUploadFileMutation: () => ({ mutate: mockUpload }),
}));

const { useFileHandlingNoChatContext } = require('../../src/hooks/Files/useFileHandling');
const FileUpload = require('../../../packages/client/src/components/FileUpload').default;

function Input() {
  const [files, setFiles] = React.useState(new Map());
  const [loading, setFilesLoading] = React.useState(false);
  const { handleFileChange } = useFileHandlingNoChatContext(
    { autoDirectTextAttachments: true },
    {
      files,
      setFiles,
      setFilesLoading,
      conversation: {
        endpoint: 'agents',
        agent_id: 'shared-author-agent',
        conversationId: 'owned-chat',
      },
    },
  );
  return (
    <div>
      <FileUpload handleFileChange={handleFileChange}>Attach</FileUpload>
      <output>
        {loading ? 'loading' : 'idle'}:{files.size}
      </output>
    </div>
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  URL.createObjectURL = jest.fn(() => 'blob:preview');
});
afterEach(cleanup);

test('real file input, validation and upload hook normalize the browser WPS XLSX alias into a context multipart upload', async () => {
  const view = render(<Input />);
  const file = new File(['fixture bytes'], '中文.XLSX', { type: 'application/wps-office.xlsx' });
  const input = view.container.querySelector('input[type=file]');
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(1));
  const body = mockUpload.mock.calls[0][0];
  expect(body.get('file').type).toBe(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  expect(body.get('file').size).toBe(file.size);
  expect(body.get('file').name).toBe(encodeURIComponent(file.name));
  expect(body.get('tool_resource')).toBe('context');
  expect(body.get('message_file')).toBe('true');
  expect(body.get('agent_id')).toBe('shared-author-agent');
  expect(body.get('conversationId')).toBe('owned-chat');
  expect(body.get('userId')).toBeNull();
  expect(input.value).toBe('');
  expect(view.container.querySelector('output').textContent).toBe('loading:1');
});

test('mismatched WPS alias cannot admit macros; rejection leaves no busy state and shows an error', async () => {
  const view = render(<Input />);
  fireEvent.change(view.container.querySelector('input'), {
    target: {
      files: [new File(['fixture'], 'macro.xlsm', { type: 'application/wps-office.xlsx' })],
    },
  });
  await waitFor(() =>
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' })),
  );
  expect(mockUpload).not.toHaveBeenCalled();
  expect(view.container.querySelector('output').textContent).toBe('idle:0');
});

test('cancelling the picker does not leave the composer loading', () => {
  const view = render(<Input />);
  fireEvent.change(view.container.querySelector('input'), { target: { files: [] } });
  expect(mockUpload).not.toHaveBeenCalled();
  expect(view.container.querySelector('output').textContent).toBe('idle:0');
});
