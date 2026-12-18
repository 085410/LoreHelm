/** Resolve at call time, after dotenv. Shared by Knowledge and startup health. */
export function resolveRagEndpoint(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = env.RAG_API_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (env.NODE_ENV === 'development') return `http://127.0.0.1:${env.RAG_PORT?.trim() || '8000'}`;
  return undefined;
}
