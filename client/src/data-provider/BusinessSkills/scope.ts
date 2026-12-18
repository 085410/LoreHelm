import { useSearchParams } from 'react-router-dom';

export function useBusinessSkillScope(): 'PLATFORM' | 'TENANT' | undefined {
  const [params] = useSearchParams();
  const scope = params.get('scope');
  return scope === 'PLATFORM' || scope === 'TENANT' ? scope : undefined;
}
