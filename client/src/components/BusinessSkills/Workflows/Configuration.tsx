import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Trash2 } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import { workflowBindingSchema } from '@lorehelm/data-provider';
import type {
  WorkflowDefinition,
  WorkflowNode,
  WorkflowObject,
  WorkflowModel,
  WorkflowValue,
} from '@lorehelm/data-provider';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';
import {
  useWorkflowToolsQuery,
  useWorkflowToolCatalogQuery,
  useSharedKnowledgeBasesQuery,
} from '~/data-provider';
import ToolSelector, { ToolScope, sameTool } from './ToolSelector';
import SchemaInputs, { OutputContract } from './SchemaInputs';
import ModelConfig from './ModelConfig';
import Limits from './Limits';
import Subworkflow from './Subworkflow';
import StartConfiguration from './StartConfiguration';
import InputConfiguration from './InputConfiguration';
import { workflowDisplayName } from './draft';
import JsonValueEditor from './JsonValueEditor';
import DataConfiguration from './DataConfiguration';
import ConditionConfiguration from './ConditionConfiguration';
import OntologySelection from '~/components/RemoteKnowledge/Selection';
import { NodeIcon, nodeAppearance } from './appearance';

export default function Configuration({
  node,
  definition,
  onChange,
  onEdgesChange,
  onRemove,
  onValidityChange: reportValidity,
  embedded = false,
  inline = false,
  application = false,
}: {
  node: WorkflowNode;
  definition: WorkflowDefinition;
  onChange: (node: WorkflowNode) => void;
  onEdgesChange: (edges: WorkflowDefinition['edges']) => void;
  onRemove: () => void;
  onValidityChange: (invalid: boolean) => void;
  embedded?: boolean;
  inline?: boolean;
  application?: boolean;
}) {
  const localize = useLocalize();
  const [inputsText, setInputsText] = useState(JSON.stringify(node.inputs, null, 2));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    if (invalid) return;
    try {
      if (JSON.stringify(JSON.parse(inputsText)) === JSON.stringify(node.inputs)) return;
    } catch {
      /* Keep invalid JSON in its editor until corrected. */
    }
    setInputsText(JSON.stringify(node.inputs, null, 2));
  }, [node.inputs, invalid, inputsText]);
  const tools = useWorkflowToolsQuery(node.type === 'mcp');
  const catalog = useWorkflowToolCatalogQuery();
  const knowledge = useSharedKnowledgeBasesQuery({ enabled: node.type === 'agent' });
  const validity = useRef(new Map<string, boolean>());
  const setValidity = (key: string, invalid: boolean) => {
    validity.current.set(key, invalid);
    reportValidity(Array.from(validity.current.values()).some(Boolean));
  };
  const onValidityChange = (invalid: boolean) => setValidity('advanced', invalid);
  const selectedContract =
    node.type === 'tool'
      ? catalog.data?.tools.find((tool) => sameTool(node.config.tool, tool.ref))
      : undefined;
  const selectedTool =
    node.type === 'mcp'
      ? tools.data?.tools.findIndex(
          (tool) =>
            tool.serverName === node.config.serverName &&
            tool.toolName === node.config.toolName &&
            tool.contractFingerprint === node.config.contractFingerprint,
        )
      : -1;

  const toolContract =
    selectedTool != null && selectedTool >= 0 ? tools.data?.tools[selectedTool] : undefined;

  const changeModel = (model: WorkflowModel) => {
    if (node.type === 'llm') onChange({ ...node, config: { ...node.config, model } });
    if (node.type === 'agent') onChange({ ...node, config: { ...node.config, model } });
  };
  const changeOntology = (ontologySourceIds: string[]) => {
    if (node.type === 'llm') onChange({ ...node, config: { ...node.config, ontologySourceIds } });
    if (node.type === 'agent') onChange({ ...node, config: { ...node.config, ontologySourceIds } });
  };
  const changePromptSection = (key: string, value: string) => {
    if (node.type === 'llm')
      onChange({
        ...node,
        config: { ...node.config, promptSections: { ...node.config.promptSections, [key]: value } },
      });
    if (node.type === 'agent')
      onChange({
        ...node,
        config: { ...node.config, promptSections: { ...node.config.promptSections, [key]: value } },
      });
  };
  const changeOutput = (value: WorkflowValue | undefined) => {
    const outputSchema =
      value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    if (node.type === 'llm') onChange({ ...node, config: { ...node.config, outputSchema } });
    if (node.type === 'agent') onChange({ ...node, config: { ...node.config, outputSchema } });
  };
  let inputSchema: WorkflowObject | undefined;
  if (node.type === 'condition' && !node.config.branches)
    inputSchema = {
      type: 'object',
      properties: {
        left: {},
        ...(['exists', 'is_empty'].includes(node.config.operator)
          ? {}
          : {
              right: {
                type: ['gt', 'gte', 'lt', 'lte'].includes(node.config.operator)
                  ? 'number'
                  : 'string',
              },
            }),
      },
      additionalProperties: false,
    };
  if (
    node.type === 'mcp' &&
    toolContract?.inputSchema &&
    typeof toolContract.inputSchema === 'object' &&
    !Array.isArray(toolContract.inputSchema)
  )
    inputSchema = toolContract.inputSchema;
  if (node.type === 'agent') inputSchema = node.config.inputSchema;
  if ((node.type === 'llm' || node.type === 'agent') && node.config.receiveAttachments)
    inputSchema = {
      ...inputSchema,
      type: 'object',
      properties: {
        ...((inputSchema?.properties as WorkflowObject) ?? {}),
        files: { type: 'array' },
      },
    };
  if (node.type === 'output')
    inputSchema = {
      type: 'object',
      properties: { text: { type: 'string' }, data: {}, files: { type: 'array' } },
    };
  const panelClass = embedded
    ? 'space-y-5 bg-surface-primary p-5'
    : 'space-y-4 rounded-xl border border-border-light bg-surface-primary p-4';
  if (node.type === 'end') return null;
  if (node.type === 'entry') return <StartConfiguration node={node} onChange={onChange} />;

  return (
    <section
      className={
        inline
          ? 'rateweave-configuration rateweave-inline-configuration space-y-4 p-4'
          : `rateweave-configuration ${panelClass}`
      }
      aria-label={localize('com_ui_workflow_node_settings')}
      data-embedded={embedded}
    >
      {!inline && (
        <div className="rateweave-configuration-heading flex items-center justify-between gap-3">
          <NodeIcon
            type={node.type}
            source={node.type === 'tool' ? node.config.tool.source : undefined}
          />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] text-text-secondary">
              {localize(
                nodeAppearance(
                  node.type,
                  node.type === 'tool' ? node.config.tool.source : undefined,
                ).title,
              )}
            </p>
            <h2 className="truncate text-sm font-semibold" title={workflowDisplayName(node)}>
              {embedded ? workflowDisplayName(node) : localize('com_ui_workflow_node_settings')}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={localize('com_ui_workflow_remove_node')}
            disabled={
              node.type === 'start' ||
              (node.type === 'output' &&
                definition.nodes.filter((n) => n.type === 'output').length <= 1)
            }
            onClick={onRemove}
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        </div>
      )}
      <label className="block space-y-1.5 text-sm">
        <span>{localize('com_ui_name')}</span>
        <Input
          value={workflowDisplayName(node)}
          onChange={(event) => onChange({ ...node, name: event.target.value })}
        />
      </label>
      {node.type === 'start' || node.type === 'input' ? (
        <InputConfiguration
          node={node}
          onChange={onChange}
          onValidityChange={(invalid) => setValidity('start', invalid)}
        />
      ) : null}
      {node.type === 'subworkflow' ? <Subworkflow node={node} onChange={onChange} /> : null}
      {node.type === 'tool' ? (
        <>
          <ToolSelector
            value={node.config.tool}
            onChange={(tool) => onChange({ ...node, inputs: {}, config: { tool: tool.ref } })}
          />
          <SchemaInputs
            key={JSON.stringify(node.config.tool)}
            node={node}
            definition={definition}
            schema={selectedContract?.inputSchema}
            catalog={catalog.data?.tools}
            onChange={(inputs) => onChange({ ...node, inputs })}
            onValidityChange={(invalid) => setValidity('parameters', invalid)}
          />
          <OutputContract
            schema={selectedContract?.output.schema}
            kind={selectedContract?.output.kind}
          />
        </>
      ) : null}
      {node.type === 'condition' ? (
        <ConditionConfiguration node={node} onChange={onChange} />
      ) : null}
      {node.type === 'data' ? (
        <DataConfiguration node={node} onChange={onChange} onValidityChange={onValidityChange} />
      ) : null}
      {node.type === 'condition' && !node.config.branches ? (
        <label className="block space-y-2 text-xs">
          <span>{localize('com_ui_workflow_condition_operator')}</span>
          <Select
            value={node.config.operator}
            onValueChange={(operator) => {
              if (
                [
                  'equals',
                  'not_equals',
                  'exists',
                  'gt',
                  'gte',
                  'lt',
                  'lte',
                  'contains',
                  'is_empty',
                ].includes(operator)
              )
                onChange({
                  ...node,
                  config: { operator: operator as typeof node.config.operator },
                });
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              {(
                [
                  'equals',
                  'not_equals',
                  'exists',
                  'gt',
                  'gte',
                  'lt',
                  'lte',
                  'contains',
                  'is_empty',
                ] as const
              ).map((operator) => (
                <SelectItem key={operator} value={operator}>
                  {localize(
                    `com_ui_workflow_operator_${operator}` as 'com_ui_workflow_operator_equals',
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}
      {node.type === 'llm' || node.type === 'agent' ? (
        <ModelConfig
          value={node.config.model}
          onChange={changeModel}
          onValidityChange={(invalid) => setValidity('model', invalid)}
        />
      ) : null}
      {(node.type === 'llm' || node.type === 'agent') && (
        <OntologySelection value={node.config.ontologySourceIds ?? []} onChange={changeOntology} />
      )}
      {node.type === 'output' ? (
        <label className="block space-y-2 text-xs">
          <span>{localize('com_ui_workflow_end_format')}</span>
          <Select
            value={node.config.format ?? 'text'}
            onValueChange={(value) =>
              onChange({
                ...node,
                config: { ...node.config, format: value as 'text' | 'structured' | 'combined' },
              })
            }
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              {(['text', 'structured', 'combined'] as const).map((format) => (
                <SelectItem key={format} value={format}>
                  {localize(`com_ui_workflow_end_${format}` as 'com_ui_workflow_end_text')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      ) : null}
      {node.type === 'output' && definition.schemaVersion === 2 && (
        <div className="space-y-2">
          <Select
            value={node.config.waitForReply ? 'wait' : 'continue'}
            onValueChange={(value) =>
              onChange({
                ...node,
                config: {
                  ...node.config,
                  waitForReply: value === 'wait' ? { question: '' } : undefined,
                },
              })
            }
          >
            <SelectTrigger aria-label={localize('com_ui_workflow_output_behavior')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              <SelectItem value="continue">
                {localize('com_ui_workflow_output_continue')}
              </SelectItem>
              <SelectItem value="wait">{localize('com_ui_workflow_output_wait')}</SelectItem>
            </SelectContent>
          </Select>
          {node.config.waitForReply && (
            <label className="block space-y-2 text-xs">
              <span>{localize('com_ui_workflow_output_question')}</span>
              <AutoResizeTextarea
                rows={2}
                maxLength={4000}
                value={node.config.waitForReply.question}
                className="w-full rounded-md border border-border-light bg-surface-primary p-2"
                onChange={(event) =>
                  onChange({
                    ...node,
                    config: {
                      ...node.config,
                      waitForReply: { question: event.target.value },
                    },
                  })
                }
              />
              <span>
                {localize('com_ui_workflow_output_reply')} <code>reply</code>
              </span>
            </label>
          )}
        </div>
      )}
      {node.type === 'agent' ? (
        <>
          <label className="block space-y-2 text-xs">
            <span>{localize('com_ui_workflow_prompt')}</span>
            <AutoResizeTextarea
              aria-label={localize('com_ui_workflow_prompt')}
              value={node.config.prompt}
              rows={4}
              className="w-full rounded-md border border-border-light bg-surface-primary p-3 text-sm leading-6"
              onChange={(event) =>
                onChange({ ...node, config: { ...node.config, prompt: event.target.value } })
              }
            />
          </label>
          <details className="rounded-lg border border-border-light p-3 text-xs" open>
            <summary className="cursor-pointer font-semibold">
              {localize('com_ui_workflow_agent_tools')}
            </summary>
            <div className="mt-3">
              <ToolScope
                value={node.config.tools}
                onChange={(tools) => onChange({ ...node, config: { ...node.config, tools } })}
              />
            </div>
          </details>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-xs font-semibold">
              {localize('com_ui_workbench_knowledge')}
            </legend>
            {knowledge.data?.map((item) => (
              <label key={item.id} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  className="lorehelm-accent-checkbox size-3.5"
                  checked={node.config.knowledgeBaseIds.includes(item.id)}
                  onChange={(event) =>
                    onChange({
                      ...node,
                      config: {
                        ...node.config,
                        knowledgeBaseIds: event.target.checked
                          ? [...node.config.knowledgeBaseIds, item.id]
                          : node.config.knowledgeBaseIds.filter((id) => id !== item.id),
                      },
                    })
                  }
                />
                {item.name}
              </label>
            ))}
          </fieldset>
          <Limits
            value={node.config}
            onChange={(limits) => onChange({ ...node, config: { ...node.config, ...limits } })}
          />
        </>
      ) : null}
      {node.type === 'domain' ? (
        <p role="alert" className="rounded-lg border border-border-light p-3 text-xs">
          {localize('com_ui_workflow_legacy_domain')}
        </p>
      ) : null}
      {node.type === 'mcp' ? (
        <ToolSelector
          value={{
            source: 'mcp',
            resourceId: node.config.serverName,
            operation: node.config.toolName,
            contractFingerprint: node.config.contractFingerprint,
          }}
          onChange={(tool) => onChange({ ...node, type: 'tool', config: { tool: tool.ref } })}
        />
      ) : null}
      {node.type === 'python' ? (
        <>
          <label className="block space-y-1.5 text-sm">
            <span>{localize('com_ui_workflow_python_code')}</span>
            <AutoResizeTextarea
              rows={8}
              className="w-full rounded-lg border border-border-light bg-surface-secondary p-3 font-mono text-xs"
              value={node.config.code}
              onChange={(event) =>
                onChange({ ...node, config: { ...node.config, code: event.target.value } })
              }
            />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span>{localize('com_ui_workflow_timeout')}</span>
            <Input
              type="number"
              min={100}
              max={120000}
              step={100}
              value={node.config.timeoutMs ?? 30000}
              onChange={(event) =>
                onChange({
                  ...node,
                  config: { ...node.config, timeoutMs: Number(event.target.value) },
                })
              }
            />
          </label>
          <p className="text-xs leading-5 text-text-secondary">
            {localize('com_ui_workflow_python_help')}
          </p>
        </>
      ) : null}
      {node.type === 'llm' ? (
        <>
          <label className="block space-y-1.5 text-sm">
            <span>{localize('com_ui_workflow_prompt')}</span>
            <AutoResizeTextarea
              rows={4}
              className="w-full rounded-lg border border-border-light bg-surface-secondary p-3 text-sm"
              aria-label={localize('com_ui_workflow_prompt')}
              value={node.config.prompt}
              onChange={(event) =>
                onChange({ ...node, config: { ...node.config, prompt: event.target.value } })
              }
            />
            <span className="block text-xs leading-5 text-text-secondary">
              {localize('com_ui_workflow_llm_help')} <code>{'{{data}}'}</code>
            </span>
          </label>
          <section className="space-y-3 rounded-lg border border-border-light p-3">
            <h3 className="text-xs font-semibold">{localize('com_ui_workflow_llm_tools')}</h3>
            <ToolScope
              source="mcp"
              value={node.config.tools ?? []}
              onChange={(tools) => onChange({ ...node, config: { ...node.config, tools } })}
            />
            {Boolean(node.config.tools?.length) && (
              <Limits
                value={node.config}
                onChange={(limits) => onChange({ ...node, config: { ...node.config, ...limits } })}
              />
            )}
          </section>
        </>
      ) : null}
      {node.type === 'output' ? (
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_workflow_output_help')}
        </p>
      ) : null}
      {node.type !== 'domain' &&
      node.type !== 'start' &&
      node.type !== 'input' &&
      node.type !== 'tool' &&
      node.type !== 'mcp' ? (
        <SchemaInputs
          node={node}
          definition={definition}
          schema={inputSchema}
          catalog={catalog.data?.tools}
          onChange={(inputs) => onChange({ ...node, inputs })}
          onValidityChange={(invalid) => setValidity('parameters', invalid)}
        />
      ) : null}
      {node.type === 'llm' || node.type === 'agent' ? (
        <section className="space-y-2 rounded-lg border border-border-light p-3">
          <label className="flex items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              className="lorehelm-accent-checkbox"
              checked={Boolean(node.config.includeToolResults)}
              onChange={(event) => {
                if (node.type === 'llm')
                  onChange({
                    ...node,
                    config: {
                      ...node.config,
                      includeToolResults: event.target.checked,
                      finishOnToolResults: event.target.checked
                        ? node.config.finishOnToolResults
                        : false,
                    },
                  });
                else
                  onChange({
                    ...node,
                    config: {
                      ...node.config,
                      includeToolResults: event.target.checked,
                      finishOnToolResults: event.target.checked
                        ? node.config.finishOnToolResults
                        : false,
                    },
                  });
              }}
            />
            {localize('com_ui_workflow_preserve_evidence')}
          </label>
          <p className="text-[11px] leading-5 text-text-secondary">
            {localize('com_ui_workflow_preserve_evidence_help')}
          </p>
          {node.config.includeToolResults ? (
            <label className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                className="lorehelm-accent-checkbox mt-0.5"
                checked={Boolean(node.config.finishOnToolResults)}
                disabled={Boolean(node.config.outputSchema) || !node.config.tools?.length}
                onChange={(event) => {
                  if (node.type === 'llm')
                    onChange({
                      ...node,
                      config: { ...node.config, finishOnToolResults: event.target.checked },
                    });
                  else
                    onChange({
                      ...node,
                      config: { ...node.config, finishOnToolResults: event.target.checked },
                    });
                }}
              />
              <span>
                {localize('com_ui_workflow_collect_evidence')}
                <span className="mt-1 block text-[11px] leading-5 text-text-secondary">
                  {localize('com_ui_workflow_collect_evidence_help')}
                </span>
              </span>
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-xs font-semibold">
            <input
              type="checkbox"
              className="lorehelm-accent-checkbox"
              checked={Boolean(node.config.receiveAttachments)}
              onChange={(event) => {
                const start = definition.nodes.find(
                  (item) => item.type === 'start' || item.type === 'input',
                );
                const inputs = { ...node.inputs };
                if (event.target.checked && !inputs.files && start?.config.attachments?.enabled)
                  inputs.files = { kind: 'node', nodeId: start.id, path: 'files' };
                if (!event.target.checked) delete inputs.files;
                if (node.type === 'llm')
                  onChange({
                    ...node,
                    inputs,
                    config: { ...node.config, receiveAttachments: event.target.checked },
                  });
                else
                  onChange({
                    ...node,
                    inputs,
                    config: { ...node.config, receiveAttachments: event.target.checked },
                  });
              }}
            />
            {localize('com_ui_workflow_model_files')}
          </label>
          <p className="text-[11px] leading-5 text-text-secondary">
            {localize('com_ui_workflow_model_files_help')}
          </p>
        </section>
      ) : null}
      {node.type === 'llm' || node.type === 'agent' ? (
        <details className="rounded-lg border border-border-light p-3 text-xs">
          <summary className="cursor-pointer">
            {localize('com_ui_workflow_structured_output')}
          </summary>
          <div className="mt-3">
            <JsonValueEditor
              value={node.config.outputSchema}
              objectOnly
              label={localize('com_ui_workflow_output_schema')}
              onValidityChange={(invalid) => setValidity('outputSchema', invalid)}
              onChange={changeOutput}
            />
          </div>
        </details>
      ) : null}
      <details className="rateweave-node-advanced rounded-lg border border-border-light p-3 text-xs">
        <summary className="cursor-pointer font-medium">
          {localize('com_ui_advanced_settings')}
        </summary>
        <div className="mt-4 space-y-4">
          {node.type === 'llm' || node.type === 'agent' ? (
            <label className="block space-y-2 text-sm">
              <span>{localize('com_ui_agent_node_role')}</span>
              <Select
                value={node.config.promptRole ?? 'unspecified'}
                onValueChange={(role) => {
                  if (role !== 'task' && role !== 'parameter_extraction' && role !== 'report')
                    return;
                  if (node.type === 'llm') {
                    onChange({ ...node, config: { ...node.config, promptRole: role } });
                    return;
                  }
                  onChange({ ...node, config: { ...node.config, promptRole: role } });
                }}
              >
                <SelectTrigger aria-label={localize('com_ui_agent_node_role')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rateweave-editor">
                  <SelectItem value="unspecified" disabled>
                    {localize('com_ui_agent_role_unspecified')}
                  </SelectItem>
                  {(['task', 'parameter_extraction', 'report'] as const).map((role) => (
                    <SelectItem key={role} value={role}>
                      {localize(`com_ui_agent_role_${role}` as 'com_ui_agent_role_task')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="block text-xs leading-5 text-text-secondary">
                {localize('com_ui_agent_node_role_help')}
              </span>
            </label>
          ) : null}
          {!application && (node.type === 'llm' || node.type === 'agent') ? (
            <fieldset className="space-y-2 rounded-lg border border-border-light p-3">
              <legend className="text-xs font-semibold">
                {localize('com_ui_workflow_context_inheritance')}
              </legend>
              <p className="text-xs text-text-secondary">
                {localize('com_ui_workflow_context_help')}
              </p>
              {(['goal', 'workflowInstructions', 'outputPreferences', 'constraints'] as const).map(
                (key) => {
                  let allowed = true;
                  if (key === 'workflowInstructions')
                    allowed = node.config.promptRole === 'parameter_extraction';
                  if (key === 'outputPreferences') allowed = node.config.promptRole === 'report';
                  return (
                    <label key={key} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        className="lorehelm-accent-checkbox"
                        disabled={!allowed}
                        checked={allowed && node.config.context?.[key] !== false}
                        onChange={(event) => {
                          if (node.type === 'agent')
                            onChange({
                              ...node,
                              config: {
                                ...node.config,
                                context: { ...node.config.context, [key]: event.target.checked },
                              },
                            });
                          else if (node.type === 'llm')
                            onChange({
                              ...node,
                              config: {
                                ...node.config,
                                context: { ...node.config.context, [key]: event.target.checked },
                              },
                            });
                        }}
                      />
                      {localize(
                        (
                          {
                            goal: 'com_ui_agent_prompt_goal',
                            workflowInstructions: 'com_ui_agent_prompt_input',
                            outputPreferences: 'com_ui_agent_prompt_output',
                            constraints: 'com_ui_agent_prompt_constraints',
                          } as const
                        )[key],
                      )}
                      {!allowed ? (
                        <span className="text-text-secondary">
                          {localize('com_ui_workflow_context_role_only')}
                        </span>
                      ) : null}
                    </label>
                  );
                },
              )}
            </fieldset>
          ) : null}
          {application &&
            (node.type === 'llm' || node.type === 'agent') &&
            node.config.promptSections && (
              <section className="space-y-3">
                <h3 className="text-xs font-semibold">
                  {localize('com_ui_application_retained_prompts')}
                </h3>
                {Object.entries(node.config.promptSections).map(([key, value]) => (
                  <label className="block space-y-2 text-xs" key={key}>
                    <span>
                      {localize(
                        (
                          {
                            goal: 'com_ui_agent_prompt_goal',
                            workflowInstructions: 'com_ui_agent_prompt_input',
                            outputPreferences: 'com_ui_agent_prompt_output',
                            constraints: 'com_ui_agent_prompt_constraints',
                          } as const
                        )[key as 'goal'],
                      )}
                    </span>
                    <AutoResizeTextarea
                      className="w-full rounded-lg border border-border-light bg-surface-primary p-2 text-xs"
                      rows={3}
                      value={value ?? ''}
                      onChange={(e) => changePromptSection(key, e.target.value)}
                    />
                  </label>
                ))}
              </section>
            )}
          <details className="rateweave-node-identity text-[10px] text-text-secondary">
            <summary className="cursor-pointer">
              {localize('com_ui_workflow_node_identity')}
            </summary>
            <code>{node.id}</code>
          </details>
          {node.type !== 'domain' && node.type !== 'start' ? (
            <details className="rounded-lg border border-border-light p-3 text-xs">
              <summary className="cursor-pointer">
                {localize('com_ui_workflow_advanced_bindings')}
              </summary>
              <div className="mt-3 space-y-3">
                <label className="block space-y-1.5 text-sm">
                  <span>{localize('com_ui_workflow_inputs')}</span>
                  <AutoResizeTextarea
                    rows={8}
                    value={inputsText}
                    aria-invalid={invalid}
                    className="w-full rounded-lg border border-border-light bg-surface-secondary p-3 font-mono text-xs"
                    onChange={(event) => {
                      setInputsText(event.target.value);
                      try {
                        const parsed = z
                          .record(workflowBindingSchema)
                          .safeParse(JSON.parse(event.target.value));
                        setInvalid(!parsed.success);
                        onValidityChange(!parsed.success);
                        if (parsed.success) onChange({ ...node, inputs: parsed.data });
                      } catch {
                        setInvalid(true);
                        onValidityChange(true);
                      }
                    }}
                  />
                </label>
                {invalid ? (
                  <p role="alert" className="text-text-error text-sm">
                    {localize('com_ui_workflow_inputs_invalid')}
                  </p>
                ) : null}
                <details className="rounded-lg border border-border-light p-3 text-xs leading-5 text-text-secondary">
                  <summary className="cursor-pointer">
                    {localize('com_ui_workflow_binding_help')}
                  </summary>
                  <pre className="mt-2 overflow-auto font-mono">
                    {
                      '{\n  "question": { "kind": "input", "path": "message" },\n  "data": { "kind": "node", "nodeId": "source", "path": "" },\n  "limit": { "kind": "literal", "value": 10 }\n}'
                    }
                  </pre>
                </details>
              </div>
            </details>
          ) : null}
          <fieldset className="space-y-2 border-t border-border-light pt-3">
            <legend className="px-1 text-sm font-medium">
              {localize('com_ui_workflow_dependencies')}
            </legend>
            {definition.nodes
              .filter((source) => source.id !== node.id && source.type !== 'condition')
              .map((source) => (
                <label key={source.id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="lorehelm-accent-checkbox size-4"
                    checked={definition.edges.some(
                      (edge) => edge.source === source.id && edge.target === node.id,
                    )}
                    onChange={(event) =>
                      onEdgesChange(
                        event.target.checked
                          ? [...definition.edges, { source: source.id, target: node.id }]
                          : definition.edges.filter(
                              (edge) => edge.source !== source.id || edge.target !== node.id,
                            ),
                      )
                    }
                  />
                  <span className="truncate">
                    {source.name} <span className="text-xs text-text-secondary">({source.id})</span>
                  </span>
                </label>
              ))}
            <p className="text-xs leading-5 text-text-secondary">
              {localize('com_ui_workflow_dependencies_help')}
            </p>
          </fieldset>
        </div>
      </details>
    </section>
  );
}
