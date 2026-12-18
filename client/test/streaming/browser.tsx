import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RecoilRoot, useRecoilState, useRecoilValue, useSetRecoilState } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Constants } from '@lorehelm/data-provider';
import useResumableSSE from '../../src/hooks/SSE/useResumableSSE';
import { ErrorMessage } from '../../src/components/Chat/Messages/Content/MessageContent';
import { getAppendParentMessageId } from '../../src/utils/messages';
import { beginConversationLaunch } from '../../src/hooks/SSE/conversationLaunch';
import store from '~/store';
import type { TMessage, TSubmission } from '@lorehelm/data-provider';
import '../../src/style.css';

function Fixture() {
  const [submission, setSubmission] = useRecoilState<TSubmission | null>(
    store.submissionByIndex(0),
  );
  const setStop = useSetRecoilState(store.showStopButtonByIndex(0));
  const stop = useRecoilValue(store.showStopButtonByIndex(0));
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState('unsupported');
  const [text, setText] = useState('查询测试规则');
  const [conversation, setConversation] = useState({
    conversationId: Constants.NEW_CONVO,
    endpoint: 'agents',
  });
  const [messages, setMessageState] = useState<TMessage[]>([]);
  const current = useRef(messages);
  current.current = messages;
  const history = useRef(
    new Map<string, { messages: TMessage[]; submission: TSubmission | null }>(),
  );
  const helpers = {
    setMessages: (next: TMessage[]) => {
      current.current = next;
      setMessageState(next);
    },
    getMessages: () => current.current,
    setConversation: (
      next: typeof conversation | ((old: typeof conversation) => typeof conversation),
    ) => setConversation(next),
    setIsSubmitting: setBusy,
    newConversation: () => undefined,
  };
  const { streamId } = useResumableSSE(
    submission,
    helpers as Parameters<typeof useResumableSSE>[1],
  );
  const latest = messages.at(-1) ?? null;
  const send = () => {
    beginConversationLaunch(0);
    const id = crypto.randomUUID();
    const parent = getAppendParentMessageId({ latestMessage: latest, currentMessages: messages });
    const userMessage = {
      messageId: id,
      conversationId: conversation.conversationId,
      parentMessageId: parent,
      text,
      isCreatedByUser: true,
    };
    const initialResponse = {
      ...userMessage,
      messageId: id + '_',
      parentMessageId: id,
      text: '',
      content: [],
      isCreatedByUser: false,
      model,
      sender: 'Fixture assistant',
    };
    setSubmission({
      conversation: { ...conversation, model },
      userMessage,
      initialResponse,
      messages,
    } as TSubmission);
  };
  const navigate = (name: string) => {
    const id = current.current.at(-1)?.conversationId ?? conversation.conversationId;
    history.current.set(id!, { messages: current.current, submission });
    beginConversationLaunch(0);
    setSubmission(null);
    setBusy(false);
    setStop(false);
    const saved = history.current.get(name);
    setConversation({ conversationId: name, endpoint: 'agents' });
    helpers.setMessages(saved?.messages ?? []);
    if (saved?.submission)
      setSubmission({ ...saved.submission, resumeStreamId: name } as TSubmission);
  };
  return (
    <main>
      <h1>自定义模型初始化恢复 · 本地浏览器回归</h1>
      <p>
        真实 React 提交/SSE/错误展示逻辑；认证、模型和 MCP 为独立测试夹具，无真实账号或付费调用。
      </p>
      <div data-fixture-controls>
        <label>
          测试模型
          <select
            aria-label="测试模型"
            value={model}
            onChange={(event) => setModel(event.target.value)}
          >
            <option value="unsupported">工具协议不兼容</option>
            <option value="post">POST 初始化失败</option>
            <option value="success">可用模型</option>
            <option value="delayed">延迟初始化</option>
          </select>
        </label>
        <label>
          问题
          <textarea
            aria-label="问题"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <button onClick={send} disabled={busy}>
          发送
        </button>
        {stop && (
          <button
            onClick={() => fetch('/cancel', { method: 'POST', body: JSON.stringify({ streamId }) })}
          >
            取消本次测试
          </button>
        )}
        <button onClick={() => navigate('fixture-other')}>切换其他会话</button>
        <button
          onClick={() => {
            const id = [...history.current.keys()].find((key) => key !== 'fixture-other');
            if (id) navigate(id);
          }}
        >
          返回原会话
        </button>
        <output aria-label="提交状态">
          {JSON.stringify({
            busy,
            stop,
            pending: !!submission,
            count: messages.length,
            parentForNext: getAppendParentMessageId({
              latestMessage: latest,
              currentMessages: messages,
            }),
          })}
        </output>
      </div>
      {messages.map((message) => {
        if (message.isCreatedByUser || !message.error)
          return (
            <article key={message.messageId}>
              <p>{message.text}</p>
            </article>
          );
        return (
          <article key={message.messageId}>
            <p>{message.metadata?.executionTrace ? '已保留 智能体编排方案审计' : ''}</p>
            <ErrorMessage message={message} text={message.text} />
          </article>
        );
      })}
    </main>
  );
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <RecoilRoot>
      <MemoryRouter>
        <Fixture />
      </MemoryRouter>
    </RecoilRoot>
  </QueryClientProvider>,
);
