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
import type { WorkflowInputNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import JsonValueEditor from './JsonValueEditor';
import Attachments from './Attachments';

type Field = WorkflowInputNode['config']['fields'][number];
export default function InputConfiguration({
  node,
  onChange,
  onValidityChange,
}: {
  node: WorkflowInputNode;
  onChange: (node: WorkflowInputNode) => void;
  onValidityChange: (invalid: boolean) => void;
}) {
  const localize = useLocalize();
  const update = (index: number, patch: Partial<Field>) =>
    onChange({
      ...node,
      config: {
        ...node.config,
        fields: node.config.fields.map((field, i) =>
          i === index ? { ...field, ...patch } : field,
        ),
      },
    });
  return (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-text-secondary">
        {localize('com_ui_workflow_start_help')}
      </p>
      <Attachments node={node} onChange={onChange} />
      {node.config.fields.map((field, index) => (
        <div className="space-y-3 rounded-lg border border-border-light p-3" key={index}>
          <div className="flex items-center gap-2">
            <Input
              className="h-8 text-xs"
              aria-label={localize('com_ui_workflow_field_name')}
              value={field.name}
              onChange={(event) => update(index, { name: event.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label={localize('com_ui_workflow_remove_field')}
              onClick={() =>
                onChange({
                  ...node,
                  config: {
                    ...node.config,
                    fields: node.config.fields.filter((_, i) => i !== index),
                  },
                })
              }
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
          <Input
            className="h-8 text-xs"
            value={field.label ?? ''}
            aria-label={localize('com_ui_workflow_field_label')}
            placeholder={localize('com_ui_workflow_field_label')}
            onChange={(event) => update(index, { label: event.target.value })}
          />
          <Select
            value={field.type}
            onValueChange={(type) => {
              if (['string', 'number', 'boolean', 'object', 'array'].includes(type))
                update(index, { type: type as Field['type'], defaultValue: undefined });
            }}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              {['string', 'number', 'boolean', 'object', 'array'].map((type) => (
                <SelectItem value={type} key={type}>
                  {type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              className="lorehelm-accent-checkbox size-3.5"
              checked={field.required}
              onChange={(event) => update(index, { required: event.target.checked })}
            />
            {localize('com_ui_workflow_required')}
          </label>
          <Input
            className="h-8 text-xs"
            aria-label={localize('com_ui_workflow_field_question')}
            value={field.question ?? ''}
            placeholder={localize('com_ui_workflow_field_question')}
            onChange={(event) => update(index, { question: event.target.value })}
          />
          <details className="text-xs">
            <summary>{localize('com_ui_workflow_default_value')}</summary>
            <JsonValueEditor
              value={field.defaultValue}
              label={localize('com_ui_workflow_default_value')}
              onValidityChange={onValidityChange}
              onChange={(defaultValue) => update(index, { defaultValue })}
            />
          </details>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={node.config.fields.length >= 32}
        onClick={() =>
          onChange({
            ...node,
            config: {
              ...node.config,
              fields: [
                ...node.config.fields,
                {
                  name: `field_${node.config.fields.length + 1}`,
                  label: '',
                  type: 'string',
                  required: false,
                },
              ],
            },
          })
        }
      >
        <Plus className="size-3.5" />
        {localize('com_ui_workflow_add_field')}
      </Button>
    </div>
  );
}
