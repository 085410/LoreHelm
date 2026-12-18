import { z } from 'zod';
import mongoose from 'mongoose';
import { Constants } from '@lorehelm/data-provider';
import type { TMCPPermissionDiscoveredTool } from '@lorehelm/data-provider';
import type { JsonSchemaType } from '@librechat/agents';
import type { LCAvailableTools, MCPToolContract, ParsedServerConfig } from './types';
import type {
  TMCPToolInputSchema,
  TMCPToolSchemaValue,
  TMCPToolSchemaNode,
  TMCPToolContractSchema,
} from '@lorehelm/data-provider';
import type { IMCPServiceCatalog, MCPServerDocument } from '@lorehelm/data-schemas';

export interface MCPAuthoringMetadataDeps {
  readTenantConfig: (server: MCPServerDocument) => Promise<ParsedServerConfig | undefined>;
  findCatalog: (catalogId: string) => Promise<IMCPServiceCatalog | null>;
  readCatalogTools: (catalog: IMCPServiceCatalog) => Promise<TMCPPermissionDiscoveredTool[]>;
}

const MAX_SCHEMA_DEPTH = 2;

function isSchemaValue(value: TMCPToolSchemaNode): value is TMCPToolSchemaValue {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function sanitizeSchemaNode(
  schema: TMCPToolSchemaNode | undefined,
  depth: number,
): TMCPToolInputSchema | undefined {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return undefined;
  }

  const result: TMCPToolInputSchema = {};
  if (typeof schema.type === 'string') {
    result.type = schema.type;
  } else if (Array.isArray(schema.type)) {
    const types = schema.type.filter((type): type is string => typeof type === 'string');
    if (types.length > 0) {
      result.type = types;
    }
  }
  if (typeof schema.description === 'string') {
    result.description = schema.description;
  }
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.filter(isSchemaValue);
    if (values.length > 0) {
      result.enum = values;
    }
  }
  if (Array.isArray(schema.required)) {
    const required = schema.required.filter((name): name is string => typeof name === 'string');
    if (required.length > 0) {
      result.required = required;
    }
  }

  if (depth >= MAX_SCHEMA_DEPTH) {
    return Object.keys(result).length > 0 ? result : undefined;
  }

  const items = sanitizeSchemaNode(schema.items, depth + 1);
  if (items) {
    result.items = items;
  }

  if (schema.properties && typeof schema.properties === 'object') {
    const properties: Record<string, TMCPToolInputSchema> = {};
    for (const [name, property] of Object.entries(schema.properties)) {
      const sanitized = sanitizeSchemaNode(property, depth + 1);
      if (sanitized) {
        properties[name] = sanitized;
      }
    }
    if (Object.keys(properties).length > 0) {
      result.properties = properties;
    }
  }

  for (const key of ['oneOf', 'anyOf'] as const) {
    if (!Array.isArray(schema[key])) {
      continue;
    }
    const alternatives = schema[key]
      .map((alternative) => sanitizeSchemaNode(alternative, depth + 1))
      .filter((alternative): alternative is TMCPToolInputSchema => alternative != null);
    if (alternatives.length > 0) {
      result[key] = alternatives;
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

/** Display-only projection. Never use this result for execution or contract fingerprints. */
export function sanitizeMCPToolInputSchema(
  schema: TMCPToolContractSchema | null | undefined,
): TMCPToolInputSchema | undefined {
  return sanitizeSchemaNode(schema, 0);
}

/** Complete JSON Schema copy for contract persistence; no display depth or keyword filtering. */
const contractNode: z.ZodType<TMCPToolSchemaNode> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(contractNode),
    z.record(contractNode),
  ]),
);
const contractSchema = z.record(contractNode);

export function normalizeMCPToolInputSchema(
  schema: object | null | undefined,
): TMCPToolContractSchema {
  if (schema === null || schema === undefined) throw new Error('INVALID_MCP_CONTRACT_SCHEMA');
  return contractSchema.parse(schema);
}

