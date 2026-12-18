import {
  useRef,
  useMemo,
  useState,
  useEffect,
  useContext,
  useCallback,
  createContext,
} from 'react';
import { debounce } from 'lodash';
import { useRecoilState, useSetRecoilState } from 'recoil';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  apiBaseUrl,
  SystemRoles,
  setTokenHeader,
  isSystemRoleName,
  buildLoginRedirectUrl,
  isAccountAccessEndedCode,
  ACCOUNT_ACCESS_ENDED_EVENT,
} from '@lorehelm/data-provider';
import type * as t from '@lorehelm/data-provider';
import type { ReactNode } from 'react';
import {
  useGetRole,
  useGetUserQuery,
  useLoginUserMutation,
  useLogoutUserMutation,
  useRefreshTokenMutation,
} from '~/data-provider';
import { TAuthConfig, TUserContext, TAuthContext, TResError } from '~/common';
import AccountAccessDialog from '~/components/Auth/AccountAccessDialog';
import {
  SESSION_KEY,
  isSafeRedirect,
  getPostLoginRedirect,
  clearAllConversationStorage,
} from '~/utils';
import store from '~/store';

const AuthContext = (import.meta.hot?.data?.__AuthContext ??
  createContext<TAuthContext | undefined>(undefined)) as React.Context<TAuthContext | undefined>;
if (import.meta.hot) {
  import.meta.hot.data.__AuthContext = AuthContext;
}

