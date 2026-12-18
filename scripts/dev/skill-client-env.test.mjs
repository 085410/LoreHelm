import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSkillClientEnv } from './skill-client-env.mjs';

test('only explicit Sandbox client keys are read, with no fallback service', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plus-skill-env-'));
  try {
    const file = path.join(root, 'client.env');
    assert.deepEqual(loadSkillClientEnv(file), {});
    fs.writeFileSync(
      file,
      'SKILL_EXECUTOR_URL=http://127.0.0.1:8096\nSKILL_EXECUTOR_TOKEN=fixture-only\nSKILL_EXECUTOR_ENABLED=true\nPORT=3080\nMONGO_URI=foreign\n',
      { mode: 0o600 },
    );
    assert.deepEqual(Object.keys(loadSkillClientEnv(file)).sort(), [
      'SKILL_EXECUTOR_ENABLED',
      'SKILL_EXECUTOR_TOKEN',
      'SKILL_EXECUTOR_URL',
    ]);
    assert.equal(loadSkillClientEnv(file).SKILL_EXECUTOR_URL, 'http://127.0.0.1:8096');
    fs.chmodSync(file, 0o644);
    assert.throws(() => loadSkillClientEnv(file), /private/);
    fs.chmodSync(file, 0o600);
    fs.symlinkSync(file, path.join(root, 'link.env'));
    assert.throws(() => loadSkillClientEnv(path.join(root, 'link.env')), /regular file/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
