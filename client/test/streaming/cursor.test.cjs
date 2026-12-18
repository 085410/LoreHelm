/* global jest, test, expect, afterEach */
const React = require('react');
const { render, cleanup } = require('@testing-library/react');
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/Providers', () => ({
  useMessageContext: () => ({ isSubmitting: true, isLatestMessage: true }),
}));
jest.mock('recoil', () => ({ useRecoilValue: () => false }));
jest.mock('~/store', () => ({ __esModule: true, default: {} }));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jest.mock('@lorehelm/client', () => ({ DelayedRender: () => null }));
for (const name of [
  'Markdown',
  'MarkdownLite',
  'Container',
  'EditMessage',
  'DeliveryError',
  'ResultWindow',
  'ResultTables',
]) {
  jest.doMock(`../../src/components/Chat/Messages/Content/${name}`, () => ({
    __esModule: true,
    default: ({ children, content }) => children ?? content ?? null,
  }));
}
const MessageContent = require('../../src/components/Chat/Messages/Content/MessageContent').default;
afterEach(cleanup);
test.each([true, false])('legacy message cursor belongs only to an assistant, user=%s', (user) => {
  const message = {
    messageId: 'message',
    conversationId: 'conversation',
    isCreatedByUser: user,
    text: 'Fixture text',
  };
  const { container } = render(
    <MessageContent
      message={message}
      text={message.text}
      isCreatedByUser={user}
      isSubmitting
      isLast
    />,
  );
  expect(Boolean(container.querySelector('.result-streaming'))).toBe(!user);
});
