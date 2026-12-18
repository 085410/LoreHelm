jest.mock('@langchain/mistralai', () => ({}));

import { StandardGraph, Providers } from '@librechat/agents';
import { createMCPToolKey, parseMCPToolKey, ResourceType } from '@lorehelm/data-provider';
import { getTenantId } from '@lorehelm/data-schemas';
import { AuthorizationService } from '../../authorization/service';
import type { ResourcePermissionEvaluator } from '../../authorization/service';
import { MCPAuthorizationService, createMCPToolResourceId } from '../../mcp/authorization';
import { sourceReference } from '../../agents/availability';
import {
  normalizeMCPToolInputSchema,
  sanitizeMCPToolInputSchema,
  readMcpToolMetadata,
} from '../../mcp/metadata';
import { fingerprintMCPToolContract } from '../catalog';
import {
  capabilityToolAccessRejection,
  createCapabilityRejectionCounts,
  resolveCapabilityRuntimePlan,
} from '../runtime/capabilities';
import type { CapabilityToolCandidate } from '../runtime/capabilities';
import type { ParsedServerConfig } from '../../mcp/types';
import {
  prepareBusinessToolLoading,
  applyBusinessToolNames,
  createBusinessToolSearch,
  bindBusinessToolLoading,
  getBusinessToolExecutionDenial,
  resolveBusinessToolName,
  businessToolExecutionMap,
} from '../runtime/loading';

const schema = {
  type: 'object' as const,
  title: '业务查询',
  additionalProperties: false,
  properties: { city: { type: 'string', default: '长沙' }, nested: { $ref: '#/$defs/deep' } },
  required: ['city'],
  $defs: {
    deep: {
      allOf: [
        {
          type: 'object',
          properties: { values: { type: 'array', items: { type: 'number', minimum: 0 } } },
        },
      ],
    },
  },
};
const outputSchema = {
  type: 'object',
  properties: { results: { type: 'array', items: schema } },
  required: ['results'],
};
const callableSchema = {
  type: 'object' as const,
  properties: { city: { type: 'string' as const } },
  required: ['city'],
};
const identity = { providerKind: 'MCP_SERVER' as const, providerId: 'fixture-provider' };
const contract = {
  providerName: '业务服务',
  toolName: 'query_air_quality',
  inputSchema: schema,
  outputSchema,
};

function searchFixture() {
  const names = [
    createMCPToolKey('query_air_quality', 'hn'),
    createMCPToolKey('query_air_quality', 'hb'),
    createMCPToolKey('weather_hour', 'weather'),
    createMCPToolKey('other_same_server', 'hn'),
  ];
  const definitions = names.map((name) => ({
    name,
    description: 'air quality weather '.repeat(150),
    parameters: callableSchema,
  }));
  const loading = prepareBusinessToolLoading({
    plan: {
      status: 'RESOLVED',
      effectiveToolKeys: names,
      missingRequirements: [],
      resolvedScopes: [],
      coverage: [
        {
          requirement: { key: 'hn-source' },
          toolKeys: [names[0], names[2]],
          missingQualifiers: [],
        },
        { requirement: { key: 'hb-source' }, toolKeys: [names[1]], missingQualifiers: [] },
        { requirement: { key: 'other-source' }, toolKeys: [names[3]], missingQualifiers: [] },
      ],
      diagnostics: {
        sourceNames: {
          'hn-source': '共享展示名',
          'hb-source': '湖北',
          'other-source': '共享展示名',
        },
        scopeCandidateCount: 0,
        resolvedScopeCount: 0,
        mappingRejectedCounts: createCapabilityRejectionCounts(),
        missingRequirementReasons: [],
      },
    },
    definitions,
    hasDeferredTools: true,
  });
  return { state: loading.state!, loading, names };
}

function body(result: object | string) {
  return JSON.parse(typeof result === 'string' ? result : (result as [string, object])[0]);
}

