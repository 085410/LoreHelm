import { lazy, Suspense } from 'react';
import { useMediaQuery } from '@lorehelm/client';

interface QueryDevtoolsConfig {
  enableQueryDevtools?: boolean;
}

interface QueryDevtoolsGateProps {
  config?: QueryDevtoolsConfig;
  isDevelopment?: boolean;
  isSmallScreen?: boolean;
}

const LazyReactQueryDevtools = lazy(() =>
  import('@tanstack/react-query-devtools/production').then(({ ReactQueryDevtools }) => ({
    default: ReactQueryDevtools,
  })),
);

export const shouldEnableQueryDevtools = ({
  isDevelopment = import.meta.env.DEV,
  isSmallScreen = false,
  config = typeof window === 'undefined' ? undefined : window.__LOREHELM_CONFIG__,
}: QueryDevtoolsGateProps = {}) =>
  config?.enableQueryDevtools === true || (isDevelopment && !isSmallScreen);

export default function QueryDevtoolsGate({
  isDevelopment,
  config,
  isSmallScreen,
}: QueryDevtoolsGateProps = {}) {
  const phone = useMediaQuery('(max-width: 640px)');
  const resolvedConfig =
    config ?? (typeof window === 'undefined' ? undefined : window.__LOREHELM_CONFIG__);
  if (
    !shouldEnableQueryDevtools({
      isDevelopment,
      config: resolvedConfig,
      isSmallScreen: isSmallScreen ?? phone,
    })
  ) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <LazyReactQueryDevtools initialIsOpen={false} position="bottom-right" />
    </Suspense>
  );
}