const AuthContextProvider = ({
  authConfig,
  children,
}: {
  authConfig?: TAuthConfig;
  children: ReactNode;
}) => {
  const isExternalRedirectRef = useRef(false);
  const accountEndedRef = useRef(false);
  const loginAttempt = useRef({ version: 0, pending: false });
  const refreshPending = useRef(false);
  const [accountEnded, setAccountEnded] = useState<t.AccountAccessEndedCode>();
  const [user, setUser] = useRecoilState(store.user);
  const logoutRedirectRef = useRef<string | undefined>(undefined);
  const [token, setToken] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loginRetryAt, setLoginRetryAt] = useState<number | undefined>(undefined);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const setQueriesEnabled = useSetRecoilState<boolean>(store.queriesEnabled);

  const userRoleName = user?.role ?? '';
  const isCustomRole = isAuthenticated && !!user?.role && !isSystemRoleName(user.role);

  const { data: userRole = null } = useGetRole(SystemRoles.USER, {
    enabled: !!(isAuthenticated && (user?.role ?? '')),
  });
  const { data: adminRole = null } = useGetRole(SystemRoles.ADMIN, {
    enabled: !!(isAuthenticated && user?.role === SystemRoles.ADMIN),
  });
  const { data: customRole = null } = useGetRole(isCustomRole ? userRoleName : '_', {
    enabled: isCustomRole,
  });

  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const setUserContext = useMemo(
    () =>
      debounce((userContext: TUserContext) => {
        if (accountEndedRef.current) return;
        const { token, isAuthenticated, user, redirect } = userContext;
        setUser(user);
        setToken(token);
        setTokenHeader(token);
        setIsAuthenticated(isAuthenticated);
        if (isAuthenticated) {
          setQueriesEnabled(true);
        }

        const searchParams = new URLSearchParams(window.location.search);
        const postLoginRedirect = getPostLoginRedirect(searchParams);

        const logoutRedirect = logoutRedirectRef.current;
        logoutRedirectRef.current = undefined;

        const finalRedirect =
          logoutRedirect ??
          postLoginRedirect ??
          (redirect && isSafeRedirect(redirect) ? redirect : null);

        if (finalRedirect == null) {
          return;
        }

        navigate(finalRedirect, { replace: true });
      }, 50),
    [navigate, setUser, setQueriesEnabled],
  );
  const loginUser = useLoginUserMutation({
    onMutate: () => {
      loginAttempt.current = { version: loginAttempt.current.version + 1, pending: true };
      setUserContext.cancel();
      setError(undefined);
      setLoginRetryAt(undefined);
    },
    onSuccess: (data: t.TLoginResponse) => {
      loginAttempt.current.pending = false;
      const { user, token, twoFAPending, tempToken } = data;
      if (twoFAPending) {
        navigate(`/login/2fa?tempToken=${tempToken}`, { replace: true });
        return;
      }
      setError(undefined);
      setLoginRetryAt(undefined);
      accountEndedRef.current = false;
      setUserContext({ token, isAuthenticated: true, user, redirect: '/c/new' });
      setUserContext.flush();
    },
    onError: (error: TResError | unknown) => {
      loginAttempt.current.pending = false;
      const resError = error as TResError;
      const cooldown = resError.response?.data;
      const seconds = cooldown?.retryAfterSeconds;
      setLoginRetryAt(
        cooldown?.code === 'LOGIN_COOLDOWN' &&
          typeof seconds === 'number' &&
          Number.isFinite(seconds) &&
          seconds > 0
          ? Date.now() + seconds * 1000
          : undefined,
      );
      setError(
        cooldown?.code === 'LOGIN_CAPTCHA_INVALID' ||
          cooldown?.code === 'TENANT_INVALID' ||
          cooldown?.code === 'TENANT_DISABLED' ||
          isAccountAccessEndedCode(cooldown?.code)
          ? cooldown.code
          : resError.message,
      );
      // Preserve a valid redirect_to across login failures so the deep link survives retries.
      // Cannot use buildLoginRedirectUrl() here — it reads the current pathname (already /login)
      // and would return plain /login, dropping the redirect_to destination.
      const redirectTo = new URLSearchParams(window.location.search).get('redirect_to');
      const loginPath =
        redirectTo && isSafeRedirect(redirectTo)
          ? `/login?redirect_to=${encodeURIComponent(redirectTo)}`
          : '/login';
      navigate(loginPath, { replace: true });
    },
  });
  const logoutUser = useLogoutUserMutation({
    onSuccess: (data) => {
      if (data.redirect) {
        /** data.redirect is the IdP's end_session_endpoint URL — an absolute URL generated
         * server-side from trusted IdP metadata (not user input), so isSafeRedirect is bypassed.
         * setUserContext is debounced (50ms) and won't fire before page unload, so clear the
         * axios Authorization header synchronously to prevent in-flight requests. */
        isExternalRedirectRef.current = true;
        setTokenHeader(undefined);
        window.location.replace(data.redirect);
        return;
      }
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
    onError: (error) => {
      setError((error as Error).message);
      setUserContext({
        token: undefined,
        isAuthenticated: false,
        user: undefined,
        redirect: '/login',
      });
    },
  });
  const { mutate: runRefresh } = useRefreshTokenMutation();
  const { mutate: runLogout } = logoutUser;
  const { mutateAsync: runLogin } = loginUser;

  const logout = useCallback(
    (redirect?: string) => {
      if (redirect) {
        logoutRedirectRef.current = redirect;
      }
      runLogout(undefined);
    },
    [runLogout],
  );

  const userQuery = useGetUserQuery({
    enabled: !!token && !accountEnded,
    refetchInterval: isAuthenticated ? 60_000 : false,
    refetchOnWindowFocus: true,
  });
  const { refetch: refreshCurrentUser } = userQuery;
  const expiresAt = user?.expiresAt;

  useEffect(() => {
    if (!isAuthenticated || !expiresAt || accountEnded) return;
    const expiresIn = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(expiresIn)) return;
    const timer = window.setTimeout(() => void refreshCurrentUser(), Math.max(0, expiresIn));
    return () => window.clearTimeout(timer);
  }, [accountEnded, expiresAt, isAuthenticated, refreshCurrentUser]);

  useEffect(() => {
    const endAccess = (event: Event) => {
      const code = (event as CustomEvent<t.AccountAccessEndedCode>).detail;
      const loginPath = `${apiBaseUrl()}/login`;
      if (
        accountEndedRef.current ||
        window.location.pathname === loginPath ||
        !isAccountAccessEndedCode(code)
      ) {
        return;
      }
      accountEndedRef.current = true;
      setUserContext.cancel();
      setTokenHeader(undefined);
      setQueriesEnabled(false);
      setAccountEnded(code);
      try {
        clearAllConversationStorage();
      } catch {
        // Browser storage may be unavailable in an embedded or private context.
      }
    };
    window.addEventListener(ACCOUNT_ACCESS_ENDED_EVENT, endAccess);
    return () => window.removeEventListener(ACCOUNT_ACCESS_ENDED_EVENT, endAccess);
  }, [setQueriesEnabled, setUserContext]);

  const returnToLogin = useCallback(() => {
    queryClient.removeQueries();
    setUser(undefined);
    setToken(undefined);
    setIsAuthenticated(false);
    setError(undefined);
    setLoginRetryAt(undefined);
    setAccountEnded(undefined);
    setQueriesEnabled(true);
    navigate('/login', {
      replace: true,
      state: { tenantUnavailable: accountEnded === 'TENANT_UNAVAILABLE' },
    });
  }, [accountEnded, navigate, queryClient, setQueriesEnabled, setUser]);

  useEffect(() => {
    if (accountEnded === 'TENANT_UNAVAILABLE') returnToLogin();
  }, [accountEnded, returnToLogin]);

  const login = useCallback((data: t.TLoginUser) => runLogin(data), [runLogin]);

  const silentRefresh = useCallback(() => {
    if (
      authConfig?.test === true ||
      isExternalRedirectRef.current ||
      accountEndedRef.current ||
      loginAttempt.current.pending ||
      refreshPending.current
    ) {
      return;
    }
    const version = loginAttempt.current.version;
    const current = () =>
      version === loginAttempt.current.version &&
      !isExternalRedirectRef.current &&
      !accountEndedRef.current;
    const showLogin = () => {
      if (/^\/login(?:\/|$)/.test(window.location.pathname.slice(apiBaseUrl().length))) return;
      navigate(buildLoginRedirectUrl(), { replace: true });
    };
    refreshPending.current = true;
    runRefresh(undefined, {
      onSuccess: (data: t.TRefreshTokenResponse | undefined) => {
        if (!current()) return;
        const { user, token = '' } = data ?? {};
        if (token) {
          const storedRedirect = sessionStorage.getItem(SESSION_KEY);
          sessionStorage.removeItem(SESSION_KEY);
          const baseUrl = apiBaseUrl();
          const rawPath = window.location.pathname;
          const strippedPath =
            baseUrl && (rawPath === baseUrl || rawPath.startsWith(baseUrl + '/'))
              ? rawPath.slice(baseUrl.length) || '/'
              : rawPath;
          const currentUrl = `${strippedPath}${window.location.search}`;
          const fallbackRedirect = isSafeRedirect(currentUrl) ? currentUrl : '/c/new';
          const redirect =
            storedRedirect && isSafeRedirect(storedRedirect) ? storedRedirect : fallbackRedirect;
          setUserContext({ user, token, isAuthenticated: true, redirect });
          return;
        }
        showLogin();
      },
      onError: () => {
        if (current()) showLogin();
      },
      onSettled: () => {
        refreshPending.current = false;
      },
    });
  }, [authConfig?.test, navigate, runRefresh, setUserContext]);

  useEffect(() => {
    if (!token || !isAuthenticated) silentRefresh();
  }, [accountEnded, isAuthenticated, silentRefresh, token]);

  useEffect(() => {
    if (
      !isAuthenticated ||
      !token ||
      isExternalRedirectRef.current ||
      accountEndedRef.current ||
      accountEnded ||
      loginAttempt.current.pending
    ) {
      return;
    }
    if (userQuery.data) {
      setUser(userQuery.data);
    } else if ((userQuery.error as TResError | null)?.response?.status === 401) {
      setTokenHeader(undefined);
      setToken(undefined);
      setUser(undefined);
      setIsAuthenticated(false);
      navigate(buildLoginRedirectUrl(), { replace: true });
    }
  }, [accountEnded, token, isAuthenticated, userQuery.data, userQuery.error, setUser, navigate]);

  useEffect(() => {
    const handleTokenUpdate = (event: CustomEvent<string>) => {
      if (accountEndedRef.current) {
        setTokenHeader(undefined);
        return;
      }
      if (loginAttempt.current.pending) return;
      console.log('tokenUpdated event received event');
      setUserContext({
        token: event.detail,
        isAuthenticated: true,
        user: user,
      });
    };

    window.addEventListener('tokenUpdated', handleTokenUpdate as EventListener);

    return () => {
      window.removeEventListener('tokenUpdated', handleTokenUpdate as EventListener);
    };
  }, [setUserContext, user]);

  const memoedValue = useMemo(
    () => ({
      user,
      token,
      error,
      loginRetryAt,
      login,
      logout,
      setError,
      roles: {
        [SystemRoles.USER]: userRole,
        [SystemRoles.ADMIN]: adminRole,
        ...(isCustomRole && customRole ? { [userRoleName]: customRole } : {}),
      },
      isAuthenticated,
    }),

    [
      user,
      error,
      loginRetryAt,
      isAuthenticated,
      token,
      login,
      logout,
      userRole,
      adminRole,
      isCustomRole,
      userRoleName,
      customRole,
    ],
  );

  return (
    <AuthContext.Provider value={memoedValue}>
      {children}
      {accountEnded && accountEnded !== 'TENANT_UNAVAILABLE' && (
        <AccountAccessDialog code={accountEnded} onReturnToLogin={returnToLogin} />
      )}
    </AuthContext.Provider>
  );
};

const useAuthContext = () => {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error('useAuthContext should be used inside AuthProvider');
  }

  return context;
};

export { AuthContextProvider, useAuthContext, AuthContext };
