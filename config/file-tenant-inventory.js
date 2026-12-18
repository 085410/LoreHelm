/**
 * Read-only File tenant inventory for M2.1B1.
 *
 * Raw collections are intentional: a global inventory must not inherit
 * ambient Tenant ALS filters. This script never writes business data.
 */
const path = require('path');
const mongoose = require('mongoose');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');

const normalizeTenantId = (value) => {
  const tenantId = value?.toString?.().trim();
  return tenantId || null;
};

function classifyFileTenant(file, ownerUsers = []) {
  if (normalizeTenantId(file.tenantId)) {
    return 'RESOLVED';
  }

  const tenantCandidates = new Set(
    ownerUsers.map((user) => normalizeTenantId(user.tenantId)).filter(Boolean),
  );
  if (tenantCandidates.size === 1) {
    return 'RESOLVABLE';
  }
  if (tenantCandidates.size > 1) {
    return 'AMBIGUOUS';
  }
  return 'UNRESOLVED';
}

async function inspectFileTenants() {
  await connect();
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Mongo connection is not ready');
  }

  /* Use native collections so invoking the report cannot trigger Mongoose
   * model initialization, collection creation, or index synchronization. */
  const filesCollection = db.collection('files');
  const usersCollection = db.collection('users');
  const files = await filesCollection
    .find({}, { projection: { _id: 0, file_id: 1, user: 1, tenantId: 1 } })
    .sort({ file_id: 1 })
    .toArray();
  const ownerIds = [
    ...new Map(
      files.filter((file) => file.user).map((file) => [file.user.toString(), file.user]),
    ).values(),
  ];
  const users = ownerIds.length
    ? await usersCollection
        .find({ _id: { $in: ownerIds } }, { projection: { _id: 1, tenantId: 1 } })
        .toArray()
    : [];
  const usersByOwner = new Map();
  for (const user of users) {
    const ownerId = user._id.toString();
    const records = usersByOwner.get(ownerId) ?? [];
    records.push(user);
    usersByOwner.set(ownerId, records);
  }

  const records = files.map((file) => {
    const ownerUserId = file.user?.toString?.() ?? null;
    return {
      fileId: file.file_id ?? null,
      ownerUserId,
      status: classifyFileTenant(file, usersByOwner.get(ownerUserId) ?? []),
    };
  });
  const statusCounts = records.reduce((counts, record) => {
    counts[record.status] = (counts[record.status] ?? 0) + 1;
    return counts;
  }, {});

  return {
    mode: 'read-only',
    counts: {
      total: records.length,
      withTenantId: statusCounts.RESOLVED ?? 0,
      withoutTenantId: records.length - (statusCounts.RESOLVED ?? 0),
      resolution: {
        RESOLVED: statusCounts.RESOLVED ?? 0,
        RESOLVABLE: statusCounts.RESOLVABLE ?? 0,
        AMBIGUOUS: statusCounts.AMBIGUOUS ?? 0,
        UNRESOLVED: statusCounts.UNRESOLVED ?? 0,
      },
    },
    records,
  };
}

if (require.main === module) {
  inspectFileTenants()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { classifyFileTenant, inspectFileTenants };
