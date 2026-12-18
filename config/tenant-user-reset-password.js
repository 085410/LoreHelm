#!/usr/bin/env node
const { loadRuntime } = require('./tenant-bootstrap');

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
    'npm run tenant:user:reset-password -- \\',
    '  --slug <tenant-slug> \\',
    '  --email <local-user-email> \\',
    '  --password-env <ENV_VAR>',
    '',
    'The Tenant must exist and be ACTIVE.',
    'Prefer --password-env to avoid placing a password in shell history.',
  ].join('\n');
}

async function resetTenantUserPassword(input, runtime) {
  const tenant = await runtime.tenantResolver.resolveActiveBySlug(input.slug);

  return await runtime.tenantStorage.run({ tenantId: tenant._id }, async () => {
    const user = await runtime.db.findUser(
      { email: input.email },
      '_id email role tenantId provider',
    );
    if (!user || user.tenantId !== tenant._id || user.provider !== 'local') {
      throw new Error('Local user was not found in the resolved Tenant');
    }

    const updated = await runtime.setLocalPassword(user._id, input.password);
    if (
      !updated ||
      updated.tenantId !== tenant._id ||
      updated.email !== user.email ||
      updated.role !== user.role
    ) {
      throw new Error('Local password update could not be verified');
    }

    const { getLoginAttemptKey } = require('@lorehelm/api');
    await runtime.db.clearLoginFailures(getLoginAttemptKey(tenant._id, user.email));

    return {
      tenantId: tenant._id,
      tenantSlug: tenant.slug,
      userId: user._id.toString(),
      email: user.email,
      role: user.role,
    };
  });
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return;
  }

  const password = args['password-env'] ? env[args['password-env']] : undefined;
  if (!args.slug || !args.email || !password) {
    throw new Error(usage());
  }

  const runtime = loadRuntime();
  try {
    const { loginSchema } = require('~/strategies/validators');
    const validation = loginSchema.safeParse({ email: args.email, password });
    if (!validation.success) {
      throw new Error('Email or password does not satisfy the Local authentication policy');
    }

    await runtime.connectDb();
    const result = await resetTenantUserPassword(
      {
        slug: args.slug,
        email: validation.data.email,
        password: validation.data.password,
      },
      runtime,
    );
    console.log(JSON.stringify({ ...result, passwordReset: true }, null, 2));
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

module.exports = { main, parseArgs, resetTenantUserPassword, usage };
