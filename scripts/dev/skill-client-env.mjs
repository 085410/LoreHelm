import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

const keys = ['SKILL_EXECUTOR_URL', 'SKILL_EXECUTOR_TOKEN', 'SKILL_EXECUTOR_ENABLED'];

/** Optional operator-owned Plus config. No default execution service or secret logging. */
export function loadSkillClientEnv(
  file = path.join(os.homedir(), '.config/lorehelm-skill-plus/client.env'),
) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.mode & 0o077 ||
    (typeof process.getuid === 'function' && stat.uid !== process.getuid())
  )
    throw new Error(
      'Plus Sandbox connection config must be a private, current-user-owned regular file (0600).',
    );
  const values = dotenv.parse(fs.readFileSync(file));
  return Object.fromEntries(
    keys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]),
  );
}
