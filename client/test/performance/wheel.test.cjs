/* global jest, test, expect, afterEach */
const { renderHook, cleanup, act } = require('@testing-library/react');
jest.mock('~/Providers', () => ({
  useMessagesViewContext: () => mockState,
  useAssistantsMapContext: () => ({}),
  useAgentsMapContext: () => ({}),
}));
jest.mock('~/hooks/Chat', () => ({ useGetAddedConvo: () => () => null }));
jest.mock('~/hooks/Agents/useConversationAgent', () => ({ __esModule: true, default: () => ({}) }));
jest.mock('../../src/hooks/Messages/useCopyToClipboard', () => ({
  __esModule: true,
  default: () => () => {},
}));
jest.mock('~/utils', () => ({ logger: { log: () => {} }, resolveMessageAgent: () => null }));
const useMessageHelpers = require('../../src/hooks/Messages/useMessageHelpers').default;
let mockState;
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});
test('wheel bursts reuse one throttle and navigation leaves no delayed scroll cancellation', () => {
  jest.useFakeTimers();
  mockState = { isSubmitting: true, setAbortScroll: jest.fn(), conversation: {} };
  const { result, rerender, unmount } = renderHook(() =>
    useMessageHelpers({ message: { messageId: 'answer', text: '' } }),
  );
  const handler = result.current.handleScroll;
  act(() => {
    for (let index = 0; index < 100; index++) handler();
  });
  expect(mockState.setAbortScroll).toHaveBeenCalledTimes(1);
  rerender();
  expect(result.current.handleScroll).toBe(handler);
  mockState.isSubmitting = false;
  rerender();
  act(() => jest.advanceTimersByTime(1000));
  expect(mockState.setAbortScroll).toHaveBeenCalledTimes(1);
  unmount();
  expect(jest.getTimerCount()).toBe(0);
});
