const { test, expect, beforeEach } = require('@jest/globals');
const { readOntologySources, writeOntologySources } = require('../../src/utils/ontology');
const { getChatCapabilityScope } = require('../../src/utils/chatCapabilities');

beforeEach(() => localStorage.clear());

test('normal chat choices survive refresh and stay isolated by tenant, user, and conversation', () => {
  const owner = getChatCapabilityScope({ id: 'user-a', tenantId: 'tenant-a' });
  writeOntologySources(owner, 'conversation-a', ['lorepier-default', 'environmental-documents']);
  expect(readOntologySources(owner, 'conversation-a')).toEqual([
    'lorepier-default',
    'environmental-documents',
  ]);
  expect(readOntologySources(owner, 'conversation-b')).toEqual([]);
  expect(
    readOntologySources(
      getChatCapabilityScope({ id: 'user-b', tenantId: 'tenant-a' }),
      'conversation-a',
    ),
  ).toEqual([]);
  expect(
    readOntologySources(
      getChatCapabilityScope({ id: 'user-a', tenantId: 'tenant-b' }),
      'conversation-a',
    ),
  ).toEqual([]);
  expect(readOntologySources(undefined, 'conversation-a')).toEqual([]);
});

test('disabling persists an explicit empty selection and never expands to every source', () => {
  writeOntologySources('scope', 'new', ['lorepier-default']);
  writeOntologySources('scope', 'new', []);
  expect(readOntologySources('scope', 'new')).toEqual([]);
});

test('malformed and duplicate browser preferences fail closed', () => {
  localStorage.setItem('lorehelm:ontology:scope:conversation', '{broken');
  expect(readOntologySources('scope', 'conversation')).toEqual([]);
  localStorage.setItem('lorehelm:ontology:scope:conversation', '["lorepier-default","lorepier-default"]');
  expect(readOntologySources('scope', 'conversation')).toEqual([]);
  writeOntologySources('scope', 'safe', ['../other']);
  expect(readOntologySources('scope', 'safe')).toEqual([]);
});
