import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const outputPath = resolve(root, 'packages/api/src/modelServices/catalog/models.json');
const urls = ['https://models.dev/models.json', 'https://models.dev/api.json'];
const limit = 32 * 1024 * 1024;
const namespaces = new Map([
  ['deepseek-ai', 'deepseek'],
  ['qwen', 'alibaba'],
  ['z-ai', 'zhipuai'],
  ['zai', 'zhipuai'],
  ['bytedance', 'bytedance-seed'],
  ['meta-llama', 'meta'],
]);
const unsafe = new Set(['__proto__', 'constructor', 'prototype']);
const keys = ['reasoning', 'tools', 'vision', 'audio', 'video', 'embedding', 'rerank'];

export function normalizeModelId(value) {
  if (typeof value !== 'string' || value.length > 256) return;
  const normalized = value.trim().toLowerCase().replaceAll('_', '-');
  if (
    !normalized ||
    /[\s\\?#]/.test(normalized) ||
    normalized.split('/').some((part) => !part || unsafe.has(part))
  )
    return;
  const [namespace, ...tail] = normalized.split('/');
  return tail.length ? [namespaces.get(namespace) ?? namespace, ...tail].join('/') : namespace;
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function capabilities(model) {
  const result = {};
  for (const key of ['reasoning', 'tool_call']) {
    if (model[key] !== undefined && typeof model[key] !== 'boolean')
      throw new Error(`Invalid model ${key} declaration`);
  }
  if (typeof model.reasoning === 'boolean') result.reasoning = model.reasoning;
  if (typeof model.tool_call === 'boolean') result.tools = model.tool_call;
  if (object(model.modalities) && Array.isArray(model.modalities.input)) {
    const input = model.modalities.input;
    if (!input.every((value) => typeof value === 'string'))
      throw new Error('Invalid model input modalities');
    result.vision = input.includes('image');
    result.audio = input.includes('audio');
    result.video = input.includes('video');
  }
  if (typeof model.type === 'string') {
    result.embedding = model.type === 'embedding';
    result.rerank = model.type === 'reranking' || model.type === 'rerank';
  }
  return result;
}

function variantKeys(id) {
  return (
    id
      .match(/(?:^|[-/:])(?:\d+(?:[.-]\d+)?[bt]|distill|abliterated|uncensored)(?=$|[-/:])/g)
      ?.map((value) => value.replace(/^[-/:]/, '')) ?? []
  );
}

function compatibleIdentity(id, canonical) {
  const source = new Set(variantKeys(id));
  const variants = new Set(variantKeys(canonical));
  return source.size === variants.size && [...source].every((variant) => variants.has(variant));
}

function consensus(declarations) {
  return Object.fromEntries(
    keys.flatMap((key) => {
      const values = new Set(
        declarations.flatMap((entry) => (typeof entry[key] === 'boolean' ? [entry[key]] : [])),
      );
      return values.size === 1 ? [[key, [...values][0]]] : [];
    }),
  );
}

export function buildCatalog(
  canonical,
  providers,
  sources,
  generatedAt = new Date().toISOString(),
) {
  if (!object(canonical) || !object(providers)) throw new Error('Catalog root must be an object');
  const canonicalRows = Object.entries(canonical);
  const providerRows = Object.entries(providers);
  if (canonicalRows.length < 100 || providerRows.length < 10)
    throw new Error('Catalog unexpectedly small');
  const groups = new Map();
  const canonicalAliases = new Map();
  const families = new Set(canonicalRows.map(([id]) => normalizeModelId(id)?.split('/')[0]));
  for (const [key, model] of canonicalRows) {
    if (!object(model) || model.id !== key) throw new Error('Invalid canonical model identity');
    const id = normalizeModelId(key);
    if (!id) throw new Error('Invalid canonical model ID');
    const declaration = capabilities(model);
    const aliases = new Set([id, id.split('/').at(-1)]);
    groups.set(id, { id, aliases, canonical: declaration, declarations: [], reference: urls[0] });
    for (const alias of aliases) {
      const matches = canonicalAliases.get(alias) ?? new Set();
      matches.add(id);
      canonicalAliases.set(alias, matches);
    }
  }
  let providerModels = 0;
  let rejectedCanonicalMappings = 0;
  for (const [provider, data] of providerRows) {
    if (!normalizeModelId(provider) || !object(data) || !object(data.models))
      throw new Error('Invalid provider catalog');
    for (const [key, model] of Object.entries(data.models)) {
      providerModels++;
      if (!object(model) || model.id !== key) throw new Error('Invalid provider model identity');
      const rawId = normalizeModelId(key);
      if (!rawId) throw new Error('Invalid provider model ID');
      const specified = normalizeModelId(model.canonical_model_id);
      const compatible = specified && compatibleIdentity(rawId, specified);
      if (specified && !compatible) rejectedCanonicalMappings++;
      const matches = canonicalAliases.get(rawId);
      const unique = matches?.size === 1 ? [...matches][0] : undefined;
      const id = compatible ? specified : (unique ?? rawId);
      const group = groups.get(id) ?? {
        id,
        aliases: new Set([id]),
        declarations: [],
        reference: urls[1],
      };
      group.aliases.add(rawId);
      const namespace = rawId.split('/');
      if (namespace.length === 2 && families.has(namespace[0])) group.aliases.add(namespace[1]);
      if (!rawId.includes('/')) group.aliases.add(`${provider}/${rawId}`);
      group.declarations.push(capabilities(model));
      groups.set(id, group);
    }
  }
  if (providerModels < 1000 || providerModels > 100000)
    throw new Error('Provider model count outside accepted bounds');
  const models = [...groups.values()]
    .map((group) => ({
      id: group.id,
      canonical: Boolean(group.canonical),
      aliases: [...group.aliases].filter((id) => !/^ep-/.test(id)).sort(),
      capabilities: group.canonical ?? consensus(group.declarations),
      reference: group.reference,
    }))
    .filter((entry) => Object.keys(entry.capabilities).length > 0)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (models.length < 1000) throw new Error('Resolved model identity count unexpectedly small');
  return {
    version: 1,
    generatedAt,
    sources,
    counts: {
      canonicalModels: canonicalRows.length,
      providers: providerRows.length,
      providerModels,
      identities: models.length,
      rejectedCanonicalMappings,
    },
    models,
  };
}

async function readSource(path, url) {
  const bytes = path
    ? await readFile(resolve(path))
    : execFileSync(
        'curl',
        [
          '--fail',
          '--location',
          '--silent',
          '--show-error',
          '--max-time',
          '60',
          '--max-filesize',
          String(limit),
          url,
        ],
        { maxBuffer: limit, env: process.env },
      );
  if (bytes.length === 0 || bytes.length > limit)
    throw new Error('Catalog payload size outside accepted bounds');
  return {
    value: JSON.parse(bytes.toString('utf8')),
    source: { url, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length },
  };
}

export async function synchronize({ canonicalPath, providersPath, output = outputPath } = {}) {
  const proxyConfigured = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
  ].some((key) => Boolean(process.env[key]));
  process.stdout.write(
    `Catalog sync: proxy environment ${proxyConfigured ? 'present and inherited' : 'absent'}; NO_PROXY ${process.env.NO_PROXY || process.env.no_proxy ? 'present' : 'absent'}\n`,
  );
  const canonical = await readSource(canonicalPath, urls[0]);
  const providers = await readSource(providersPath, urls[1]);
  const catalog = buildCatalog(canonical.value, providers.value, [
    canonical.source,
    providers.source,
  ]);
  const body = `${JSON.stringify(catalog, null, 2)}\n`;
  if (Buffer.byteLength(body) > limit || !Number.isFinite(Date.parse(catalog.generatedAt)))
    throw new Error('Invalid generated catalog');
  const target = resolve(output);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(temporary, body, { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  process.stdout.write(`${JSON.stringify(catalog.counts)}\n`);
  return catalog.counts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  synchronize({
    canonicalPath: value('--canonical'),
    providersPath: value('--providers'),
    output: value('--output'),
  }).catch((error) => {
    process.stderr.write(`Catalog sync failed; previous snapshot preserved: ${error.message}\n`);
    process.exitCode = 1;
  });
}
