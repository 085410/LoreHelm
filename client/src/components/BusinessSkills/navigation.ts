import { useLocation, useNavigate } from 'react-router-dom';
import type { NavigateOptions } from 'react-router-dom';

export function isRateWeaveReturnPath(path: string | null): path is string {
  return Boolean(path && /^\/(assistants(?:\/|\?|$)|official-platform(?:\?|$))/.test(path));
}

export default function useRateWeaveNavigation() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const returnTo = params.get('returnTo');
  const scope = params.get('scope') === 'PLATFORM' ? 'PLATFORM' : 'TENANT';
  return (path: string, options?: NavigateOptions) => {
    if (!path.startsWith('/business-skills')) {
      navigate(path, options);
      return;
    }
    const target = new URL(path, window.location.origin);
    if (!target.searchParams.has('scope')) target.searchParams.set('scope', scope);
    if (isRateWeaveReturnPath(returnTo)) target.searchParams.set('returnTo', returnTo);
    navigate(target.pathname + target.search + target.hash, options);
  };
}
