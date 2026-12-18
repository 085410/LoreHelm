import { useEffect, useState } from 'react';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { RouterProvider } from 'react-router-dom';
import * as RadixToast from '@radix-ui/react-toast';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { Toast, ThemeProvider, ToastProvider } from '@lorehelm/client';
import { QueryClient, QueryClientProvider, QueryCache } from '@tanstack/react-query';
import { ScreenshotProvider, useApiErrorBoundary } from './hooks';
import WakeLockManager from '~/components/System/WakeLockManager';
import AccentThemeSync from '~/components/System/AccentThemeSync';
import QueryDevtoolsGate from '~/components/QueryDevtoolsGate';
import LanguageSync from '~/components/System/LanguageSync';
import { getThemeFromEnv } from './utils/getThemeFromEnv';
import { initializeFontSize } from '~/store/fontSize';
import { router, routerGeneration } from './routes';
import { LiveAnnouncer } from '~/a11y';

const App = () => {
  const { setError } = useApiErrorBoundary();

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Always attempt network requests, even when navigator.onLine is false
            // This is needed because localhost is reachable without WiFi
            networkMode: 'always',
          },
          mutations: {
            networkMode: 'always',
          },
        },
        queryCache: new QueryCache({
          onError: (error) => {
            if (error?.response?.status === 401) {
              setError(error);
            }
          },
        }),
      }),
  );

  useEffect(() => {
    initializeFontSize();
  }, []);

  // Load theme from environment variables if available
  const envTheme = getThemeFromEnv();

  return (
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <AccentThemeSync />
        <LanguageSync />
        <LiveAnnouncer>
          <ThemeProvider initialTheme="light" themeRGB={envTheme}>
            <RadixToast.Provider>
              <ToastProvider>
                <DndProvider backend={HTML5Backend}>
                  <RouterProvider
                    key={routerGeneration}
                    router={router}
                    future={{ v7_startTransition: true }}
                  />
                  <WakeLockManager />
                  <QueryDevtoolsGate />
                  <Toast />
                  <RadixToast.Viewport className="pointer-events-none fixed inset-x-0 top-0 z-[1000] mx-auto flex max-w-[560px] flex-col items-stretch gap-2 px-3 pt-4" />
                </DndProvider>
              </ToastProvider>
            </RadixToast.Provider>
          </ThemeProvider>
        </LiveAnnouncer>
      </RecoilRoot>
    </QueryClientProvider>
  );
};

export default () => (
  <ScreenshotProvider>
    <App />
    <iframe
      src="assets/silence.mp3"
      allow="autoplay"
      id="audio"
      title="audio-silence"
      style={{
        display: 'none',
      }}
    />
  </ScreenshotProvider>
);
