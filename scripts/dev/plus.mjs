import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { loadSkillClientEnv } from './skill-client-env.mjs';
import { resolvePlusHostGateway } from './network.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(root, 'client/package.json'));
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const settings = dotenv.parse(fs.readFileSync(path.join(root, '.env')));
const action = process.argv[2];
const skillSettings = action?.startsWith('backend') ? loadSkillClientEnv() : {};
const environment = { ...skillSettings, ...process.env, ...settings };

if (
  settings.PLUS_ENVIRONMENT !== 'lorehelm' ||
  settings.COMPOSE_PROJECT_NAME !== 'lorehelm' ||
  settings.PORT !== '4580' ||
  settings.FRONTEND_PORT !== '4590' ||
  settings.MONGO_URI !== 'mongodb://127.0.0.1:27128/LoreHelm' ||
  settings.MEILI_HOST !== 'http://127.0.0.1:7791' ||
  settings.RAG_API_URL !== 'http://127.0.0.1:8011'
) {
  throw new Error(
    'Plus isolation settings changed. Review scripts/dev/plus.mjs and .env together before starting.',
  );
}

const compose = [
  'compose',
  '--project-name',
  'lorehelm',
  '--env-file',
  path.join(root, '.env'),
  '-f',
  path.join(root, 'docker-compose.yml'),
  '-f',
  path.join(root, 'docker-compose.lorehelm-dev.yml'),
];
const commands = {
  backend: [process.execPath, ['api/server/index.js'], root, { NODE_ENV: 'production' }],
  'backend-dev': [process.execPath, ['scripts/dev/backend.mjs'], root, { NODE_ENV: 'development' }],
  'backend-inspect': [
    process.execPath,
    ['--inspect=127.0.0.1:9230', '--expose-gc', 'api/server/index.js'],
    root,
    { NODE_ENV: 'development' },
  ],
  frontend: [
    process.execPath,
    [vite],
    path.join(root, 'client'),
    {
      NODE_ENV: 'development',
      CHOKIDAR_USEPOLLING: 'true',
      HOST: settings.FRONTEND_HOST,
      PORT: settings.FRONTEND_PORT,
      BACKEND_PORT: settings.PORT,
    },
  ],
  packages: [
    process.execPath,
    ['scripts/dev/watch-packages.mjs'],
    root,
    { NODE_ENV: 'development' },
  ],
  infra: [
    'docker',
    [
      ...compose,
      'up',
      '-d',
      '--pull',
      'never',
      '--no-build',
      'mongodb',
      'meilisearch',
      'vectordb',
      'rag_api',
    ],
    root,
    {},
  ],
  'infra-stop': ['docker', [...compose, 'down'], root, {}],
};

if (action === 'stop') {
  console.log(
    'Stop Plus with Ctrl+C in its backend window. Broad process-name killing is disabled to protect the original LoreHelm.',
  );
  process.exit(0);
}

const command = commands[action];
if (!command) throw new Error(`Unknown Plus command: ${action}`);
if (action === 'infra') {
  environment.LOREHELM_HOST_GATEWAY = await resolvePlusHostGateway({
    cwd: root,
    environment,
    composeArgs: compose,
  });
}
const [executable, args, cwd, overrides] = command;
const child = spawn(executable, args, {
  cwd,
  env: { ...environment, ...overrides },
  stdio: 'inherit',
});
child.once('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
});
