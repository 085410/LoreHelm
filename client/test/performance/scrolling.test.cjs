const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, fireEvent, act, cleanup, screen } = require('@testing-library/react');
const { RecoilRoot } = require('recoil');

jestApi.mock('@lorehelm/data-provider', () => ({ Constants: { NEW_CONVO: 'new' } }));
jestApi.mock('~/store', () => ({
  __esModule: true,
  default: { autoScroll: require('recoil').atom({ key: 'test-auto-scroll', default: false }) },
}));
jestApi.mock('~/Providers', () => ({
  useMessagesConversation: () => ({ conversationId: mockConversationId, conversation: {} }),
  useMessagesSubmission: () => submissionState,
}));

const useMessageScrolling = require('../../src/hooks/Messages/useMessageScrolling').default;
let observers;
let submissionState;
let scrollIntoView;
let originalScrollTo;
let originalScrollIntoView;
let mockConversationId;

function Harness({ messages = [], configureContainer }) {
  const scrolling = useMessageScrolling(messages);
  return (
    <div data-testid="outer">
      <div
        data-testid="scroll"
        className="scrollbar-gutter-stable"
        ref={
          configureContainer
            ? (element) => {
                scrolling.scrollableRef.current = element;
                if (element) configureContainer(element);
              }
            : scrolling.scrollableRef
        }
        onScroll={scrolling.debouncedHandleScroll}
      >
        <div ref={scrolling.contentRef}>
          <div ref={scrolling.messagesEndRef} />
        </div>
      </div>
      {scrolling.showScrollButton && (
        <button onClick={scrolling.handleSmoothToRef}>Scroll to bottom</button>
      )}
    </div>
  );
}

beforeEach(() => {
  jestApi.useFakeTimers();
  observers = [];
  mockConversationId = 'conversation';
  submissionState = { isSubmitting: false, abortScroll: false, setAbortScroll: jestApi.fn() };
  originalScrollTo = HTMLElement.prototype.scrollTo;
  originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollTo = jestApi.fn(function ({ top }) {
    this.scrollTop = top;
  });
  scrollIntoView = jestApi.fn();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  global.IntersectionObserver = jestApi.fn(function (callback) {
    this.observe = jestApi.fn();
    this.disconnect = jestApi.fn();
    this.callback = callback;
    observers.push(this);
  });
  global.ResizeObserver = jestApi.fn(function () {
    this.observe = jestApi.fn();
    this.disconnect = jestApi.fn();
  });
});