it('full stored contracts retain semantic keywords/output while display projection is separate', () => {
  const normalized = normalizeMCPToolInputSchema(schema);
  expect(normalized).toEqual(schema);
  expect(normalized).not.toBe(schema);
  expect(sanitizeMCPToolInputSchema(schema)).not.toEqual(schema);
  const config: ParsedServerConfig = {
    type: 'streamable-http',
    url: 'http://127.0.0.1:1/fixture',
    toolContracts: [{ name: contract.toolName, inputSchema: schema, outputSchema }],
  };
  const stored = readMcpToolMetadata(config)[0];
  expect(stored).toMatchObject({ inputSchema: schema, outputSchema });
  expect(
    fingerprintMCPToolContract({ ...contract, inputSchema: stored.inputSchema! }, identity),
  ).toBe(fingerprintMCPToolContract(contract, identity));
  expect(fingerprintMCPToolContract({ ...contract, providerName: '改中文名' }, identity)).toBe(
    fingerprintMCPToolContract(contract, identity),
  );
});

it.each([
  { ...contract, inputSchema: { ...schema, title: 'changed' } },
  { ...contract, inputSchema: { ...schema, required: [] } },
  { ...contract, inputSchema: { ...schema, properties: { city: { type: 'number', default: 1 } } } },
  { ...contract, outputSchema: { type: 'array' } },
  { ...contract, outputSchema: undefined },
])('actual schema differences retain fingerprint rejection', (changed) => {
  expect(fingerprintMCPToolContract(changed, identity)).not.toBe(
    fingerprintMCPToolContract(contract, identity),
  );
});

it('invalid null schema fails rather than collapsing to missing/empty', () => {
  expect(() => normalizeMCPToolInputSchema(null)).toThrow('INVALID_MCP_CONTRACT_SCHEMA');
  expect(fingerprintMCPToolContract({ ...contract, outputSchema: undefined }, identity)).not.toBe(
    fingerprintMCPToolContract({ ...contract, outputSchema: {} }, identity),
  );
});

it('six complete contracts enter E; ACL withdrawal/preferences/drift independently exclude only affected tools', () => {
  const names = [
    'login_biz_system',
    'set_biz_token',
    'get_environment_analysis',
    'login_weather_system',
    'set_weather_token',
    'get_weather_hour_data',
  ];
  const candidates = names.map(
    (toolName): CapabilityToolCandidate => ({
      key: createMCPToolKey(toolName, 'rate-mcp-fixture'),
      identity: {
        sourceType: 'TENANT_MANAGED',
        serverId: 'fixture',
        serverName: 'rate-mcp-fixture',
        toolName,
      },
      capabilities: [{ key: 'hotspot' }],
      scopeMode: 'GLOBAL',
      scopes: [],
      mappingStatus: 'ACTIVE',
      schemaFingerprintValid:
        fingerprintMCPToolContract({ ...contract, toolName }, identity) ===
        fingerprintMCPToolContract(
          {
            ...contract,
            toolName,
            inputSchema: normalizeMCPToolInputSchema(schema),
            outputSchema: normalizeMCPToolInputSchema(outputSchema),
          },
          identity,
        ),
    }),
  );
  const plan = (rows: CapabilityToolCandidate[]) =>
    resolveCapabilityRuntimePlan({
      requirements: [{ key: 'hotspot' }],
      candidates: rows,
      userText: 'fixture',
    });
  expect(plan(candidates).effectiveToolKeys).toHaveLength(6);
  expect(plan(candidates).diagnostics?.mappingRejectedCounts.FINGERPRINT_MISMATCH).toBe(0);
  const noOutput = { ...contract, outputSchema: undefined };
  expect(
    plan(
      candidates.map((candidate) => ({
        ...candidate,
        schemaFingerprintValid:
          fingerprintMCPToolContract(noOutput, identity) ===
          fingerprintMCPToolContract(
            { ...noOutput, inputSchema: normalizeMCPToolInputSchema(schema) },
            identity,
          ),
      })),
    ).effectiveToolKeys,
  ).toHaveLength(6);
  for (const changed of ['toolAuthorized', 'userEnabled'] as const) {
    const rows = candidates.filter(
      (candidate, i) =>
        capabilityToolAccessRejection({
          toolName: candidate.identity.toolName,
          mappingMatched: true,
          assistantAllowed: true,
          serverAuthorized: true,
          toolAuthorized: true,
          userEnabled: true,
          lifecycleAllowed: true,
          ...(i === 0 ? { [changed]: false } : {}),
        }).effective,
    );
    expect(plan(rows).effectiveToolKeys).toHaveLength(5);
  }
  const drift = plan(
    candidates.map((candidate, i) => ({ ...candidate, schemaFingerprintValid: i !== 0 })),
  );
  expect(drift.effectiveToolKeys).toHaveLength(5);
  expect(drift.diagnostics?.mappingRejectedCounts.FINGERPRINT_MISMATCH).toBe(1);
});

