#!/usr/bin/env node
const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });

function parseArgs(argv = process.argv.slice(2)) {
  const values = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      values.help = true;
      continue;
    }
    if (argument === '--dry-run') {
      values.dryRun = true;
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
    'node config/promote-platform-admin.js --email <email> --dry-run',
    'node config/promote-platform-admin.js --email <email>',
    '',
    'Explicitly promote one User to LoreHelm Platform Admin by email.',
    'Creates a direct USER global manage:tenants grant, then reconciles',
    'current platform-only capabilities. Tenant ADMIN role is never auto-selected.',
  ].join('\n');
}

function loadRuntime() {
  const mongoose = require('mongoose');
  const { createModels } = require('@lorehelm/data-schemas');
  const { closeCliRuntime } = require('./closeCli');

  createModels(mongoose);

  const { connectDb } = require('~/db/connect');
  const db = require('~/models');

  return {
    db,
    mongoose,
    connectDb,
    close: closeCliRuntime,
  };
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

async function promotePlatformAdmin({ email, dryRun = false }, db) {
  const { PrincipalType } = require('@lorehelm/data-provider');
  const {
    runAsSystem,
    SystemCapabilities,
    PlatformOnlyCapabilities,
    PlatformAdminAnchorCapability,
    PlatformAdminReconcileCapabilities,
  } = require('@lorehelm/data-schemas');

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    throw new Error('email is required');
  }

  return runAsSystem(async () => {
    const users = await db.findUsers({ email: normalizedEmail }, '_id email tenantId');
    if (users.length === 0) {
      throw new Error(`User not found: ${normalizedEmail}`);
    }
    if (users.length > 1) {
      throw new Error(
        `Multiple users share email ${normalizedEmail}; promotion requires a unique User`,
      );
    }

    const user = users[0];
    const grants = await db.getCapabilitiesForPrincipal({
      principalType: PrincipalType.USER,
      principalId: user._id,
    });
    const currentPlatformGrants = uniqueSorted(
      grants
        .map((grant) => grant.capability)
        .filter((capability) => PlatformOnlyCapabilities.includes(capability)),
    );
    const targetCapabilities = [
      PlatformAdminAnchorCapability,
      ...PlatformAdminReconcileCapabilities,
    ];
    const willAdd = uniqueSorted(
      targetCapabilities.filter((capability) => !currentPlatformGrants.includes(capability)),
    );

    const report = {
      dryRun,
      email: user.email,
      userId: user._id.toString(),
      tenantId: user.tenantId,
      currentPlatformGrants,
      willAdd,
    };

    if (dryRun) {
      return report;
    }

    const alreadyHasAnchor = currentPlatformGrants.includes(PlatformAdminAnchorCapability);
    if (!alreadyHasAnchor) {
      const granted = await db.grantCapability({
        principalType: PrincipalType.USER,
        principalId: user._id,
        capability: SystemCapabilities.MANAGE_TENANTS,
        grantedBy: user._id,
      });
      if (!granted.grant) {
        throw new Error('Platform manage:tenants grant could not be created');
      }
    }

    const reconcile = await db.reconcilePlatformCapabilities({ dryRun: false });
    const after = await db.getCapabilitiesForPrincipal({
      principalType: PrincipalType.USER,
      principalId: user._id,
    });

    return {
      ...report,
      manageTenantsCreated: !alreadyHasAnchor,
      currentPlatformGrants: uniqueSorted(
        after
          .map((grant) => grant.capability)
          .filter((capability) => PlatformOnlyCapabilities.includes(capability)),
      ),
      reconcile,
    };
  });
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return;
  }
  if (!args.email) {
    throw new Error(usage());
  }

  const runtime = loadRuntime();
  try {
    await runtime.connectDb();
    if (!args.dryRun) {
      await runtime.mongoose.models.SystemGrant.createIndexes();
    }
    const result = await promotePlatformAdmin(
      { email: args.email, dryRun: args.dryRun === true },
      runtime.db,
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await runtime.close();
  }
}

if (require.main === module) {
  main()
    .then(async () => {
      process.exit(0);
    })
    .catch(async (error) => {
      console.error(error instanceof Error ? error.stack : error);
      try {
        const { closeCliRuntime } = require('./closeCli');
        await closeCliRuntime();
      } catch {
        // Best-effort shutdown on failure.
      }
      process.exit(1);
    });
}

module.exports = { parseArgs, usage, promotePlatformAdmin, loadRuntime, main };
