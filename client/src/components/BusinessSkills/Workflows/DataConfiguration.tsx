import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import JsonValueEditor from './JsonValueEditor';
type Node = Extract<WorkflowNode, { type: 'data' }>;
export default function DataConfiguration({
  node,
  onChange,
  onValidityChange,
}: {
  node: Node;
  onChange: (node: WorkflowNode) => void;
  onValidityChange: (invalid: boolean) => void;
}) {
  const localize = useLocalize();
  const config = node.config;
  return (
    <section className="space-y-3">
      <label className="block space-y-2 text-xs">
        <span>{localize('com_ui_workflow_data_operation')}</span>
        <Select
          value={config.operation}
          onValueChange={(value) =>
            onChange({
              ...node,
              config: { ...config, operation: value as Node['config']['operation'] },
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {(['map', 'map_items', 'parse_json', 'merge', 'cast'] as const).map((value) => (
              <SelectItem key={value} value={value}>
                {localize(`com_ui_workflow_data_${value}` as 'com_ui_workflow_data_map')}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      <p className="text-xs leading-5 text-text-secondary">
        {localize('com_ui_workflow_data_help')}
      </p>
      {config.operation === 'cast' ? (
        <Select
          value={config.targetType}
          onValueChange={(type) =>
            onChange({
              ...node,
              config: { ...config, targetType: type as NonNullable<Node['config']['targetType']> },
            })
          }
        >
          <SelectTrigger aria-label={localize('com_ui_workflow_data_target_type')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {['string', 'number', 'boolean', 'object', 'array'].map((type) => (
              <SelectItem key={type} value={type}>
                {type}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {['map', 'map_items'].includes(config.operation) ? (
        <>
          <h3 className="text-xs font-semibold">{localize('com_ui_workflow_data_fields')}</h3>
          {(config.fields ?? []).map((field, index) => (
            <div key={index} className="space-y-2 rounded-lg border border-border-light p-3">
              <div className="grid grid-cols-2 gap-2">
                <Input
                  aria-label={localize('com_ui_workflow_data_target')}
                  placeholder={localize('com_ui_workflow_data_target')}
                  value={field.target}
                  onChange={(e) =>
                    onChange({
                      ...node,
                      config: {
                        ...config,
                        fields: config.fields!.map((f, i) =>
                          i === index ? { ...f, target: e.target.value } : f,
                        ),
                      },
                    })
                  }
                />
                <Input
                  aria-label={localize('com_ui_workflow_data_source')}
                  placeholder="value.city"
                  value={field.source}
                  onChange={(e) =>
                    onChange({
                      ...node,
                      config: {
                        ...config,
                        fields: config.fields!.map((f, i) =>
                          i === index ? { ...f, source: e.target.value } : f,
                        ),
                      },
                    })
                  }
                />
              </div>
              <Select
                value={field.type ?? 'keep'}
                onValueChange={(type) =>
                  onChange({
                    ...node,
                    config: {
                      ...config,
                      fields: config.fields!.map((f, i) =>
                        i === index
                          ? {
                              ...f,
                              type:
                                type === 'keep'
                                  ? undefined
                                  : (type as NonNullable<typeof field.type>),
                            }
                          : f,
                      ),
                    },
                  })
                }
              >
                <SelectTrigger aria-label={localize('com_ui_workflow_data_target_type')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rateweave-editor">
                  {['keep', 'string', 'number', 'boolean', 'object', 'array'].map((type) => (
                    <SelectItem key={type} value={type}>
                      {type === 'keep' ? localize('com_ui_workflow_data_keep') : type}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex items-center justify-between">
                <label className="flex gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="lorehelm-accent-checkbox"
                    checked={field.required !== false}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        config: {
                          ...config,
                          fields: config.fields!.map((f, i) =>
                            i === index ? { ...f, required: e.target.checked } : f,
                          ),
                        },
                      })
                    }
                  />
                  {localize('com_ui_required')}
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onChange({
                      ...node,
                      config: { ...config, fields: config.fields!.filter((_, i) => i !== index) },
                    })
                  }
                >
                  {localize('com_ui_delete')}
                </Button>
              </div>
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onChange({
                ...node,
                config: {
                  ...config,
                  fields: [
                    ...(config.fields ?? []),
                    {
                      target: `field${(config.fields?.length ?? 0) + 1}`,
                      source: 'value',
                      required: true,
                    },
                  ],
                },
              })
            }
          >
            {localize('com_ui_workflow_add_parameter')}
          </Button>
        </>
      ) : null}
      <details className="rounded-lg border border-border-light p-3 text-xs">
        <summary>{localize('com_ui_workflow_tool_output_schema')}</summary>
        <JsonValueEditor
          objectOnly
          value={config.outputSchema}
          label={localize('com_ui_workflow_tool_output_schema')}
          onValidityChange={onValidityChange}
          onChange={(value) =>
            onChange({
              ...node,
              config: { ...config, outputSchema: value as Node['config']['outputSchema'] },
            })
          }
        />
      </details>
    </section>
  );
}
