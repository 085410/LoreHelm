import type { ServerRequest } from '~/types';
import type { OntologyDependencies } from '../context';
import type { RemoteKnowledgeConfig } from '../config';
import { authorizeOntologySources } from '../context';
import { RemoteKnowledgeError } from '../config';
import { RemoteKnowledgeService } from '../service';
import { agentCreateSchema, agentUpdateSchema } from '../../agents/validation';

jest.mock('~/workflows/model', () => ({ streamWorkflowModel: jest.fn() }));

const binding: RemoteKnowledgeConfig = {
  baseUrl: 'http://127.0.0.1:4280',
  publicUrl: 'https://wiki.example.test',
  knowledgeBaseId: '11111111-1111-4111-8111-111111111111',
  serviceIdentifier: 'lorepier-knowledge',
  serverId: '6ae9e448ee1294e5c775120b',
  mcpEndpointId: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-a',
  apiKey: 'unused-authoring-fixture',
  name: 'Fixture',
  timeoutMs: 500,
};

function harness() {
  const req = { user: { id: 'user-a', tenantId: binding.tenantId }, body: {} } as ServerRequest;
  const service = jest.fn<
    ReturnType<OntologyDependencies['service']>,
    Parameters<OntologyDependencies['service']>
  >(async (request, id) => {
    if (request.user?.tenantId !== binding.tenantId || id !== 'lorepier-default') {
      throw new RemoteKnowledgeError(403, 'REMOTE_KNOWLEDGE_ACCESS_DENIED');
    }
    return new RemoteKnowledgeService(binding);
  });
  const sources = jest.fn<
    ReturnType<OntologyDependencies['sources']>,
    Parameters<OntologyDependencies['sources']>
  >(async () => []);
  return { req, service, sources, deps: { service, sources } };
}

test('disabled or omitted authoring choices perform no live authorization or remote IO', async () => {
  const h = harness();
  await authorizeOntologySources(
    h.req,
    agentCreateSchema.parse({}).ontologySourceIds,
    undefined,
    h.deps,
  );
  await authorizeOntologySources(
    h.req,
    agentUpdateSchema.parse({ name: 'Unrelated edit' }).ontologySourceIds,
    undefined,
    h.deps,
  );
  expect(h.service).not.toHaveBeenCalled();
  expect(h.sources).not.toHaveBeenCalled();
});

test('create and update choices receive fresh authorization for their exact source identities', async () => {
  const h = harness();
  for (const schema of [agentCreateSchema, agentUpdateSchema]) {
    const payload = schema.parse({ ontologySourceIds: ['lorepier-default'] });
    await authorizeOntologySources(h.req, payload.ontologySourceIds, undefined, h.deps);
  }
  expect(h.service.mock.calls.map((call) => call[1])).toEqual(['lorepier-default', 'lorepier-default']);
  expect(h.sources).not.toHaveBeenCalled();
});

test('a crafted foreign source is rejected even when its identifier passes syntax validation', async () => {
  const h = harness();
  const payload = agentUpdateSchema.parse({ ontologySourceIds: ['environmental-documents'] });
  await expect(
    authorizeOntologySources(h.req, payload.ontologySourceIds, undefined, h.deps),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(h.service).toHaveBeenCalledTimes(1);
});

test('authorization is checked again after a tenant switch rather than trusting saved choices', async () => {
  const h = harness();
  await authorizeOntologySources(h.req, ['lorepier-default'], undefined, h.deps);
  if (!h.req.user) throw new Error('Missing authoring fixture identity');
  h.req.user.tenantId = 'tenant-b';
  await expect(
    authorizeOntologySources(h.req, ['lorepier-default'], undefined, h.deps),
  ).rejects.toMatchObject({ statusCode: 403 });
});