it('source refs filter exact E subsets across servers; a shared server never expands a Capability', async () => {
  const { state, names } = searchFixture();
  const search = createBusinessToolSearch(state);
  for (const params of [
    { source_ids: [sourceReference('hn-source')] },
    { mcp_server: sourceReference('hn-source') },
  ]) {
    expect(body(await search.func({ query: 'other_same_server', ...params })).found).toBe(0);
    expect(body(await search.func({ query: 'weather_hour', ...params })).tools[0].name).toBe(
      names[2],
    );
  }
  expect(
    body(
      await search.func({ query: 'query_air_quality', source_ids: [sourceReference('hn-source')] }),
    ).tools[0].name,
  ).toBe(names[0]);
  expect(
    body(await search.func({ query: 'query_air_quality', mcp_server: 'hb' })).tools[0].name,
  ).toBe(names[1]);
  expect(
    body(await search.func({ query: 'query_air_quality', mcp_server: '湖北' })).tools[0].name,
  ).toBe(names[1]);
  expect(
    body(await search.func({ query: 'query_air_quality', source_ids: ['not-authorized'] })).code,
  ).toBe('INVALID_SOURCE_REF');
  expect(
    body(await search.func({ query: 'query_air_quality', mcp_server: '共享展示名' })).code,
  ).toBe('AMBIGUOUS_SOURCE');
  expect(body(await search.func({ query: 'query_air_quality' })).code).toBe('AMBIGUOUS_TOOL');
  expect(body(await search.func({ query: names[0] })).tools[0].name).toBe(names[0]);
});

it('real search invoke schema preserves source_ids and repeated invalid filters stop', async () => {
  const { state, names } = searchFixture();
  const search = createBusinessToolSearch(state);
  expect(
    body(
      await search.invoke({
        query: 'query_air_quality',
        source_ids: [sourceReference('hb-source')],
      }),
    ).tools[0].name,
  ).toBe(names[1]);
  const invalid = { query: 'query_air_quality', mcp_server: 'unknown' };
  await search.func(invalid);
  await search.func(invalid);
  expect(body(await search.func(invalid))).toMatchObject({
    code: 'SEARCH_RECOVERY_EXHAUSTED',
    retryAllowed: false,
  });
  expect(state.upperBound.size).toBe(4);
});

it('opaque server identity round trips; provider aliases match real SDK binding and preserve F subset E', async () => {
  const server = 'rate-mcp-01234567-89ab-cdef-0123-456789abcdef';
  const raw = 'TOOL_AIR_GET_STATION_LIST';
  const canonical = createMCPToolKey(raw, server);
  expect(parseMCPToolKey(canonical)).toEqual({ toolName: raw, serverName: server });
  const { state, loading } = searchFixture();
  state.upperBound = new Set([...state.upperBound, canonical]);
  state.registry.set(canonical, {
    name: canonical,
    description: 'stations',
    parameters: callableSchema,
    defer_loading: true,
  });
  const mapped = applyBusinessToolNames(
    state,
    [...loading.definitions, state.registry.get(canonical)!],
    Providers.OPENAI,
  );
  const callable = state.canonicalToCallable!.get(canonical)!;
  expect(callable).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  expect(resolveBusinessToolName(state, callable)).toBe(canonical);
  expect(resolveBusinessToolName(state, raw)).toBe(raw);
  const graph = new StandardGraph({
    agents: [
      {
        agentId: 'fixture',
        provider: Providers.OPENAI,
        toolDefinitions: mapped.definitions,
        toolRegistry: mapped.registry,
        tools: [],
      },
    ],
  });
  const context = graph.agentContexts.get('fixture')!;
  bindBusinessToolLoading(state, context);
  context.getToolsForBinding();
  context.markTokensStale();
  const result = body(await createBusinessToolSearch(state).func({ query: raw }));
  expect(result.tools[0].name).toBe(callable);
  expect(getBusinessToolExecutionDenial(state, callable)?.reason).toBe('SCHEMA_NOT_LOADED');
  const bound = context.getToolsForBinding();
  context.markTokensStale();
  expect(bound?.map((tool: { name: string }) => tool.name)).toContain(callable);
  expect(getBusinessToolExecutionDenial(state, callable)).toBeUndefined();
  state.upperBound = new Set([...state.upperBound].filter((name) => name !== canonical));
  expect(getBusinessToolExecutionDenial(state, callable)?.reason).toBe('OUTSIDE_CURRENT_SCOPE');
});

