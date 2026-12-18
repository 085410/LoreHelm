import { useEffect, useState } from 'react';
import { getLoginError } from '~/utils';
import useAccountLocalize from '~/hooks/useAccountLocalize';
import { ErrorMessage } from './ErrorMessage';

interface LoginErrorProps {
  error: string;
  retryAt?: number;
}

export default function LoginError({ error, retryAt }: LoginErrorProps) {
  const localize = useAccountLocalize();
  const [seconds, setSeconds] = useState(() =>
    Math.max(0, Math.ceil(((retryAt ?? 0) - Date.now()) / 1000)),
  );

  useEffect(() => {
    if (!retryAt) return;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
      setSeconds(remaining);
      return remaining;
    };
    if (update() === 0) return;
    const interval = window.setInterval(() => {
      if (update() === 0) window.clearInterval(interval);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [retryAt]);

  const message = retryAt
    ? localize(seconds > 0 ? 'com_auth_login_cooldown' : 'com_auth_login_retry_ready', {
        0: seconds,
      })
    : localize(getLoginError(error));

  return <ErrorMessage>{message}</ErrorMessage>;
}
