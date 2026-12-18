import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { modelMetadataSchema } from '@lorehelm/data-provider';
import { lookupModelRegistry, modelRegistryInfo } from '~/modelServices/registry';

const root = resolve(__dirname, '../../../..');
const synchronize = resolve(root, 'scripts/model-catalog/sync.mjs');

describe('provider-independent model capability registry', () => {
  test('ships a licensed, reproducible catalog spanning thousands of provider declarations', () => {
    expect(modelRegistryInfo.counts.canonicalModels).toBeGreaterThanOrEqual(100);
    expect(modelRegistryInfo.counts.providerModels).toBeGreaterThanOrEqual(1000);
    expect(modelRegistryInfo.counts.providers).toBeGreaterThanOrEqual(100);
    expect(modelRegistryInfo.counts.identities).toBeGreaterThanOrEqual(1000);
    expect(modelRegistryInfo.sources).toHaveLength(2);
    expect(modelRegistryInfo.sources.every((source) => /^[a-f0-9]{64}$/.test(source.sha256))).toBe(
      true,
    );
    expect(
      readFileSync(
        resolve(root, 'packages/api/src/modelServices/catalog/LICENSE.models.dev'),
        'utf8',
      ),
    ).toContain('MIT License');
  });

  test.each([
    ['DeepSeek-R1-0528', true, true],
    ['DeepSeek-R1-0528-Qwen3-8B', true, false],
    ['DeepSeek-R1-Distill-Qwen-14B', true, true],
    ['DeepSeek-V3', false, true],
    ['DeepSeek-V3.2', true, true],
    ['DeepSeek-V4-Flash', true, true],
    ['deepseek-v4-pro-ga-260813', true, true],
    ['glm-5-3-flash-260828', true, true],
    ['doubao-seed-2-1-pro-260628', true, true],
    ['openai/gpt-5.6-luna', true, true],
    ['qwen/qwen3.8-flash', true, true],
  ])(
    'recognizes exact model identity %s without changing its request ID',
    (model, reasoning, tools) => {
      const result = lookupModelRegistry(model);
      expect(result?.capabilities.reasoning?.supported).toBe(reasoning);
      expect(result?.capabilities.tools?.supported).toBe(tools);
      expect(result && modelMetadataSchema.safeParse(result).success).toBe(true);
      expect(result?.capabilities.tools?.source).toBe('CATALOG');
    },
  );

  test('keeps distilled parameter sizes distinct and refuses invented variants', () => {
    expect(lookupModelRegistry('deepseek-r1-0528-qwen3-8b')?.capabilities.tools?.supported).toBe(
      false,
    );
    expect(lookupModelRegistry('deepseek-r1-0528')?.capabilities.tools?.supported).toBe(true);
    expect(lookupModelRegistry('deepseek-r1-distill-qwen-14b')).toBeDefined();
    expect(lookupModelRegistry('deepseek-r1-distill-qwen-16b')).toBeUndefined();
    expect(lookupModelRegistry('deepseek-v4-pro-ga-260814')).toBeUndefined();
    expect(modelRegistryInfo.counts.rejectedCanonicalMappings).toBeGreaterThan(0);
  });

  test('uses only declared input modalities and explicit embedding/reranker classification', () => {
    expect(lookupModelRegistry('BAAI/bge-m3')?.capabilities.embedding?.supported).toBe(true);
    expect(lookupModelRegistry('BAAI/bge-m3')?.capabilities.tools?.supported).toBe(false);
    expect(lookupModelRegistry('BAAI/bge-reranker-v2-m3')?.capabilities.rerank?.supported).toBe(
      true,
    );
    expect(lookupModelRegistry('glm-5-3-flash-260828')?.capabilities.vision?.supported).toBe(true);
    expect(lookupModelRegistry('glm-5-3-flash-260828')?.capabilities.video?.supported).toBe(true);
  });

  test('does not transfer context limits, native search, transport protocols or mutable state', () => {
    const result = lookupModelRegistry('deepseek-v4-flash');
    expect(result?.capacities).toEqual({});
    expect(result?.capabilities.webSearch).toBeUndefined();
    expect(result).not.toHaveProperty('protocols');
    if (result?.capabilities.tools) result.capabilities.tools.supported = false;
    expect(lookupModelRegistry('deepseek-v4-flash')?.capabilities.tools?.supported).toBe(true);
  });

  test.each([
    'brand-new-unknown-llm',
    'unknown-vendor/deepseek-v4-flash',
    'gemini-3-1-pro',
    'ep-20261022123456-abcdef',
    '__proto__',
    'deepseek-v4-flash?tools=true',
    'deepseek-v4-flash/../glm-5',
  ])('preserves unconfirmed identities and ambiguous aliases: %s', (model) => {
    expect(lookupModelRegistry(model)).toBeUndefined();
  });

  test('allows controlled aggregator prefixes and explicit opaque endpoint identity', () => {
    expect(
      lookupModelRegistry('openrouter/deepseek/deepseek-v4-flash')?.capabilities.tools?.supported,
    ).toBe(true);
    expect(lookupModelRegistry('deepseek-ai/DeepSeek-V3.2')?.capabilities.tools?.supported).toBe(
      true,
    );
    expect(lookupModelRegistry('ep-private', 'glm-5.3-flash')?.capabilities.tools?.supported).toBe(
      true,
    );
    expect(lookupModelRegistry('deepseek-v4-flash', 'unknown-explicit-identity')).toBeUndefined();
  });
});