/** Authoring reads stored declarations only; it never creates a connection. */
export function readMcpToolMetadata(config: ParsedServerConfig): TMCPPermissionDiscoveredTool[] {
  if (config.toolContracts?.length) {
    return config.toolContracts.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
      ...(tool.outputSchema !== undefined
        ? { outputSchema: normalizeMCPToolInputSchema(tool.outputSchema) }
        : {}),
    }));
  }
  return Object.entries(config.toolFunctions ?? {}).map(([key, tool]) => ({
    name: key.split(Constants.mcp_delimiter)[0],
    description: tool.function.description,
    inputSchema: normalizeMCPToolInputSchema(tool.function.parameters),
  }));
}

/** Platform instances share the catalog declaration; their persisted cache is never a fallback. */
export function selectMcpToolMetadata(
  sourceType: MCPServerDocument['sourceType'],
  config: ParsedServerConfig,
  catalogTools: TMCPPermissionDiscoveredTool[] = [],
): TMCPPermissionDiscoveredTool[] {
  if (sourceType !== 'PLATFORM_MANAGED') return readMcpToolMetadata(config);
  return catalogTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: normalizeMCPToolInputSchema(tool.inputSchema),
    ...(tool.outputSchema !== undefined
      ? { outputSchema: normalizeMCPToolInputSchema(tool.outputSchema) }
      : {}),
  }));
}

export async function readMcpRuntimeToolMetadata(
  config: ParsedServerConfig,
): Promise<MCPToolContract[]> {
  if (config.sourceType !== 'PLATFORM_MANAGED') return config.toolContracts ?? [];
  if (!config.catalogId || !mongoose.Types.ObjectId.isValid(config.catalogId)) return [];
  const catalog = await mongoose.models.MCPServiceCatalog.findOne({
    _id: config.catalogId,
    status: 'ACTIVE',
  }).lean<IMCPServiceCatalog>();
  return selectMcpToolMetadata(config.sourceType, config, catalog?.toolInventory?.tools).map(
    (tool) => ({ ...tool, inputSchema: tool.inputSchema! }),
  );
}

/** Align model definitions with the same catalog used by authoring and execution revalidation. */
export async function resolveMcpRuntimeTools(
  config: ParsedServerConfig,
  availableTools: LCAvailableTools,
): Promise<LCAvailableTools> {
  if (config.sourceType !== 'PLATFORM_MANAGED') return availableTools;
  const declarations = await readMcpRuntimeToolMetadata(config);
  const byName = new Map(declarations.map((tool) => [tool.name, tool]));
  const result: LCAvailableTools = {};
  for (const [key, definition] of Object.entries(availableTools)) {
    const declaration = byName.get(key.split(Constants.mcp_delimiter)[0]);
    if (!declaration) continue;
    result[key] = {
      ...definition,
      function: {
        ...definition.function,
        description: declaration.description ?? '',
        parameters: declaration.inputSchema as JsonSchemaType,
      },
    };
  }
  return result;
}

/** Distributed instances use the platform's validated inventory, including legacy instances. */
export async function readMcpAuthoringToolMetadata(
  server: MCPServerDocument,
  deps: MCPAuthoringMetadataDeps,
): Promise<TMCPPermissionDiscoveredTool[]> {
  const config = await deps.readTenantConfig(server);
  if (!config) throw new Error('Persisted MCP server config is unavailable');
  if (config.lifecycleStatus === 'DISABLED') return [];
  if (server.sourceType !== 'PLATFORM_MANAGED')
    return selectMcpToolMetadata(server.sourceType, config);
  if (!server.catalogId) throw new Error('Platform MCP catalog is unavailable');
  const catalog = await deps.findCatalog(server.catalogId.toString());
  if (!catalog || catalog.status !== 'ACTIVE') {
    throw new Error('Platform MCP catalog is unavailable');
  }
  return selectMcpToolMetadata(server.sourceType, config, await deps.readCatalogTools(catalog));
}