afterEach(() => {
  cleanup();
  jestApi.useRealTimers();
  delete global.IntersectionObserver;
  delete global.ResizeObserver;
  HTMLElement.prototype.scrollTo = originalScrollTo;
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

test('repeated scrolling keeps one observer and releases it on unmount', () => {
  const view = render(
    <RecoilRoot>
      <Harness />
    </RecoilRoot>,
  );
  const container = screen.getByTestId('scroll');
  Object.defineProperties(container, {
    scrollHeight: { value: 2000 },
    clientHeight: { value: 500 },
  });
  for (let i = 0; i < 100; i++) {
    container.scrollTop = i * 5;
    fireEvent.scroll(container);
  }
  expect(IntersectionObserver).toHaveBeenCalledTimes(1);
  act(() => jestApi.advanceTimersByTime(150));
  expect(screen.getByRole('button')).toBeTruthy();
  container.scrollTop = 1500;
  fireEvent.scroll(container);
  act(() => jestApi.advanceTimersByTime(150));
  expect(screen.queryByRole('button')).toBeNull();
  view.unmount();
  expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
  expect(jestApi.getTimerCount()).toBe(0);
});

test('the persistent observer still updates bottom visibility after content changes', () => {
  render(
    <RecoilRoot>
      <Harness />
    </RecoilRoot>,
  );
  act(() => observers[0].callback([{ isIntersecting: false }]));
  act(() => jestApi.advanceTimersByTime(150));
  expect(screen.getByRole('button')).toBeTruthy();
  act(() => observers[0].callback([{ isIntersecting: true }]));
  act(() => jestApi.advanceTimersByTime(150));
  expect(screen.queryByRole('button')).toBeNull();
  expect(IntersectionObserver).toHaveBeenCalledTimes(1);
});

test.each(['normal chat', 'assistant chat'])(
  '%s follows streamed content and audit updates inside the message list only',
  () => {
    const renderTurn = (messages) => (
      <RecoilRoot>
        <Harness messages={messages} />
      </RecoilRoot>
    );
    const view = render(renderTurn([]));
    const container = screen.getByTestId('scroll');
    const outer = screen.getByTestId('outer');
    let contentHeight = 2000;
    Object.defineProperties(container, {
      scrollHeight: { get: () => contentHeight },
      clientHeight: { value: 500 },
    });
    outer.scrollTop = 80;
    submissionState.isSubmitting = true;
    view.rerender(renderTurn([{ text: 'question' }]));
    expect(container.scrollTop).toBe(1500);
    act(() => jestApi.advanceTimersByTime(500));
    contentHeight = 2400;
    view.rerender(renderTurn([{ text: 'question' }, { metadata: { executionTrace: {} } }]));
    act(() => jestApi.advanceTimersByTime(150));
    expect(container.scrollTop).toBe(1900);
    expect(outer.scrollTop).toBe(80);
    expect(scrollIntoView).not.toHaveBeenCalled();
    view.unmount();
    expect(jestApi.getTimerCount()).toBe(0);
  },
);

test('manual scrolling cancels a queued follow before the next stream or audit event', () => {
  const renderTurn = (messages) => (
    <RecoilRoot>
      <Harness messages={messages} />
    </RecoilRoot>
  );
  const view = render(renderTurn([]));
  const container = screen.getByTestId('scroll');
  Object.defineProperties(container, {
    scrollHeight: { value: 2000 },
    clientHeight: { value: 500 },
  });
  submissionState.isSubmitting = true;
  view.rerender(renderTurn([{ text: 'question' }]));
  view.rerender(renderTurn([{ text: 'question' }, { text: 'partial response' }]));
  container.scrollTop = 400;
  submissionState.abortScroll = true;
  view.rerender(renderTurn([{ text: 'question' }, { text: 'partial response with audit' }]));
  act(() => jestApi.advanceTimersByTime(750));
  expect(container.scrollTop).toBe(400);
  expect(submissionState.setAbortScroll).not.toHaveBeenCalled();
});

test('audit and first text commits follow before paint instead of waiting for the throttle', () => {
  const renderTurn = (messages) => (
    <RecoilRoot>
      <Harness messages={messages} />
    </RecoilRoot>
  );
  const view = render(renderTurn([]));
  const container = screen.getByTestId('scroll');
  let contentHeight = 1200;
  Object.defineProperties(container, {
    scrollHeight: { get: () => contentHeight },
    clientHeight: { value: 500 },
  });
  submissionState.isSubmitting = true;
  view.rerender(renderTurn([{ text: 'question' }]));
  expect(container.scrollTop).toBe(700);
  contentHeight += 40;
  view.rerender(renderTurn([{ text: 'question' }, { metadata: { executionTrace: {} } }]));
  expect(container.scrollTop).toBe(740);
  contentHeight += 28;
  view.rerender(renderTurn([{ text: 'question' }, { text: 'first streamed text' }]));
  expect(container.scrollTop).toBe(768);
  expect(scrollIntoView).not.toHaveBeenCalled();
  view.unmount();
  expect(jestApi.getTimerCount()).toBe(0);
});

test('the scroll button uses the latest callback and scrolls only the message container', () => {
  render(
    <RecoilRoot>
      <Harness />
    </RecoilRoot>,
  );
  const container = screen.getByTestId('scroll');
  const outer = screen.getByTestId('outer');
  Object.defineProperties(container, {
    scrollHeight: { value: 2000 },
    clientHeight: { value: 500 },
  });
  outer.scrollTop = 80;
  act(() => observers[0].callback([{ isIntersecting: false }]));
  act(() => jestApi.advanceTimersByTime(150));
  fireEvent.click(screen.getByRole('button'));
  expect(container.scrollTop).toBe(1500);
  expect(outer.scrollTop).toBe(80);
  expect(submissionState.setAbortScroll).toHaveBeenCalledWith(false);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test('returning to a streaming conversation clears another views scroll cancellation and follows once', () => {
  const renderTurn = (messages) => (
    <RecoilRoot>
      <Harness messages={messages} />
    </RecoilRoot>
  );
  const view = render(renderTurn([]));
  const container = screen.getByTestId('scroll');
  Object.defineProperties(container, {
    scrollHeight: { value: 2400 },
    clientHeight: { value: 500 },
  });
  submissionState.isSubmitting = true;
  view.rerender(renderTurn([{ text: 'streaming question' }]));
  submissionState.abortScroll = true;
  container.scrollTop = 200;
  view.rerender(renderTurn([{ text: 'streaming answer' }]));
  expect(container.scrollTop).toBe(200);
  mockConversationId = 'another-conversation';
  submissionState.isSubmitting = false;
  view.rerender(renderTurn([]));
  mockConversationId = 'conversation';
  submissionState.isSubmitting = true;
  view.rerender(renderTurn([{ text: 'resumed answer' }]));
  expect(container.scrollTop).toBe(1900);
  expect(submissionState.setAbortScroll).toHaveBeenCalledWith(false);
  container.scrollTop = 100;
  view.rerender(renderTurn([{ text: 'manual scroll stays in the resumed view' }]));
  expect(container.scrollTop).toBe(100);
});

test('cached history opens at the latest answer before any scroll or resize event', () => {
  render(
    <RecoilRoot>
      <Harness
        messages={[{ text: 'cached latest answer' }]}
        configureContainer={(container) =>
          Object.defineProperties(container, {
            scrollHeight: { value: 2200 },
            clientHeight: { value: 500 },
          })
        }
      />
    </RecoilRoot>,
  );

  expect(screen.getByTestId('scroll').scrollTop).toBe(1700);
  expect(scrollIntoView).not.toHaveBeenCalled();
});

test('asynchronously loaded history opens at the latest answer even when auto-scroll is disabled', () => {
  const renderHistory = (messages) => (
    <RecoilRoot>
      <Harness messages={messages} />
    </RecoilRoot>
  );
  const view = render(renderHistory([]));
  const container = screen.getByTestId('scroll');
  const outer = screen.getByTestId('outer');
  Object.defineProperties(container, {
    scrollHeight: { value: 2600 },
    clientHeight: { value: 500 },
  });
  outer.scrollTop = 80;

  act(() => jestApi.advanceTimersByTime(500));
  expect(container.scrollTop).toBe(0);
  view.rerender(renderHistory([{ text: 'earlier question' }, { text: 'latest answer' }]));

  expect(container.scrollTop).toBe(2100);
  expect(outer.scrollTop).toBe(80);
  expect(scrollIntoView).not.toHaveBeenCalled();

  container.scrollTop = 300;
  fireEvent.scroll(container);
  view.rerender(renderHistory([{ text: 'history refreshed after reading earlier messages' }]));
  act(() => jestApi.advanceTimersByTime(750));

  expect(container.scrollTop).toBe(300);
  expect(screen.getByRole('button')).toBeTruthy();
  view.unmount();
  expect(jestApi.getTimerCount()).toBe(0);
});

test('switching completed conversations waits for their history and restores each view once', () => {
  const renderHistory = (messages) => (
    <RecoilRoot>
      <Harness messages={messages} />
    </RecoilRoot>
  );
  const view = render(renderHistory([]));
  const container = screen.getByTestId('scroll');
  let contentHeight = 2000;
  Object.defineProperties(container, {
    scrollHeight: { get: () => contentHeight },
    clientHeight: { value: 500 },
  });
  view.rerender(renderHistory([{ text: 'first conversation history' }]));
  expect(container.scrollTop).toBe(1500);

  container.scrollTop = 100;
  submissionState.abortScroll = true;
  mockConversationId = 'another-conversation';
  view.rerender(renderHistory([]));
  expect(submissionState.setAbortScroll).toHaveBeenCalledWith(false);
  expect(container.scrollTop).toBe(100);

  contentHeight = 3200;
  view.rerender(renderHistory([{ text: 'second conversation history' }]));
  expect(container.scrollTop).toBe(2700);

  container.scrollTop = 600;
  view.rerender(renderHistory([{ text: 'same conversation history refreshed' }]));
  act(() => jestApi.advanceTimersByTime(750));
  expect(container.scrollTop).toBe(600);
});
