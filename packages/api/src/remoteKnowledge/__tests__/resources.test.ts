import { RemoteKnowledgeError } from '../config';
import {
  remoteWikiAssetPath,
  remoteWikiHasReference,
  createRemoteWikiResourceCache,
} from '../resources';

const reference = 'resource://AbCdEfGhIjKlMnOpQrStUv';
const original = `# 说明\n\n![表格](${reference})\n\n| 名称 | 数值 |\n|---|---|\n| 氯仿 | 102 |`;
const config = { baseUrl: 'http://127.0.0.1:4280', publicUrl: 'https://lorepier.example.test' };
const capability = 'https://lorepier.example.test/r/AbCdEfGhIjKlMnOpQrStUv';
const render = (content: string) => `<wiki_page>\n<content>\n${content}\n</content>\n</wiki_page>`;

describe('page-bound image capability bridge', () => {
  test('allows only a capability replacing an exact resource token in the unchanged body', () => {
    expect(
      remoteWikiAssetPath(
        original,
        render(original.replace(reference, capability)),
        reference,
        config,
      ),
    ).toBe('/r/AbCdEfGhIjKlMnOpQrStUv');
    expect(remoteWikiHasReference(original, reference)).toBe(true);
    expect(remoteWikiHasReference(original, reference.slice(0, -1))).toBe(false);
  });

  test.each([
    'http://169.254.169.254/r/AbCdEfGhIjKlMnOpQrStUv',
    'https://other.example.test/r/AbCdEfGhIjKlMnOpQrStUv',
    'https://lorepier.example.test/api/v1/knowledge/another-document/preview',
    'https://lorepier.example.test/r/AbCdEfGhIjKlMnOpQrStUv?other=value',
    'https://user:password@lorepier.example.test/r/AbCdEfGhIjKlMnOpQrStUv',
    reference,
  ])('rejects non-capability or foreign target %s', (url) => {
    expect(() =>
      remoteWikiAssetPath(original, render(original.replace(reference, url)), reference, config),
    ).toThrow(RemoteKnowledgeError);
  });

  test('rejects a missing reference, truncation, or altered surrounding content', () => {
    expect(() =>
      remoteWikiAssetPath(
        original,
        render(original.replace(reference, capability)),
        `${reference}Suffix`,
        config,
      ),
    ).toThrow('REMOTE_KNOWLEDGE_ASSET_NOT_FOUND');
    expect(() =>
      remoteWikiAssetPath(
        original,
        render(original.replace(reference, capability).slice(0, -20)),
        reference,
        config,
      ),
    ).toThrow('REMOTE_KNOWLEDGE_ASSET_NOT_FOUND');
    expect(() =>
      remoteWikiAssetPath(
        original,
        render(original.replace(reference, capability).replace('102', '999')),
        reference,
        config,
      ),
    ).toThrow('REMOTE_KNOWLEDGE_ASSET_NOT_FOUND');
  });

  test('handles multiple references and embedded content tags without accepting extra content', () => {
    const second = 'resource://AnotherResourceHandle000';
    const body = `${original}\n<content>an example</content>\n![图二](${second})`;
    const rendered = render(body.replace(reference, capability).replace(second, capability));
    expect(remoteWikiAssetPath(body, rendered, second, config)).toBe('/r/AbCdEfGhIjKlMnOpQrStUv');
    expect(() =>
      remoteWikiAssetPath(body, `${rendered}\n<content>injected\n</content>`, second, config),
    ).toThrow();
  });
});

describe('actor and version scoped resource-page cache', () => {
  test('coalesces concurrent reads of the same actor and page version', async () => {
    const read = jest.fn(async () => 'signed page');
    const cache = createRemoteWikiResourceCache();
    const result = await Promise.all([
      cache('tenant/user/page/version', read),
      cache('tenant/user/page/version', read),
    ]);
    expect(result).toEqual(['signed page', 'signed page']);
    expect(read).toHaveBeenCalledTimes(1);
    await cache('tenant/another-user/page/version', read);
    await cache('tenant/user/page/new-version', read);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('expires signed capability results and retries failures', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    const read = jest.fn(async () => 'signed page');
    const cache = createRemoteWikiResourceCache();
    try {
      await cache('page', read);
      clock.mockReturnValue(46_001);
      await cache('page', read);
      expect(read).toHaveBeenCalledTimes(2);
      const failed = jest.fn(async (): Promise<string> => {
        throw new Error('transient');
      });
      await expect(cache('failed', failed)).rejects.toThrow('transient');
      await cache('failed', read);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });
});
