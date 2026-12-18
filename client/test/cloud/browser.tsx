import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import CloudHub from '../../src/components/MCP/Cloud/Hub';
import en from '../../src/locales/en/translation.json';
import zh from '../../src/locales/zh-Hans/translation.json';
import '../../src/style.css';

void i18next.init({
  lng: 'zh-Hans',
  fallbackLng: 'en',
  resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  interpolation: { escapeValue: false },
  initImmediate: false,
});
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={i18next}>
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/mcp?scope=cloud-installed']}>
        <main className="cloud-mcp-workspace mx-auto max-w-5xl p-6">
          <h1 className="mb-2 text-2xl font-semibold">云端 MCP 广场 · 我的连接</h1>
          <p className="mb-6 text-sm text-text-secondary">
            隔离组件预览：使用模拟连接验证真实界面，不访问真实账号或外部服务。
          </p>
          <CloudHub installed />
        </main>
      </MemoryRouter>
    </QueryClientProvider>
  </I18nextProvider>,
);
