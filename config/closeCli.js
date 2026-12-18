/**
 * Releases handles opened by config CLIs that load `~/models` / mongoose.
 * Call from a `finally` block, then `process.exit` in the `require.main` path.
 */
async function closeCliRuntime() {
  try {
    const resolved = require.resolve('~/cache/getLogStores');
    if (require.cache[resolved]) {
      const getLogStores = require('~/cache/getLogStores');
      if (typeof getLogStores.shutdown === 'function') {
        await getLogStores.shutdown();
      }
    }
  } catch {
    // Cache was never loaded.
  }

  const mongoose = require('mongoose');
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = { closeCliRuntime };
