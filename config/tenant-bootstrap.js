#!/usr/bin/env node
const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      values.help = true;
      continue;
    }
    if (!argument.startsWith('--')) {
      throw new Error(`Unexpected argument: ${argument}`);
    }
    const [rawKey, inlineValue] = argument.slice(2).split('=', 2);
    const value = inlineValue ?? argv[++index];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for --${rawKey}`);
    }
    values[rawKey] = value;
  }
  return values;
}

function usage() {
  return [
    'Usage:',
    'npm run tenant:bootstrap -- \\',
    '  --slug <slug> \\',
    '  --name <name> \\',
    '  --email <email> \\',
    '  --username <username> \\',
    '  --admin-name <display-name> \\',
    '  --password-env <ENV_VAR>',
    '',
    'The command creates the first real Tenant, its Initial Admin, and a platform grant.',
    'It is explicit, one-time, and has no HTTP endpoint.',
    'Prefer --password-env to avoid placing a password in shell history.',
  ].join('\n');
}

/**
 * Loads the same model and method graph used by the Host, but without starting
 * the HTTP server or background jobs. Models must be registered before
 * `~/models` creates methods that resolve `mongoose.models.*` at call time.
 */
function loadRuntime() {
  const mongoose = require('mongoose');
  const { createModels } = require('@lorehelm/data-schemas');
  const { PlatformBootstrapService } = require('@lorehelm/api');

  createModels(mongoose);

  const { connectDb } = require('~/db/connect');
  const db = require('~/models');
  const getLogStores = require('~/cache/getLogStores');
  const { registerUser, setLocalPassword } = require('~/server/services/AuthService');
  const { tenantRepository, tenantResolver } = require('~/server/services/TenantBootstrap');
  const { createTenantProvisioningService } = require('~/server/services/TenantProvisioning');
  const { tenantStorage } = require('@lorehelm/data-schemas');

  const provisioning = createTenantProvisioningService({
    repository: tenantRepository,
    models: db,
    registerUser,
  });
  const bootstrap = new PlatformBootstrapService({
    repository: tenantRepository,
    provisioning,
    stateStore: {
      findPlatformBootstrapState: () => db.findPlatformBootstrapState(),
      acquirePlatformBootstrapLock: (lockToken, lockExpiresAt) =>
        db.acquirePlatformBootstrapLock(lockToken, lockExpiresAt),
      recordPlatformBootstrapTarget: (params) => db.recordPlatformBootstrapTarget(params),
      completePlatformBootstrap: (lockToken) => db.completePlatformBootstrap(lockToken),
      releasePlatformBootstrapLock: (lockToken) => db.releasePlatformBootstrapLock(lockToken),
    },
    grantCapability: (params) => db.grantCapability(params),
  });

  return {
    mongoose,
    db,
    connectDb,
    bootstrap,
    tenantResolver,
    tenantStorage,
    setLocalPassword,
    async close() {
      await getLogStores.shutdown();
      await mongoose.disconnect();
    },
  };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return;
  }

  const password = args['password-env'] ? env[args['password-env']] : args.password;
  const required = ['slug', 'name', 'email', 'username'];
  if (required.some((key) => !args[key]) || !password) {
    throw new Error(usage());
  }

  const runtime = loadRuntime();
  try {
    await runtime.connectDb();
    await runtime.mongoose.models.SystemGrant.createIndexes();
    const result = await runtime.bootstrap.bootstrap({
      slug: args.slug,
      name: args.name,
      admin: {
        name: args['admin-name'] || args.name,
        username: args.username,
        email: args.email,
        password,
        confirm_password: password,
      },
    });

    console.log(
      JSON.stringify(
        {
          tenantId: result.tenant._id,
          tenantSlug: result.tenant.slug,
          initialAdminId: result.initialAdmin._id.toString(),
          initialAdminEmail: result.initialAdmin.email,
          platformCapability: 'manage:tenants',
        },
        null,
        2,
      ),
    );
  } finally {
    await runtime.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  });
}

module.exports = { loadRuntime, main, parseArgs, usage };
