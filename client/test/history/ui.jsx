import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RecoilRoot, useSetRecoilState } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { QueryKeys, request } from '@lorehelm/data-provider';
import { Button } from '@lorehelm/client';
import Header from '../../src/components/Chat/Header';
import HistorySearch from '../../src/components/UnifiedSidebar/HistorySearch';
import store from '~/store';
import '../../src/style.css';
const config = window.__fixtureConfig;
const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});
const initial = config.conversations.short;
client.setQueryData([QueryKeys.messages, initial.conversationId], [config.lastMessage]);
window.__historyCount = () =>
  new Set(
    client
      .getQueryCache()
      .findAll([QueryKeys.allConversations])
      .flatMap(
        (q) =>
          q.state.data?.pages?.flatMap((p) => p.conversations.map((c) => c.conversationId)) || [],
      ),
  ).size;
function App() {
  const [view, setView] = useState('chat'),
    [selected, setSelected] = useState(initial),
    [toast, setToast] = useState('');
  const setConversation = useSetRecoilState(store.conversationByIndex(0));
  const setGenerating = useSetRecoilState(store.isSubmittingFamily(0));
  useEffect(() => {
    window.__open = (id) =>
      request.get('/api/convos/' + id).then((c) => {
        setSelected(c);
        setConversation(c);
        setView('chat');
      });
    window.__new = () => {
      setSelected({
        conversationId: 'new',
        title: '新会话',
      });
      setConversation({
        conversationId: 'new',
      });
      setView('chat');
    };
    window.__toast = setToast;
  }, [setConversation]);
  return (
    <div className="rate-app flex h-dvh flex-col text-text-primary">
      <nav className="flex shrink-0 flex-wrap gap-2 border-b border-border-light bg-surface-primary p-2 text-xs">
        <Button size="sm" onClick={() => setView('history')}>
          历史
        </Button>
        {['short', 'long', 'real'].map((kind) => (
          <Button
            size="sm"
            key={kind}
            onClick={() => {
              const c = config.conversations[kind];
              setSelected(c);
              setConversation(c);
              setView('chat');
            }}
          >
            {kind}
          </Button>
        ))}
        <Button
          size="sm"
          onClick={() => {
            setGenerating(true);
            request.post('/fixture/state', {
              generating: true,
            });
          }}
        >
          模拟生成
        </Button>
        <Button
          size="sm"
          onClick={() => {
            setGenerating(false);
            request.post('/fixture/state', {
              generating: false,
            });
          }}
        >
          结束生成
        </Button>
        <Button
          size="sm"
          onClick={() =>
            request.post('/fixture/state', {
              failOnce: true,
            })
          }
        >
          模拟失败
        </Button>
        <Button size="sm" onClick={() => window.__new()}>
          空白新会话
        </Button>
      </nav>
      <p className="shrink-0 px-3 py-1 text-xs text-text-secondary">
        隔离验收 · 测试账户与布局样本 · 未连接模型或 MCP
      </p>
      {toast && <p role="alert">{toast}</p>}
      {view === 'history' ? (
        <main className="min-h-0 flex-1 overflow-hidden">
          <HistorySearch onSelect={() => setView('chat')} />
        </main>
      ) : (
        <main className="lorehelm-chat-background relative flex min-h-0 flex-1 flex-col">
          <Header />
          <article className="min-h-0 flex-1 overflow-auto px-4 py-6">
            <h1 className="text-xl font-semibold">{selected.title}</h1>
            <p className="mt-4">页面仅加载最近一条消息；PDF 从服务端读取当前分支的完整历史。</p>
            <p className="mt-4">
              此处为导出交互验收界面，导出按钮、分支选择与数据请求使用实际实现。
            </p>
          </article>
        </main>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')).render(
  <MemoryRouter>
    <QueryClientProvider client={client}>
      <RecoilRoot
        initializeState={({ set }) => {
          set(store.conversationByIndex(0), initial);
          set(store.messagesSiblingIdxFamily(config.branchParent), 1);
        }}
      >
        <App />
      </RecoilRoot>
    </QueryClientProvider>
  </MemoryRouter>,
);
