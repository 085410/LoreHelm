#!/usr/bin/env node
const path = require('path');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });

const BAN_LOG_PREFIX = 'BANS:';
const BAN_CACHE_PREFIX = 'ban:';
const LOGS_COLLECTION = 'logs';
const MANUAL_BAN_SOURCE = 'manual';
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

function parseArgs(argv = process.argv.slice(2)) {
  const values = { dryRun: false };
  for (const argument of argv) {
    if (argument === '--help' || argument === '-h') {
      values.help = true;
      continue;
    }
    if (argument === '--dry-run') {
      values.dryRun = true;
      continue;
    }
    throw new Error(`Unexpected argument: ${argument}`);
  }
  return values;
}

function usage() {
  return [
    'Usage:',
    'node config/cleanup-automatic-bans.js --dry-run',
    'node config/cleanup-automatic-bans.js',
    '',
    'Lists or deletes LoreHelm automatic violation ban records in the Keyv',
    '`logs` collection (BANS:<id> and ban:<id>).',
    '',
    'Deletes:',
    '- application-layer IP bans',
    '- automatic user-key violation bans (records without source=manual)',
    '',
    'Does not delete:',
    '- explicit manual user bans (source=manual, from npm run ban-user)',
    '- other `logs` keys (for example ENCODED_DOMAINS)',
    '- User documents / explicit account fields',
    '- Tenant documents / Tenant status',
    '- file-based violation telemetry (data/logs.json, data/violations.json)',
  ].join('\n');
}

function loadRuntime() {
  const mongoose = require('mongoose');
  const { closeCliRuntime } = require('./closeCli');
  const { connectDb } = require('~/db/connect');

  return {
    mongoose,
    connectDb,
    close: closeCliRuntime,
  };
}

function isBanStoreKey(key) {
  return typeof key === 'string' && (key.startsWith(BAN_LOG_PREFIX) || key.startsWith(BAN_CACHE_PREFIX));
}

function parseBanPayload(value) {
  if (value == null) {
    return {};
  }

  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return {};
    }
  }

  if (parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'value')) {
    const inner = parsed.value;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, expires: parsed.expires };
    }
    return { expires: parsed.expires };
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed;
  }

  return {};
}

function classifyBanKey(key) {
  if (!isBanStoreKey(key)) {
    return null;
  }

  const store = key.startsWith(BAN_LOG_PREFIX) ? 'banLog' : 'banCache';
  const rest = key.startsWith(BAN_LOG_PREFIX)
    ? key.slice(BAN_LOG_PREFIX.length)
    : key.slice(BAN_CACHE_PREFIX.length);

  if (rest.startsWith('ban_cache:ip:')) {
    return { store, kind: 'ip', id: rest.slice('ban_cache:ip:'.length), cached: true };
  }
  if (rest.startsWith('ban_cache:user:')) {
    return { store, kind: 'user', id: rest.slice('ban_cache:user:'.length), cached: true };
  }
  if (IPV4_PATTERN.test(rest) || rest.includes(':')) {
    return { store, kind: 'ip', id: rest, cached: false };
  }
  if (OBJECT_ID_PATTERN.test(rest)) {
    return { store, kind: 'user', id: rest, cached: false };
  }

  return { store, kind: 'user', id: rest, cached: false };
}

function isActiveBan(doc, payload, now = Date.now()) {
  if (doc?.expiresAt instanceof Date) {
    return doc.expiresAt.getTime() > now;
  }
  const expiresAt = Number(payload?.expiresAt ?? payload?.expires);
  if (!expiresAt || Number.isNaN(expiresAt)) {
    return true;
  }
  return expiresAt > now;
}

function isManualBan(payload) {
  return payload?.source === MANUAL_BAN_SOURCE;
}

function summarizeBanDocument(doc, now = Date.now()) {
  const classification = classifyBanKey(doc.key);
  if (!classification) {
    return null;
  }

  const payload = parseBanPayload(doc.value);
  const manual = classification.kind === 'user' && isManualBan(payload);
  return {
    key: doc.key,
    store: classification.store,
    kind: classification.kind,
    id: classification.id,
    cached: classification.cached,
    type: payload.type ?? null,
    source: payload.source ?? null,
    manual,
    violation_count: payload.violation_count ?? null,
    user_id: payload.user_id ?? null,
    active: isActiveBan(doc, payload, now),
  };
}

async function inspectAutomaticBans(logsCollection, { now = Date.now() } = {}) {
  const documents = await logsCollection.find({ key: { $regex: /^(BANS:|ban:)/ } }).toArray();
  const records = [];
  for (const document of documents) {
    const summary = summarizeBanDocument(document, now);
    if (summary) {
      records.push(summary);
    }
  }

  const ipBans = records.filter((record) => record.kind === 'ip');
  const userBans = records.filter((record) => record.kind === 'user');
  const automaticUserBans = userBans.filter((record) => !record.manual);
  const manualUserBans = userBans.filter((record) => record.manual);
  const automaticRecords = records.filter((record) => record.kind === 'ip' || !record.manual);

  return {
    ipBans,
    userBans,
    automaticUserBans,
    manualUserBans,
    activeIpBans: ipBans.filter((record) => record.active),
    activeAutomaticUserBans: automaticUserBans.filter((record) => record.active),
    activeManualUserBans: manualUserBans.filter((record) => record.active),
    activeUserBans: automaticUserBans.filter((record) => record.active),
    keys: automaticRecords.map((record) => record.key),
  };
}

async function cleanupAutomaticBans(logsCollection, { dryRun = false, now = Date.now() } = {}) {
  const inspection = await inspectAutomaticBans(logsCollection, { now });
  const result = {
    dryRun,
    activeIpBans: inspection.activeIpBans,
    activeAutomaticUserBans: inspection.activeAutomaticUserBans,
    activeManualUserBans: inspection.activeManualUserBans,
    activeUserBans: inspection.activeUserBans,
    ipBans: inspection.ipBans,
    automaticUserBans: inspection.automaticUserBans,
    manualUserBans: inspection.manualUserBans,
    userBans: inspection.userBans,
    deletedCount: 0,
  };

  if (dryRun || inspection.keys.length === 0) {
    return result;
  }

  const deleted = await logsCollection.deleteMany({ key: { $in: inspection.keys } });
  result.deletedCount = deleted.deletedCount ?? 0;
  return result;
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return;
  }

  const runtime = loadRuntime();
  try {
    await runtime.connectDb();
    const logsCollection = runtime.mongoose.connection.db.collection(LOGS_COLLECTION);
    const result = await cleanupAutomaticBans(logsCollection, { dryRun: args.dryRun === true });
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

module.exports = {
  parseArgs,
  usage,
  isBanStoreKey,
  classifyBanKey,
  parseBanPayload,
  isActiveBan,
  summarizeBanDocument,
  inspectAutomaticBans,
  cleanupAutomaticBans,
  isManualBan,
  loadRuntime,
  main,
};
