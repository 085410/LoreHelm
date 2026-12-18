import { useRef, useState } from 'react';
import { workflowStartOutputs, WORKFLOW_REPLY_FIELD } from '@lorehelm/data-provider';
import { Plus, Trash2 } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import type {
  WorkflowDefinition,
  WorkflowInputBinding,
  WorkflowNode,
  WorkflowObject,
  WorkflowValue,
  WorkflowToolDescriptor,
} from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import JsonValueEditor from './JsonValueEditor';
import { sameTool } from './ToolSelector';

const defaultLiteral = (field: WorkflowObject): WorkflowValue => {
  if (field.default !== undefined) return field.default;
  if (field.type === 'object') return {};
  if (field.type === 'array') return [];
  if (field.type === 'number' || field.type === 'integer') return 0;
  if (field.type === 'boolean') return false;
  return '';
};
const object = (value: WorkflowValue | undefined): WorkflowObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
export function schemaFields(
  schema: WorkflowValue | undefined,
  prefix = '',
): Array<{ path: string; type: string }> {
  const fields = object(object(schema)?.properties);
  if (!fields) return [];
  return Object.entries(fields).flatMap(([key, value]) => {
    const field = object(value);
    const path = prefix ? `${prefix}.${key}` : key;
    return [
      { path, type: typeof field?.type === 'string' ? field.type : 'unknown' },
      ...schemaFields(value, path),
    ];
  });
}
export function outputFields(node: WorkflowNode, catalog: WorkflowToolDescriptor[]) {
  if (node.type === 'llm' || node.type === 'agent')
    return [
      { path: 'text', type: 'string' },
      ...(node.config.includeToolResults ? [{ path: 'toolResults', type: 'array' }] : []),
      ...(node.config.outputSchema
        ? [{ path: 'data', type: 'object' }, ...schemaFields(node.config.outputSchema, 'data')]
        : []),
    ];
  if (node.type === 'start' || node.type === 'input') return workflowStartOutputs(node);
  if (node.type === 'entry' || node.type === 'end') return [];
  if (node.type === 'output' && node.config.waitForReply)
    return [{ path: WORKFLOW_REPLY_FIELD, type: 'string' }];
  if (node.type === 'data' || node.type === 'python') {
    if (node.config.outputSchema) return schemaFields(node.config.outputSchema);
    if (node.type === 'data' && node.config.operation === 'map')
      return (node.config.fields ?? []).map((field) => ({
        path: field.target,
        type: field.type ?? 'unknown',
      }));
    return [];
  }
  if (node.type === 'condition')
    return node.config.branches
      ? [
          { path: 'branch', type: 'string' },
          { path: 'label', type: 'string' },
        ]
      : [{ path: 'result', type: 'boolean' }];
  if (node.type === 'domain')
    return [
      { path: 'prompt', type: 'string' },
      { path: 'resources', type: 'array' },
      { path: 'parameters', type: 'object' },
      { path: 'capabilities', type: 'array' },
      { path: 'toolRefs', type: 'array' },
      { path: 'source', type: 'object' },
    ];
  if (node.type === 'mcp') {
    const descriptor = catalog.find(
      (tool) =>
        tool.ref.source === 'mcp' &&
        tool.ref.resourceId === node.config.serverName &&
        tool.ref.operation === node.config.toolName,
    );
    return descriptor?.output.kind === 'schema'
      ? [
          { path: 'structuredContent', type: 'object' },
          ...schemaFields(descriptor.output.schema, 'structuredContent'),
          { path: 'content', type: 'array' },
        ]
      : [{ path: 'content', type: 'array' }];
  }
  if (node.type === 'tool') {
    const descriptor = catalog.find((tool) => sameTool(node.config.tool, tool.ref));
    if (descriptor?.output.kind !== 'schema') return [{ path: 'content', type: 'array' }];
    if (node.config.tool.source !== 'mcp') return schemaFields(descriptor.output.schema);
    return [
      { path: 'structuredContent', type: 'object' },
      ...schemaFields(descriptor.output.schema, 'structuredContent'),
      { path: 'content', type: 'array' },
    ];
  }
  return [];
}
function upstream(definition: WorkflowDefinition, target: string) {
  const seen = new Set<string>();
  const walk = (id: string) => {
    for (const edge of definition.edges) {
      if (edge.target !== id || seen.has(edge.source)) continue;
      seen.add(edge.source);
      walk(edge.source);
    }
  };
  walk(target);
  return definition.nodes.filter((node) => seen.has(node.id));
}