it('DIRECT_MCP aliases only registered definitions, preserving legal tool count and canonical execution names', () => {
  const canonical = createMCPToolKey(
    'TOOL_AIR_GET_STATION_LIST',
    'rate-mcp-01234567-89ab-cdef-0123-456789abcdef',
  );
  const definitions = [
    { name: canonical, description: 'station list', parameters: callableSchema },
    { name: 'other_builtin', parameters: callableSchema },
  ];
  const mapped = applyBusinessToolNames(undefined, definitions, Providers.OPENAI);
  expect(mapped.definitions).toHaveLength(definitions.length);
  const callable = mapped.definitions[0].name;
  expect(callable.length).toBeLessThanOrEqual(64);
  expect(resolveBusinessToolName(mapped.state, callable)).toBe(canonical);
  expect(mapped.state?.upperBound).toEqual(new Set([canonical]));
  expect(mapped.definitions[1].name).toBe('other_builtin');
  expect(getBusinessToolExecutionDenial(mapped.state, callable)).toBeUndefined();
  expect(
    getBusinessToolExecutionDenial(mapped.state, createMCPToolKey('unknown', 'foreign'))?.reason,
  ).toBe('OUTSIDE_CURRENT_SCOPE');
  expect(
    applyBusinessToolNames(undefined, definitions, Providers.ANTHROPIC).definitions[0].name,
  ).toBe(canonical);
});

it('programmatic aliases use the same canonical ACL callback and recheck F when fetched', async () => {
  const canonical = createMCPToolKey(
    'TOOL_AIR_GET_STATION_LIST',
    'rate-mcp-01234567-89ab-cdef-0123-456789abcdef',
  );
  const mapped = applyBusinessToolNames(
    undefined,
    [{ name: canonical, parameters: callableSchema }],
    Providers.OPENAI,
  );
  const state = mapped.state!;
  const alias = mapped.definitions[0].name;
  const acl = jest.fn((name: string) => name === canonical);
  const executable = { name: canonical, invoke: async () => acl(canonical) };
  const map = businessToolExecutionMap(state, new Map([[canonical, executable]]));
  expect(map.get(alias)).toBe(executable);
  expect(map.get(canonical)).toBe(executable);
  expect(await map.get(alias)!.invoke()).toBe(true);
  expect(acl).toHaveBeenCalledWith(canonical);
  expect(map.get('TOOL_AIR_GET_STATION_LIST')).toBeUndefined();
  state.loaded.clear();
  expect(map.get(alias)).toBeUndefined();
  expect(map.get(canonical)).toBeUndefined();
});

