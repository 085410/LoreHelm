import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import Integrations from '../../src/components/Integrations/View';
import Header from '../../src/components/ui/Header';
import '../../src/style.css';
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
createRoot(document.getElementById('root')).render(
  <QueryClientProvider client={queryClient}>
    <div className="rate-app h-dvh bg-surface-secondary">
      <BrowserRouter>
        <Header />
        <Integrations />
      </BrowserRouter>
    </div>
  </QueryClientProvider>,
);
