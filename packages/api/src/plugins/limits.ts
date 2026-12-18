import { PluginError } from './errors';

let active = 0;
export async function withPluginIO<T>(operation: () => Promise<T>): Promise<T> {
  if (active >= 4) throw new PluginError('PLUGIN_BUSY', 503, 2);
  active++;
  try {
    return await operation();
  } finally {
    active--;
  }
}