it('PLATFORM/TENANT mirrored Skills use the same current execution-user ACL, never the platform owner', async () => {
  const executor = { id: 'execution-user', tenantId: 'execution-tenant', role: 'USER' };
  const platformOwner = { id: 'platform-owner', tenantId: 'platform-tenant', role: 'ADMIN' };
  const rawNames = [
    'login_biz_system',
    'set_biz_token',
    'get_environment_analysis',
    'login_weather_system',
    'set_weather_token',
    'get_weather_hour_data',
  ];
  const physical = {
    PLATFORM: {
      _id: 'platform-materialized-instance',
      serverName: 'rate-mcp-platform-mirror',
      tenantId: executor.tenantId,
    },
    TENANT: {
      _id: 'tenant-instance',
      serverName: 'rate-mcp-tenant-mirror',
      tenantId: executor.tenantId,
    },
  };
  const grants = new Set<string>();
  const grantKey = (resourceType: ResourceType, resourceId: string) =>
    JSON.stringify([resourceType, resourceId]);
  for (const server of Object.values(physical)) {
    grants.add(grantKey(ResourceType.MCPSERVER, server._id));
    for (const raw of rawNames.slice(0, -1))
      grants.add(grantKey(ResourceType.MCP_TOOL, createMCPToolResourceId(server._id, raw)));
  }
  const checks: { userId: string; role?: string; tenantId?: string }[] = [];
  const evaluator: ResourcePermissionEvaluator = {
    checkPermission: async ({ userId, role, resourceType, resourceId }) => {
      checks.push({ userId, role, tenantId: getTenantId() });
      if (userId === platformOwner.id) return true;
      return (
        userId === executor.id &&
        role === executor.role &&
        grants.has(grantKey(resourceType, resourceId.toString()))
      );
    },
  };
  const authorization = new MCPAuthorizationService(new AuthorizationService(evaluator));
  expect(
    await authorization.getAllowedTools(
      platformOwner,
      { _id: 'owner-server', tenantId: platformOwner.tenantId },
      rawNames,
    ),
  ).toHaveLength(6);
  expect(await authorization.getAllowedTools(platformOwner, physical.PLATFORM, rawNames)).toEqual(
    [],
  );
  checks.length = 0;
  const mirroredPlan = async (scope: keyof typeof physical) => {
    const server = physical[scope];
    const reference =
      scope === 'PLATFORM'
        ? { providerKind: 'PLATFORM_CATALOG' as const, providerId: 'shared-definition-catalog' }
        : { providerKind: 'MCP_SERVER' as const, providerId: server._id };
    const serverAuthorized = await authorization.canUseServer(executor, server);
    const authorized = new Set(await authorization.getAllowedTools(executor, server, rawNames));
    const candidates = rawNames.flatMap((toolName): CapabilityToolCandidate[] => {
      const access = capabilityToolAccessRejection({
        toolName,
        mappingMatched: true,
        assistantAllowed: true,
        serverAuthorized,
        toolAuthorized: authorized.has(toolName),
        userEnabled: true,
        lifecycleAllowed: true,
      });
      if (!access.effective) return [];
      const current = {
        ...contract,
        toolName,
        inputSchema: normalizeMCPToolInputSchema(schema),
        outputSchema: normalizeMCPToolInputSchema(outputSchema),
      };
      return [
        {
          key: createMCPToolKey(toolName, server.serverName),
          identity: {
            sourceType: scope === 'PLATFORM' ? 'PLATFORM_MANAGED' : 'TENANT_MANAGED',
            serverId: server._id,
            serverName: server.serverName,
            toolName,
            ...reference,
          },
          capabilities: [{ key: 'hotspot' }],
          scopeMode: 'GLOBAL',
          scopes: [],
          mappingStatus: 'ACTIVE',
          schemaFingerprintValid:
            fingerprintMCPToolContract({ ...contract, toolName }, reference) ===
            fingerprintMCPToolContract(current, reference),
        },
      ];
    });
    return resolveCapabilityRuntimePlan({
      requirements: [{ key: 'hotspot' }],
      candidates,
      userText: 'fixture',
    });
  };
  const platform = await mirroredPlan('PLATFORM');
  const tenant = await mirroredPlan('TENANT');
  const logical = (keys: readonly string[]) =>
    keys.map((key) => parseMCPToolKey(key)!.toolName).sort();
  expect(logical(platform.effectiveToolKeys)).toEqual(logical(tenant.effectiveToolKeys));
  expect(logical(platform.effectiveToolKeys)).toEqual(rawNames.slice(0, -1).sort());
  expect(platform.diagnostics?.mappingRejectedCounts.FINGERPRINT_MISMATCH).toBe(0);
  expect(tenant.diagnostics?.mappingRejectedCounts.FINGERPRINT_MISMATCH).toBe(0);
  expect(checks.length).toBeGreaterThan(0);
  expect(
    checks.every(
      (check) =>
        check.userId === executor.id &&
        check.role === executor.role &&
        check.tenantId === executor.tenantId,
    ),
  ).toBe(true);
  grants.delete(grantKey(ResourceType.MCPSERVER, physical.PLATFORM._id));
  expect((await mirroredPlan('PLATFORM')).effectiveToolKeys).toEqual([]);
  expect((await mirroredPlan('TENANT')).effectiveToolKeys).toHaveLength(5);
});
