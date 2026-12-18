import net from 'node:net';

export const LOREHELM_DEV_DEFAULTS = Object.freeze({
  HOST: '0.0.0.0',
  PORT: '4080',
  DOMAIN_CLIENT: 'http://localhost:4090',
  DOMAIN_SERVER: 'http://localhost:4080',
  MONGO_URI: 'mongodb://127.0.0.1:27128/LoreHelm',
  MEILI_HOST: 'http://127.0.0.1:7701',
  RAG_PORT: '8001',
  RAG_API_URL: 'http://127.0.0.1:8001',
});

const valueOrDefault = (value, fallback) => value?.trim() || fallback;

export function createBackendEnvironment(environment = process.env) {
  return {
    ...environment,
    NODE_ENV: 'development',
    HOST: valueOrDefault(environment.HOST, LOREHELM_DEV_DEFAULTS.HOST),
    PORT: valueOrDefault(environment.PORT, LOREHELM_DEV_DEFAULTS.PORT),
    DOMAIN_CLIENT: valueOrDefault(environment.DOMAIN_CLIENT, LOREHELM_DEV_DEFAULTS.DOMAIN_CLIENT),
    DOMAIN_SERVER: valueOrDefault(environment.DOMAIN_SERVER, LOREHELM_DEV_DEFAULTS.DOMAIN_SERVER),
    MONGO_URI: valueOrDefault(environment.MONGO_URI, LOREHELM_DEV_DEFAULTS.MONGO_URI),
    MEILI_HOST: valueOrDefault(environment.MEILI_HOST, LOREHELM_DEV_DEFAULTS.MEILI_HOST),
    RAG_PORT: valueOrDefault(environment.RAG_PORT, LOREHELM_DEV_DEFAULTS.RAG_PORT),
    RAG_API_URL: valueOrDefault(environment.RAG_API_URL, LOREHELM_DEV_DEFAULTS.RAG_API_URL),
  };
}

function targetFromUrl(name, value, fallbackPort) {
  const url = new URL(value);
  return {
    name,
    host: url.hostname,
    port: Number(url.port || fallbackPort),
  };
}

export function createPreflightTargets(environment) {
  return [
    targetFromUrl('Mongo', environment.MONGO_URI, 27017),
    targetFromUrl('Meilisearch', environment.MEILI_HOST, 7700),
    targetFromUrl('RAG API', environment.RAG_API_URL, environment.RAG_PORT),
  ];
}

function safePublicUrl(value) {
  try {
    const url = new URL(value);
    const path = url.pathname === '/' ? '' : url.pathname;
    return `${url.protocol}//${url.host}${path}`;
  } catch {
    return '<invalid DOMAIN_SERVER>';
  }
}

export function formatTopology(environment) {
  const targets = createPreflightTargets(environment);
  return [
    '[lorehelm:backend] LoreHelm Host Development',
    `[lorehelm:backend] Backend bind: ${environment.HOST}:${environment.PORT}`,
    `[lorehelm:backend] Public server URL: ${safePublicUrl(environment.DOMAIN_SERVER)}`,
    ...targets.map((target) => `[lorehelm:backend] ${target.name}: ${target.host}:${target.port}`),
  ];
}

function checkTarget(target, timeoutMilliseconds) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: target.host, port: target.port });
    const finish = (available) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve({ ...target, available });
    };

    socket.setTimeout(timeoutMilliseconds);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function checkDevelopmentInfrastructure(environment, timeoutMilliseconds = 750) {
  return Promise.all(
    createPreflightTargets(environment).map((target) => checkTarget(target, timeoutMilliseconds)),
  );
}
