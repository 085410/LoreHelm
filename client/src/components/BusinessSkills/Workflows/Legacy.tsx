import { Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
export default function Legacy() {
  const { agentId } = useParams<{ agentId: string }>();
  const [params] = useSearchParams();
  const location = useLocation();
  const query = new URLSearchParams();
  if (agentId) query.set('assistantId', agentId);
  else if (params.get('scope')) query.set('section', params.get('scope')!);
  else if (location.pathname.endsWith('/builder')) query.set('new', '1');
  return <Navigate replace to={`/rateweave${query.size ? '?' + query : ''}`} />;
}
