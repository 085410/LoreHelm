const { parseWikiCitation } = require('../../src/utils/ontology');

test('repairs a shortened model citation into the selected source and exact Wiki page', () => {
  const href = '/?source=lorepier-default&page=concept%2Ffeijiawan-zongting';
  expect(parseWikiCitation(href)).toEqual({
    source: 'lorepier-default',
    page: 'concept/feijiawan-zongting',
  });
});

test.each([
  'https://external.example/?source=lorepier-default&page=concept%2Fair',
  '//external.example/?source=lorepier-default&page=concept%2Fair',
  '/?source=lorepier-default&page=..%2Fsecret',
  '/?source=lorepier-default&page=concept%2F%252e',
  '/?source=lorepier-default&page=concept%5Csecret',
  '/?source=lorepier-default&page=concept%2Fair&source=another',
  '/?source=lorepier-default&page=concept%2Fair&page=concept%2Fother',
  '/files/user/file.pdf',
])('leaves unrelated or invalid URLs unchanged: %s', (href) => {
  expect(parseWikiCitation(href)).toBeUndefined();
});

test('recognizes an absolute citation only on the current LoreHelm origin', () => {
  const host = 'https://chat.example.test';
  expect(
    parseWikiCitation(host + '/remote-knowledge?source=team&page=entity%2FHarness', host),
  ).toEqual({ source: 'team', page: 'entity/Harness' });
  expect(
    parseWikiCitation(
      'https://other.example.test/remote-knowledge?source=team&page=entity%2FHarness',
      host,
    ),
  ).toBeUndefined();
});
