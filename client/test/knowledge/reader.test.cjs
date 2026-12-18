/* global jest */
const React = require('react');
const { render, screen, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { test, expect, afterEach, beforeEach } = require('@jest/globals');
jest.mock('~/hooks', () => ({ useLocalize: () => (key, options) => options?.defaultValue ?? key }));
jest.mock('pdfjs-dist', () => ({ getDocument: jest.fn() }));
jest.mock('../../src/components/Knowledge/KnowledgeBases/pdf/assets', () => ({
  PdfCMaps: class {},
  PdfFonts: class {},
}));
jest.mock('@lorehelm/client', () => {
  const React = require('react');
  return {
    Button: ({ variant: _variant, size: _size, children, ...props }) =>
      React.createElement('button', props, children),
    Spinner: () => null,
  };
});
const { getDocument } = require('pdfjs-dist');
const Reader = require('../../src/components/Knowledge/KnowledgeBases/pdf/Reader').default;
const file = { arrayBuffer: async () => new ArrayBuffer(32) };
let task;
let documentProxy;
beforeEach(() => {
  documentProxy = {
    numPages: 2,
    getPage: jest.fn(async () => ({
      getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: jest.fn() }),
    })),
  };
  task = { promise: Promise.resolve(documentProxy), destroy: jest.fn(async () => {}) };
  getDocument.mockReturnValue(task);
  global.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      this.callback([{ contentRect: { width: 600 } }]);
    }
    disconnect() {}
  };
  Element.prototype.scrollTo = jest.fn();
});
afterEach(() => cleanup());

test('original PDF pages render on demand with navigation and zoom, and close destroys the worker', async () => {
  const { container, unmount } = render(React.createElement(Reader, { file }));
  await waitFor(() => expect(container.querySelector('canvas').style.visibility).toBe('visible'));
  expect(getDocument.mock.calls[0][0]).toMatchObject({
    isEvalSupported: false,
    enableXfa: false,
    useWorkerFetch: false,
  });
  expect(documentProxy.getPage).toHaveBeenCalledWith(1);
  expect(screen.getByRole('button', { name: '上一页' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await waitFor(() => expect(documentProxy.getPage).toHaveBeenLastCalledWith(2));
  expect(screen.getByRole('button', { name: '下一页' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '放大' }));
  expect(screen.getByText('125%')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '适应宽度' }));
  expect(screen.getByText('100%')).not.toBeNull();
  fireEvent.change(screen.getByRole('spinbutton', { name: '页码' }), { target: { value: '99' } });
  expect(screen.getByRole('spinbutton', { name: '页码' }).value).toBe('2');
  unmount();
  expect(task.destroy).toHaveBeenCalledTimes(1);
});

test('damaged and protected PDFs receive a visible error instead of a blank reader', async () => {
  task.promise = Promise.reject(new Error('InvalidPDFException'));
  render(React.createElement(Reader, { file }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('损坏或受到密码保护'),
  );
  expect(screen.queryByRole('status')).toBeNull();
});
