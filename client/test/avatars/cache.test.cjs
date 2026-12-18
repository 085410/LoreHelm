const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const axios = require('axios');
const { renderHook, cleanup, act, waitFor } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { QueryKeys } = require('@lorehelm/data-provider');

jestApi.mock('@lorehelm/client', () => ({ useToastContext: () => ({}) }));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('~/utils', () => ({}));
const { useUploadAvatarMutation } = require('../../src/data-provider/mutations');

afterEach(() => {
  cleanup();
  jestApi.restoreAllMocks();
});

test.each([['true', true], ['false', false]])(
  'manual=%s updates directory freshness=%s and preserves the upload callback',
  async (manual, invalidated) => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const key = [QueryKeys.tenantUsers, { limit: 25 }];
    client.setQueryData(key, { users: [], total: 0 });
    const response = { url: '/images/avatar-new.png' };
    jestApi.spyOn(axios, 'post').mockResolvedValue({ data: response });
    const onSuccess = jestApi.fn();
    const { result, unmount } = renderHook(() => useUploadAvatarMutation({ onSuccess }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    try {
      const form = new FormData();
      form.set('manual', manual);
      await act(async () => result.current.mutateAsync(form));
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(client.getQueryState(key).isInvalidated).toBe(invalidated);
      expect(onSuccess).toHaveBeenCalledWith(response, form, undefined);
    } finally {
      unmount();
      client.clear();
    }
  },
);