describe('model catalog synchronization', () => {
  const temporary: string[] = [];
  afterEach(() =>
    temporary.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })),
  );

  function fixture(): { directory: string; canonical: string; providers: string; output: string } {
    const directory = mkdtempSync(resolve(root, '.git/catalog-test-'));
    temporary.push(directory);
    const canonical = resolve(directory, 'canonical.json');
    const providers = resolve(directory, 'providers.json');
    const output = resolve(directory, 'snapshot.json');
    const models = Object.fromEntries(
      Array.from({ length: 1000 }, (_, index) => {
        const id = `test/model-${index}`;
        return [id, { id, tool_call: true, reasoning: false, modalities: { input: ['text'] } }];
      }),
    );
    writeFileSync(canonical, JSON.stringify(models));
    writeFileSync(
      providers,
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [`provider-${index}`, { models }]),
        ),
      ),
    );
    return { directory, canonical, providers, output };
  }

  test('validates local fixture schemas and atomically replaces a snapshot without network calls', () => {
    const paths = fixture();
    writeFileSync(paths.output, 'previous');
    const output = execFileSync(
      process.execPath,
      [
        synchronize,
        '--canonical',
        paths.canonical,
        '--providers',
        paths.providers,
        '--output',
        paths.output,
      ],
      { encoding: 'utf8' },
    );
    expect(output).toContain('"providerModels":10000');
    const snapshot = JSON.parse(readFileSync(paths.output, 'utf8'));
    expect(snapshot.models).toHaveLength(1000);
    expect(snapshot.models[0].capabilities).toEqual({
      reasoning: false,
      tools: true,
      vision: false,
      audio: false,
      video: false,
    });
    expect(snapshot.sources[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  test.each([
    '{}',
    '{broken',
    JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [
          `test/model-${index}`,
          { id: `test/model-${index}`, tool_call: 'maybe' },
        ]),
      ),
    ),
  ])('failed synchronization preserves the previous snapshot', (invalid) => {
    const paths = fixture();
    writeFileSync(paths.output, 'previous-stable-version');
    writeFileSync(paths.canonical, invalid);
    const result = spawnSync(
      process.execPath,
      [
        synchronize,
        '--canonical',
        paths.canonical,
        '--providers',
        paths.providers,
        '--output',
        paths.output,
      ],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('previous snapshot preserved');
    expect(readFileSync(paths.output, 'utf8')).toBe('previous-stable-version');
  });
});