export default function SchemaInputs({
  node,
  definition,
  schema,
  catalog = [],
  onChange,
  onValidityChange,
}: {
  node: WorkflowNode;
  definition: WorkflowDefinition;
  schema?: WorkflowObject;
  catalog?: WorkflowToolDescriptor[];
  onChange: (inputs: WorkflowNode['inputs']) => void;
  onValidityChange: (invalid: boolean) => void;
}) {
  const localize = useLocalize();
  const [newName, setNewName] = useState('');
  const invalid = useRef(new Map<string, boolean>());
  const properties = object(schema?.properties) ?? {};
  const required = Array.isArray(schema?.required)
    ? schema.required.filter((value) => typeof value === 'string')
    : [];
  const keys = Array.from(new Set([...Object.keys(properties), ...Object.keys(node.inputs)]));
  const variables = [
    {
      key: 'input:text',
      label: localize('com_ui_workflow_user_message'),
      binding: { kind: 'input', path: 'text' } as WorkflowInputBinding,
    },
    ...upstream(definition, node.id).flatMap((source) => [
      {
        key: `node:${source.id}:`,
        label: `${source.name} · ${localize('com_ui_workflow_whole_output')}`,
        binding: { kind: 'node', nodeId: source.id, path: '' } as WorkflowInputBinding,
      },
      ...outputFields(source, catalog).map((field) => ({
        key: `node:${source.id}:${field.path}`,
        label: `${source.name} → ${field.path} (${field.type})`,
        binding: { kind: 'node', nodeId: source.id, path: field.path } as WorkflowInputBinding,
      })),
    ]),
  ];
  const update = (key: string, binding: WorkflowInputBinding | undefined) => {
    invalid.current.delete(key);
    onValidityChange(Array.from(invalid.current.values()).some(Boolean));
    const next = { ...node.inputs };
    if (binding) next[key] = binding;
    else delete next[key];
    onChange(next);
  };
  const validity = (key: string, value: boolean) => {
    invalid.current.set(key, value);
    onValidityChange(Array.from(invalid.current.values()).some(Boolean));
  };
  const scalar = (
    key: string,
    field: WorkflowObject,
    binding: WorkflowInputBinding | undefined,
  ) => {
    const value = binding?.kind === 'literal' ? binding.value : undefined;
    if (Array.isArray(field.enum))
      return (
        <Select
          value={value === undefined ? '' : JSON.stringify(value)}
          onValueChange={(text) => {
            if (text) update(key, { kind: 'literal', value: JSON.parse(text) });
          }}
        >
          <SelectTrigger aria-label={key}>
            <SelectValue placeholder={localize('com_ui_workflow_choose_value')} />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {field.enum.map((item) => (
              <SelectItem key={JSON.stringify(item)} value={JSON.stringify(item)}>
                {typeof item === 'string' ? item : JSON.stringify(item)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    if (field.type === 'boolean')
      return (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            aria-label={key}
            className="lorehelm-accent-checkbox size-4"
            checked={value === true}
            onChange={(event) => update(key, { kind: 'literal', value: event.target.checked })}
          />
          {localize('com_ui_workflow_boolean_true')}
        </label>
      );
    if (
      field.type === 'object' ||
      field.type === 'array' ||
      (!field.type && typeof value !== 'string')
    )
      return (
        <JsonValueEditor
          key={`${node.id}:${key}`}
          value={value}
          objectOnly={field.type === 'object'}
          arrayOnly={field.type === 'array'}
          label={`${key} · ${localize('com_ui_workflow_literal_json')}`}
          onValidityChange={(value) => validity(key, value)}
          onChange={(value) => {
            update(key, value === undefined ? undefined : { kind: 'literal', value });
          }}
        />
      );
    return (
      <Input
        className="h-8 text-xs"
        aria-label={key}
        type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
        value={value === undefined ? '' : String(value)}
        placeholder={field.default === undefined ? '' : String(field.default)}
        onChange={(event) => {
          const text = event.target.value;
          update(key, {
            kind: 'literal',
            value:
              text && (field.type === 'number' || field.type === 'integer') ? Number(text) : text,
          });
        }}
      />
    );
  };
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-semibold">{localize('com_ui_workflow_parameters')}</h3>
      {keys.map((key) => {
        const field = object(properties[key]) ?? {};
        const binding = node.inputs[key];
        let kind = 'literal';
        if (binding?.kind === 'branch') kind = 'branch';
        else if (binding?.kind === 'node' || binding?.kind === 'input') kind = 'variable';
        let variableKey = '';
        if (binding?.kind === 'node') variableKey = `node:${binding.nodeId}:${binding.path}`;
        if (binding?.kind === 'input') variableKey = `input:${binding.path}`;
        const restricted =
          /^(api[_-]?key|password|secret|access[_-]?token|authorization|credential)$/i.test(key);
        return (
          <div
            key={key}
            data-workflow-field={`inputs.${key}`}
            className="space-y-2 rounded-lg border border-border-light p-3"
          >
            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium">
                {key}
                {required.includes(key) ? <span className="text-text-error ml-1">*</span> : null}
              </span>
              <span className="text-[10px] text-text-secondary">
                {typeof field.type === 'string' ? field.type : 'JSON'}
              </span>
              {!properties[key] ? (
                <Button
                  variant="ghost"
                  type="button"
                  size="icon"
                  className="ml-auto size-6"
                  aria-label={localize('com_ui_workflow_remove_parameter', { 0: key })}
                  onClick={() => update(key, undefined)}
                >
                  <Trash2 className="size-3" />
                </Button>
              ) : null}
            </div>
            {typeof field.description === 'string' ? (
              <p className="text-[11px] leading-5 text-text-secondary">{field.description}</p>
            ) : null}
            {restricted ? (
              <p className="text-xs">{localize('com_ui_workflow_credential_field')}</p>
            ) : (
              <>
                <Select
                  value={kind}
                  onValueChange={(value) => {
                    if (value === 'literal')
                      update(key, {
                        kind: 'literal',
                        value: defaultLiteral(field),
                      });
                    else if (value === 'variable') update(key, { kind: 'input', path: 'text' });
                    else if (value === 'branch')
                      update(key, {
                        kind: 'branch',
                        sources: upstream(definition, node.id)
                          .slice(-2)
                          .map((source) => ({ nodeId: source.id, path: '' })),
                      });
                  }}
                >
                  <SelectTrigger
                    className="h-8 text-xs"
                    aria-label={localize('com_ui_workflow_value_source', { 0: key })}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="rateweave-editor">
                    <SelectItem value="literal">{localize('com_ui_workflow_constant')}</SelectItem>
                    <SelectItem value="variable">{localize('com_ui_workflow_variable')}</SelectItem>
                    <SelectItem value="branch" disabled={upstream(definition, node.id).length < 2}>
                      {localize('com_ui_workflow_branch_value')}
                    </SelectItem>
                  </SelectContent>
                </Select>
                {binding?.kind === 'branch' ? (
                  <div className="space-y-2">
                    <p className="text-xs text-text-secondary">
                      {localize('com_ui_workflow_branch_value_help')}
                    </p>
                    {binding.sources.map((source, index) => (
                      <div key={index} className="flex gap-1">
                        <Select
                          value={`node:${source.nodeId}:${source.path}`}
                          onValueChange={(value) => {
                            const selected = variables.find((v) => v.key === value);
                            if (selected?.binding.kind === 'node')
                              update(key, {
                                kind: 'branch',
                                sources: binding.sources.map((item, i) =>
                                  i === index
                                    ? {
                                        nodeId:
                                          selected.binding.kind === 'node'
                                            ? selected.binding.nodeId
                                            : '',
                                        path:
                                          selected.binding.kind === 'node'
                                            ? selected.binding.path
                                            : '',
                                      }
                                    : item,
                                ),
                              });
                          }}
                        >
                          <SelectTrigger className="min-w-0 text-xs">
                            <SelectValue
                              placeholder={localize('com_ui_workflow_choose_variable')}
                            />
                          </SelectTrigger>
                          <SelectContent className="rateweave-editor">
                            {variables
                              .filter((v) => v.binding.kind === 'node')
                              .map((v) => (
                                <SelectItem key={v.key} value={v.key}>
                                  {v.label}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={binding.sources.length <= 2}
                          onClick={() =>
                            update(key, {
                              ...binding,
                              sources: binding.sources.filter((_, i) => i !== index),
                            })
                          }
                        >
                          ×
                        </Button>
                      </div>
                    ))}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const source = upstream(definition, node.id)[0];
                        if (source)
                          update(key, {
                            ...binding,
                            sources: [...binding.sources, { nodeId: source.id, path: '' }],
                          });
                      }}
                    >
                      {localize('com_ui_workflow_branch_add_source')}
                    </Button>
                  </div>
                ) : (
                  <>
                    {kind === 'variable' ? (
                      <>
                        <Select
                          value={variableKey}
                          onValueChange={(keyValue) => {
                            const selected = variables.find((item) => item.key === keyValue);
                            if (selected) update(key, selected.binding);
                          }}
                        >
                          <SelectTrigger
                            className="h-8 text-xs"
                            aria-label={localize('com_ui_workflow_field_variable', { 0: key })}
                          >
                            <SelectValue
                              placeholder={localize('com_ui_workflow_choose_variable')}
                            />
                          </SelectTrigger>
                          <SelectContent className="rateweave-editor">
                            {variables.map((item) => (
                              <SelectItem key={item.key} value={item.key}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {variableKey && !variables.some((item) => item.key === variableKey) ? (
                          <p role="alert" className="text-text-error text-xs">
                            {localize('com_ui_workflow_variable_invalid')}
                          </p>
                        ) : null}
                        {binding && (binding.kind === 'node' || binding.kind === 'input') ? (
                          <label className="flex items-center gap-2 text-[11px] text-text-secondary">
                            <input
                              type="checkbox"
                              className="lorehelm-accent-checkbox size-3.5"
                              checked={binding.optional === true}
                              onChange={(event) =>
                                update(key, { ...binding, optional: event.target.checked })
                              }
                            />
                            {localize('com_ui_workflow_optional_binding')}
                          </label>
                        ) : null}
                      </>
                    ) : (
                      scalar(key, field, binding)
                    )}
                  </>
                )}
              </>
            )}
            {field.default !== undefined && !binding ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-0 text-[11px]"
                onClick={() => update(key, { kind: 'literal', value: field.default })}
              >
                {localize('com_ui_workflow_apply_default')}
              </Button>
            ) : null}
          </div>
        );
      })}
      {!schema || schema.additionalProperties !== false ? (
        <div className="flex gap-2">
          <Input
            className="h-8 text-xs"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder={localize('com_ui_workflow_parameter_name')}
            aria-label={localize('com_ui_workflow_parameter_name')}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            disabled={
              !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(newName) || Boolean(node.inputs[newName])
            }
            onClick={() => {
              update(newName, { kind: 'literal', value: '' });
              setNewName('');
            }}
          >
            <Plus className="size-3.5" />
            {localize('com_ui_add')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function OutputContract({ schema, kind }: { schema?: WorkflowObject; kind?: string }) {
  const localize = useLocalize();
  const fields = schemaFields(schema);
  return (
    <section className="space-y-2 rounded-lg border border-border-light p-3">
      <h3 className="text-xs font-semibold">{localize('com_ui_workflow_output_contract')}</h3>
      {fields.length ? (
        <ul className="space-y-1 font-mono text-[11px]">
          {fields.map((field) => (
            <li key={field.path}>
              {field.path} <span className="text-text-secondary">{field.type}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs leading-5 text-text-secondary">
          {localize(
            kind === 'mcp' ? 'com_ui_workflow_output_mcp' : 'com_ui_workflow_output_unknown',
          )}
        </p>
      )}
    </section>
  );
}
